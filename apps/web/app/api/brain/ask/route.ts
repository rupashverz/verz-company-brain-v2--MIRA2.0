import { NextRequest, NextResponse } from "next/server";
import { refusalMessage, recordRefusal } from "@/lib/brain/refusals";
import { resolveDoor, channelRefusalMessage, normaliseKind, CHANNEL_KINDS } from "@/lib/brain/channels";
import {
  resolveAgentForDoor,
  loadDepartmentRoster,
  loadAgentDescriptions,
  makeAgentReachCheck,
  loadAgentCapabilities,
} from "@/lib/brain/door-agent";
// Agent-level fan-out, wired in this wave. detectAgentSpan is the decision
// (16.F.19); fanOut/isDepartmentReachable are the same generic mechanism
// department-level fan-out would use, unwired there still — see fanout.ts's
// own header for why genericizing it cost nothing in production behaviour.
import { detectAgentSpan } from "@/lib/brain/agent-span-detect";
import { fanOut, isDepartmentReachable, type FanoutReachabilityRefusal } from "@/lib/brain/fanout";
import { resolveSessionMemory } from "@/lib/brain/session-memory";
import { makeAgentClassifier } from "@/lib/brain/agent-classifier";
import { settingOrEnv } from "@/lib/settings";
import { supabaseService } from "@/lib/supabase";
import { answerQuestion } from "@/lib/brain/reasoner";
import { isIdentityQuestion } from "@/lib/brain/introduction";
import {
  getAssistantConfig,
  getPromptVersion,
  BUILT_IN_ASSISTANT_KEY,
} from "@/lib/brain/assistant-config";
import { getEscalationRoutes, escalationPromptBlock, type EscalationRoute } from "@/lib/brain/escalation";
import { computeCost } from "@/lib/brain/cost";
import { checkLimits } from "@/lib/brain/limits";
import { routeQuestion } from "@/lib/brain/router";
import { tierChains, type Tier } from "@/lib/brain/llm/registry";
import { readModelPolicy, applyModelPolicy, type ChainEntry } from "@/lib/brain/model-policy";
import { ReasonerError, writeTrace, type ToolTrace } from "@/lib/brain/trace";
import { direct } from "@/lib/brain/reasoners";
import type { ReasonerEvent } from "@/lib/brain/reasoner-interface";
import type { LlmUsage } from "@/lib/brain/llm/types";
import { resolveIdentity, allowedToolNames, touchEmployee } from "@/lib/brain/access";
import { buildSecurityContext, deriveForAgent } from "@/lib/brain/security-context";
import { withDisclaimer } from "@/lib/brain/disclaimer";
import { buildProvenanceLine } from "@/lib/brain/answer-provenance";
import { renderCitations, citationsUsedIn } from "@/lib/brain/citations";
import { deriveConfidence, LOW_CONFIDENCE } from "@/lib/brain/answer-confidence";
import { buildUncertaintyLine } from "@/lib/brain/uncertainty-line";
import { checkToolCallPolicies } from "@/lib/brain/policy";
import { hasValidServiceToken } from "@/lib/auth";
import {
  cacheEligibility,
  isCacheEnabled,
  lookupAnswer,
  resolveAddress,
  storeAnswer,
  CACHE_HIT_MODEL,
  type ResolvedAddress,
} from "@/lib/brain/answer-cache";
import {
  guardQuestion,
  guardAnswer,
  guardMode,
  INJECTION_REFUSAL_MESSAGE,
  INJECTION_REFUSAL_REASON,
} from "@/lib/brain/guard-injection";
import { firePrefetchForQuestion } from "@/lib/brain/tools";
import { clearPrefetch } from "@/lib/brain/prefetch";
import { tryFastPath } from "@/lib/brain/fast-path";
import { FAST_PATH_MODEL_SENTINEL, type Lane } from "@/lib/brain/lane";

// See the comment in app/api/brain/client/[id]/route.ts — without this, the
// Supabase reads the reasoner's tools make (and the Moonshot call itself)
// are subject to Next's default fetch caching and can serve stale results.
export const dynamic = "force-dynamic";

/**
 * Lanes where NO MODEL COMPOSED THE ANSWER, and which therefore must not carry
 * the AI-generated notice.
 *
 * `fast_path` was missing from this test and it produced a visible
 * contradiction, reported by Rupash 2026-08-29: the fast path ends its own
 * answer with *"no AI model was involved in composing this reply"*, and the
 * line immediately below it read *"AI-generated from Verz’s own records"*. One
 * message asserting both.
 *
 * `disclaimer.ts` already states the rule — a refusal or an error "has no
 * model-generated claim to qualify", and stamping the notice on a hardcoded
 * string would be false. A fast-path answer is composed by code out of
 * `service_lines`, so it is the same case; only `static_answer` had been
 * recognised as such.
 *
 * A SET rather than a chain of `||`, because this is the second member and
 * there will be a third — the next deterministic lane would otherwise be added
 * by remembering to, which is how the first one got missed.
 */
const MODEL_FREE_LANES = new Set(["static_answer", "fast_path"]);
// A question with several tool rounds takes 20-40s, and the platform default
// is far shorter than that. It has not bitten yet only because the questions
// asked so far finished quickly; a client-360 lookup that pulls maintenance,
// renewals and tickets would be cut off mid-answer. n8n calls this route
// synchronously (workflow 02) and would surface that as an opaque timeout.
export const maxDuration = 120;

/**
 * POST /api/brain/ask
 *
 * The single entry point Lark (and the web UI) call to ask the Maintenance
 * Brain a question.
 *
 * BRAIN_REASONER=direct (default, Phase 3): this route reasons itself, via
 * lib/brain/reasoner.ts — a tool-use loop against the provider-neutral
 * LlmProvider (Moonshot today). Model routing (cheap/medium/strong) lives in
 * the provider's tier map, not here.
 *
 * BRAIN_REASONER=dify (Phase 4+): hands the question to Dify instead, which
 * decides what tools/knowledge to pull in (including calling back into this
 * same Company Brain API). Kept behind the same response contract so
 * switching reasoners is a config change, not a rewrite — see
 * ai/dify/apps/maintenance-brain-agent.yml.
 */
interface AskRequestBody {
  question: string;
  channel: "lark" | "web_ui" | "api";
  employeeEmail?: string;
  /** Lark open_id of the asker, when the question came from Lark chat. */
  employeeExternalId?: string;
  clientId?: string; // optional hint if the asker already has a client in context
  /** Force a model tier. SERVICE CALLERS ONLY — for the §5 benchmark. */
  tier?: "cheap" | "medium" | "strong";
  /**
   * Answer using a saved prompt VERSION instead of the live prompt.
   * SERVICE CALLERS ONLY — this is how the eval suite tests a candidate prompt
   * before it is judged in production by 126 people.
   *
   * An id, never prompt text. See lib/brain/assistant-config.ts: accepting text
   * here would make this endpoint execute a caller-supplied system prompt.
   */
  promptVersionId?: string;
  /**
   * Mark this turn as a test run (15.1.7). Service callers only.
   *
   * Privileged for the same reason `promptVersionId` is: it changes what the
   * adoption figures say, and an ordinary signed-in person should not be able
   * to mark their own questions as tests.
   */
  source?: "eval";
  /**
   * Which AGENT answers — 15.3.2. Absent means the built-in one, which is what
   * every caller does today, so nothing changes for any of them.
   *
   * NOT privileged, unlike `promptVersionId` and `source`, and that is a
   * decision rather than an oversight: naming an agent is what makes a
   * multi-agent system usable from a channel, and the thing that must be gated
   * is whether this ASKER may use that AGENT — `role_assistants`, which is
   * 15.3.3. Gating it on service-caller here would be security theatre that
   * blocks the feature; gating it on nothing forever would be the real hole.
   * Until 15.3.3 lands, an unknown key is refused and there is exactly one
   * known key, so the surface is a single value.
   */
  assistantKey?: string;
  /**
   * Deliver the answer as server-sent events instead of one JSON document —
   * 16.A.4.
   *
   * NOT PRIVILEGED, unlike `promptVersionId` and `source`, and that is a
   * decision rather than an oversight. This changes the SHAPE OF THE ENVELOPE
   * and nothing else: the same gates run, the same reasoner runs, the same
   * redaction runs, the same row is written, and the closing `final` event
   * carries byte-for-byte what the JSON body would have carried. There is
   * nothing here for a caller to gain by asking for it, so gating it would be
   * ceremony — and it has to be reachable from an ordinary signed-in browser
   * session, which is the only client that wants it.
   *
   * Strictly `=== true`. A truthy string like "false" arriving from a
   * hand-rolled caller must not silently switch the envelope on a machine that
   * is parsing JSON.
   */
  stream?: boolean;
  /**
   * 16.E.17 wiring. The prior turn's `conversationId`, when the caller
   * already tracks one (today: `chat.tsx`'s own `Turn[]` state, used until
   * now only for the 👍/👎 rating). NOT privileged — naming a real prior
   * conversation id proves nothing by itself; `resolveSessionMemory`'s own
   * identity gate is what decides whether it may be used, exactly as it does
   * for the implicit recency-based fallback every other caller gets for free.
   * Absent means "no explicit hint" — the implicit path, unchanged.
   */
  previousConversationId?: string;
}

export async function POST(req: NextRequest) {
  const parsed = (await req.json()) as Partial<AskRequestBody>;

  if (!parsed.question || typeof parsed.question !== "string") {
    return NextResponse.json({ error: "question is required" }, { status: 400 });
  }

  // 16.A.4 — REBOUND SO THE NARROWING SURVIVES A CLOSURE, and this is a real
  // constraint rather than a stylistic preference.
  //
  // The guard above narrows `parsed.question` to `string`, but TypeScript
  // discards property narrowing at every function boundary: `body` is a const
  // holding a MUTABLE object, so inside the nested `produceAnswer` below the
  // compiler has to assume something reassigned the field in between. Eight
  // reads of `body.question` therefore stop compiling the moment the answering
  // phase becomes its own function.
  //
  // The alternative was hoisting a `const question` and rewriting those eight
  // call sites — which would have changed `tryFastPath(supabase, body.question,
  // security)` and `firePrefetchForQuestion(..., body.question, ...)`, two
  // expressions that `evals/fast-path.mjs` and `evals/prefetch.mjs` match
  // against this file's source by exact text. Rebinding the type instead leaves
  // every one of those reads untouched and makes the guarantee stronger: the
  // question is a `string` for the whole function, not merely on the paths the
  // compiler could follow.
  const body: Partial<AskRequestBody> & { question: string } = {
    ...parsed,
    question: parsed.question,
  };

  const supabase = supabaseService();
  const startedAt = Date.now();

  // Minted here, before anything can fail, and used as the explicit primary key
  // of the `ai_conversations` row written at the end.
  //
  // Generated up front rather than read back from the insert because the trace
  // has to be attachable to a question that never produced a conversation row
  // at all — a reasoner that throws still took a path, and that is the path
  // most worth having. See migration 0049 for why `tool_calls.conversation_id`
  // is deliberately not a foreign key.
  const conversationId = crypto.randomUUID();

  // ---- Who is asking, and what may they do? -------------------------------
  //
  // THE single gate. Every channel comes through this route — MIRA in Lark,
  // MIRA-Web, n8n, and whatever is added next — so putting the check here
  // means a new surface inherits access control rather than needing its own.
  //
  // In allow_all mode (the default until the Lark directory is populated)
  // this resolves everyone to full capabilities and changes nothing. Flipping
  // BRAIN_ACCESS_MODE=whitelist is what turns it on.
  // WHICH DOOR THIS CAME THROUGH, resolved from the table (15.2.1).
  //
  // This was a ternary comparing `body.channel` against "lark" and **"web_ui"**
  // — a value nothing sends; the web console sends "web". So `channelKey` was
  // null for every web and API request since 0029, and it feeds
  // `employee_capabilities(p_employee_id, p_channel_key)` — NAMED CORRECTLY as of
  // 2026-08-23; this comment, the roadmap and three scripts all called it
  // `resolve_capabilities`, which does not exist. A future session grepping for
  // that name in `supabase/migrations/` finds nothing and concludes the resolver
  // was removed. Where the grant AND deny arms both
  // read `(a.channel_key is null or a.channel_key = p_channel_key)`. A
  // channel-scoped grant then failed closed (harmless); a channel-scoped DENY
  // failed OPEN. Measured before believing it: `employee_adjustments` holds 0
  // rows, so nothing was affected — latent, not live, and it stops being latent
  // the first time somebody uses the deny control the console already offers.
  // `normaliseKind` maps our own old spellings (web_ui -> web) and refuses
  // anything else. The strict check stays — a typo must not become a channel
  // nobody can filter for — but an old spelling of one of our kinds is not a
  // typo, and treating it as one took the web console down for two hours.
  const resolvedKind = normaliseKind(body.channel ?? "api");
  if (!resolvedKind) {
    // An unknown kind is a caller bug, not a permission problem, and it must
    // not fall through to a default: that is how "lark " with a trailing space
    // would have become a channel nobody could ever filter for again.
    return NextResponse.json(
      { error: `Unknown channel "${body.channel}". Expected one of: ${CHANNEL_KINDS.join(", ")}.` },
      { status: 400 }
    );
  }
  // 16.A.4 — the same rebinding `body.question` needs, and for the same reason:
  // the guard above proves this is a real kind, and that proof is discarded at
  // the boundary of the nested answering phase, where `kind` is read twice.
  // Named once here rather than asserted at each read.
  const kind = resolvedKind;

  // 15.3.2. An agent the caller NAMED, if it named one at all.
  //
  // STRICT ON A PRESENT VALUE, DEFAULTING ON AN ABSENT ONE. That split is the
  // lesson from 16.0.5.1: strict validation of a caller-supplied value needs
  // the callers enumerated first, and replacing a ternary with a hard check
  // without doing that took the web console down for two hours. Grepped before
  // writing this — NOTHING sends assistantKey to /api/brain/ask today — so an
  // absent value cannot break a caller, and a present one can only come from a
  // caller written after this line existed.
  //
  // Trimmed, for the same reason BRAIN_ACCESS_MODE is: "mira " with a trailing
  // carriage return is the same agent, and PowerShell adds one when piping.
  //
  // ── 16.F.15.2 — THIS NO LONGER DEFAULTS TO AN AGENT, AND THAT IS THE ITEM ──
  //
  // It used to read `body.assistantKey ?? BUILT_IN_ASSISTANT_KEY` and then look
  // the door up BY that agent. The lookup therefore travelled agent → door,
  // which is backwards for a door whose whole definition is that its agent is
  // decided rather than fixed — `channels.ts`'s own header has said so since
  // 16.0.5.4 ("both live callers work around that by hardcoding the string
  // 'mira'"), and 16.F.15.1 named it as the first of two structural obstacles.
  //
  // Now the DOOR is resolved first, from the kind alone, and the agent is read
  // off it. `BUILT_IN_ASSISTANT_KEY` survives as the DEFAULT AGENT — what a
  // routing door falls through to — not as the thing the door is found by. An
  // absent value is unchanged for every existing caller: `channels` holds one
  // row per kind, all three bound to `mira`, so the door found is the same row
  // the old `(mira, kind)` filter found. `evals/door-routing.mjs` §1 asserts
  // that live, against the real database, rather than leaving it as prose.
  const requestedAgentKey = (body.assistantKey ?? "").trim();
  if (body.assistantKey != null && !requestedAgentKey) {
    return NextResponse.json({ error: "assistantKey cannot be blank." }, { status: 400 });
  }

  const channelResolution = await resolveDoor(supabase, kind, {
    requestedAgentKey: requestedAgentKey || null,
    defaultAgentKey: BUILT_IN_ASSISTANT_KEY,
  });
  if (!channelResolution.ok) {
    // Distinct reasons, as 15.2.1 asks. "Access denied" for an unregistered
    // door sends somebody hunting a permission that was never the problem.
    await recordRefusal(supabase, {
      channel: kind,
      reason: channelResolution.reason,
      identityHint: body.employeeExternalId ?? null,
      question: body.question,
      detail: channelResolution.detail,
    });
    return NextResponse.json(
      {
        error: channelRefusalMessage(
          channelResolution.reason,
          // The agent that was ASKED FOR, or the default that would have taken
          // the question. No door was resolved, so there is no row to name one
          // from — the same honest-weaker-value rule `resolveDoor`'s own error
          // branch applies to `agentName`.
          requestedAgentKey || BUILT_IN_ASSISTANT_KEY
        ),
        reason: channelResolution.reason,
      },
      { status: 403 }
    );
  }
  const channel = channelResolution.door;
  const channelKey = channel.key;
  // WHICH AGENT THIS REQUEST IS GATED AS — read off the door, never defaulted
  // to a literal (16.F.15.2).
  //
  // For a BOUND door this is `channels.assistant_key`, so it is `mira` for
  // every real request today and identical to the value this file used to
  // compute before the lookup. For a ROUTING door it is the department's
  // declared generalist, which is the honest answer to "may this person use
  // this door at all"; WHICH specialist finally answers is decided below, after
  // the security context exists, and gated separately by
  // `employee_reaches_assistant()`.
  const gateAgentKey = channel.agentKey;
  // THE RAW CREDENTIAL, kept separate from what `resolveIdentity` makes of it.
  //
  // `identity.isServiceCaller` is NOT this. It is this AND "names nobody",
  // because a trusted caller that names a person is asking on that person's
  // behalf and the whitelist is about them. Correct for access, wrong for
  // deciding whether a caller may use a test parameter — the conformance suite
  // asks AS a real staff member on purpose, to prove redaction applies, so it
  // carries the token and is not a "service caller".
  //
  // Two questions, two names.
  const fromOurInfrastructure = await hasValidServiceToken(
    req.headers.get("x-brain-service-token")
  );

  const identity = await resolveIdentity(supabase, {
    larkOpenId: body.employeeExternalId ?? null,
    email: body.employeeEmail ?? null,
    channelKey,
    // 15.3.3: which agent this person is asking for, so role_assistants can
    // refuse a route their role does not have.
    //
    // 16.F.15.2: the DOOR's agent, not a caller-supplied default. Unchanged for
    // every real request (all three doors are bound to `mira`). On a routing
    // door this is the department's generalist — the level-2 gate for whichever
    // SPECIALIST is chosen afterwards is `employee_reaches_assistant()`, run by
    // `decideAgent()` itself, so no agent answers without that check.
    assistantKey: gateAgentKey,
    isServiceCaller: fromOurInfrastructure,
  });

  if (!identity.allowed) {
    // 15.0.8: the words live in `refusals.ts`, shared with the web page and the
    // Lark webhook. They used to be written out here AND there, differently, so
    // two people in the identical state were told different things — and the
    // web page's suspended line named no next step at all.
    //
    // No `who`: in a chat the asker knows who they are. The web page passes the
    // signed-in address, because there the useful fact is WHICH identity was
    // checked.
    // 15.3.2: the agent that was asked for, not a constant. Step 2's probe
    // refused `no-such-agent` with "MIRA is not set up to answer here yet" —
    // the wrong agent named in the one sentence whose job is to say which.
    const message = refusalMessage(identity.reason ?? "suspended", null, channel.agentName);

    // 15.1.6. WHO: the access rules said no. Awaited, not floated — a promise
    // left running after the response may never complete on a serverless
    // platform, and an unrecorded refusal is exactly the one somebody is
    // looking for when they check whether a colleague is being blocked.
    //
    // `employee` is null for unknown_person, which is the common case and the
    // point: the identity HINT is then the only trace of who tried.
    // 16.0.5.4.6: the DOOR (`channelKey`, e.g. "mira-api"), not the raw KIND
    // the caller sent — `ai_conversations.channel_key` names the same request
    // by its door, and a refusal spelled by kind alone is unmatchable against
    // it. A door is always resolved by this point (the one refusal above that
    // predates door resolution keeps `kind`, honestly, since there is no door
    // to name yet).
    await recordRefusal(supabase, {
      channel: channelKey,
      reason: identity.reason ?? "suspended",
      employeeId: identity.employee?.id ?? null,
      identityHint: identity.employee?.email ?? body.employeeExternalId ?? null,
      question: body.question,
    });

    return NextResponse.json({ error: message, reason: identity.reason }, { status: 403 });
  }

  // Attribute the question to a real employee.
  //
  // resolveIdentity above already matched the asker — on lark_open_id first
  // (exact, and what MIRA actually receives) then email. The previous lookup
  // here matched on `lark_user_id`, a different and never-populated column,
  // which is why every Lark question was logged anonymous.
  const employee = identity.employee;
  if (employee) touchEmployee(supabase, employee.id);

  // ---- Runaway-loop and spend guards --------------------------------------
  //
  // Checked AFTER identity, so a refusal can name the person, and BEFORE the
  // reasoner, because the whole point is not to spend the money.
  //
  // The identity question short-circuits below without touching a model, so it
  // deliberately sits after this: someone who has tripped the rate limit should
  // still be told what has happened rather than getting a cheerful
  // introduction.
  const limits = await checkLimits(supabase, {
    // 16.F.15.2: the DOOR's agent. Unchanged for every real request. On a
    // routing door this is the department's generalist, so its spend cap and
    // rate limit govern the door — deliberately, because the cap has to be
    // decided BEFORE a model is spent and the specialist is not known until
    // after the security context exists.
    assistantKey: gateAgentKey,
    employeeId: employee?.id ?? null,
    isServiceCaller: identity.isServiceCaller,
    isSuperAdmin: Boolean(employee?.is_super_admin),
  });
  if (limits.warning) console.warn(`[brain/ask] ${limits.warning}`);
  if (!limits.allowed) {
    // 15.1.6. HOW MUCH. `limits.reason` distinguishes the rate limit from the
    // spend cap — this line used to hardcode "rate_limited" for both, so a
    // spend-cap refusal was reported as a rate limit to the asker and in every
    // log. They need opposite responses: raise the budget, or find the retry
    // loop hammering the API.
    const limitReason = limits.reason ?? "rate_limited";
    await recordRefusal(supabase, {
      channel: channelKey,
      reason: limitReason,
      employeeId: employee?.id ?? null,
      identityHint: employee?.email ?? body.employeeExternalId ?? null,
      question: body.question,
      // The operator-facing figures. The asker's message deliberately never
      // carries them: it says what THEY can do, not what our thresholds are.
      detail: limits.warning ?? null,
    });

    return NextResponse.json({ error: limits.message, reason: limitReason }, { status: 429 });
  }

  // Settings table first, environment second (0061). resolveIdentity has
  // already refreshed the cache by this point in the request.
  // 15.4.3. THE AGENT DECIDES FIRST, then the deployment-wide default.
  //
  // Null on every row today, so this changes nothing on the day it lands —
  // the rule from 15.2.2: wire a fallback to what the code did YESTERDAY, not
  // to what seems best. It costs no round trip; the value rides on the
  // assistants embed that resolveChannel already makes.
  //
  // settings.BRAIN_REASONER is deliberately kept rather than migrated away. It
  // becomes the DEPLOYMENT-WIDE ROLLBACK LEVER: if a new reasoner misbehaves
  // across the board, one setting returns every agent whose own choice is null
  // to the old path, without editing rows one at a time under pressure. A
  // per-agent override and a global floor are two controls with different
  // jobs, not two copies of one.
  const reasoner =
    channel.agentReasonerKey?.trim() || settingOrEnv("BRAIN_REASONER") || "direct";
  // 16.A.4: the per-answer ledger variables that used to be declared here —
  // answer, modelUsed, lane, usage, routingLabel, tierUsed, providerKey,
  // promptVersionUsed, trace and the three cache locals — now live at the top
  // of `produceAnswer` below, which is the only place any of them is written or
  // read. Nothing about them changed; they moved down one scope so that the
  // answering phase can be RUN two ways (a JSON reply, or an SSE stream)
  // without either delivery mode reaching into the other's state.
  // Default OFF, and an unrecognised value reads as off rather than on — 15.2.2.
  const cacheEnabled = isCacheEnabled(settingOrEnv("BRAIN_ANSWER_CACHE"));

  // 16.B.1. Resolved once per request, at function scope, because the question
  // gate and the answer gate are far apart in this file and must agree about
  // which mode they are in — a request that refuses on the way in and then
  // caches on the way out is worse than either behaviour alone.
  const injectionMode = guardMode(settingOrEnv("BRAIN_INJECTION_GUARD"));
  const questionGuard = guardQuestion(body.question, injectionMode);

  // "Who are you?" is answered from a fixed script, not by the model.
  //
  // It is the first thing everyone asks, and it is the only part of MIRA that
  // is really internal communication — it sets expectations about what to ask
  // and carries the caveats about not relying on it blindly. Rupash wrote that
  // copy deliberately. Letting the model paraphrase it would give a different
  // answer every time and would eventually trim the caveats, which are the
  // part that matters most.
  //
  // Placed here rather than in the Lark route so the web UI gets it too, and
  // still logged to ai_conversations below like any other answer — an
  // introduction is a real interaction and should show up in the usage
  // figures, not vanish because it was cheap to produce.
  // PROMPT VERSION: VALIDATED BEFORE ANYTHING BRANCHES (16.0.2.8).
  //
  // This used to sit inside the reasoner branch, below the identity fast path.
  // So a caller pinning a version and asking "who are you" got a canned answer,
  // a null `prompt_version_id`, and a 200 — then recorded a verdict about a
  // prompt that never ran, which is the failure the gate exists to prevent. The
  // 403 for a non-service caller was skipped on that path too: an authorisation
  // check that silently does not run is not one you can reason about.
  //
  // An input check belongs where the input arrives, not inside one of the two
  // things that might happen next.
  let pinnedPrompt: string | null = null;

  if (body.promptVersionId) {
    if (!fromOurInfrastructure) {
      // 15.1.6. WHAT: a privileged parameter from a caller who may not use it.
      // Worth recording precisely because it should be rare — a signed-in
      // person sending `promptVersionId` is either a misconfigured harness or
      // somebody exploring the API, and both are things to notice rather than
      // merely count.
      await recordRefusal(supabase, {
        channel: channelKey,
        reason: "privileged_parameter",
        employeeId: employee?.id ?? null,
        identityHint: employee?.email ?? body.employeeExternalId ?? null,
        question: body.question,
        detail: `promptVersionId=${body.promptVersionId}`,
      });
      return NextResponse.json({ error: "promptVersionId is not available to this caller" }, { status: 403 });
    }
    // 16.F.15.2: the DOOR's agent, for the same reason `checkLimits` uses it —
    // this gate runs before the routing decision. A service caller pinning a
    // prompt version is testing a named agent's prompt, and it names that agent
    // explicitly via `assistantKey`, which resolves that agent's own door.
    const version = await getPromptVersion(supabase, gateAgentKey, body.promptVersionId);
    if (!version) {
      // A hard failure, not a fall-through to the live prompt: an eval that
      // quietly tests the wrong prompt reports a green run for a change it
      // never exercised — a gate that says "safe" without looking.
      return NextResponse.json(
        { error: `No prompt version ${body.promptVersionId} for ${gateAgentKey}` },
        { status: 404 }
      );
    }
    pinnedPrompt = version.systemPrompt;
  }

  // WHAT THIS TURN IS (15.1.7). Decided once, here, beside the other
  // privileged parameter.
  //
  // NOT keyed off the service token. CLAUDE.md: "A service token attests 'this
  // came from our own infrastructure', NOT 'this is on nobody's behalf'." The
  // Lark webhook carries that token and asks for a real person, so keying
  // `machine` off it would erase most genuine adoption — the identical mistake
  // that once let every Lark question skip the whitelist entirely.
  //
  // Keyed off whether a PERSON was resolved, which is the actual question.
  if (body.source && body.source !== "eval") {
    return NextResponse.json({ error: `Unknown source "${body.source}"` }, { status: 400 });
  }
  if (body.source === "eval" && !fromOurInfrastructure) {
    await recordRefusal(supabase, {
      channel: channelKey,
      reason: "privileged_parameter",
      employeeId: employee?.id ?? null,
      identityHint: employee?.email ?? body.employeeExternalId ?? null,
      question: body.question,
      detail: "source=eval",
    });
    return NextResponse.json({ error: "source is not available to this caller" }, { status: 403 });
  }
  const turnSource: "human" | "eval" | "machine" =
    body.source === "eval" ? "eval" : employee ? "human" : "machine";

  // Whether a pinned version will actually reach a model. The identity fast
  // path answers from a stored string, so it cannot — and the caller has to be
  // told, or it counts a canned answer as a passing test of the prompt.
  //
  // `let`, not `const`: 16.A.6's fast path is a SECOND no-model path this
  // flag has to account for, and whether that one fires is only known once
  // the reasoner branch below has actually tried it (an async DB call this
  // early computation cannot see). Set here for the case this can already
  // decide; the fast-path branch below flips it the same way if it hits.
  let promptVersionApplies = !body.promptVersionId || !isIdentityQuestion(body.question);

  // ABOVE EVERY BRANCH, deliberately. A structural payload must be refused
  // whether the turn would have been answered by the reasoner, by the dify
  // handoff, or from the stored introduction — a guard that only covers the
  // branch somebody happened to wire it into is the shape of a capability
  // that gates one tool of nine.
  // Which tier should answer this? Off by default until the eval suite
  // shows the cheap tier can run the tool loop — see migration 0047.
  // 16.B.1. An input check belongs where the input arrives — the same
  // argument this route already makes for promptVersionId.
  //
  // It refuses ONLY structural payloads: chat-template control tokens,
  // [INST], JSON role frames, bidi and tag characters. Measured across
  // 30,445 ticket subjects, 14,495 service-line values and every question
  // ever asked, that tier fires on NOTHING — which is what makes it
  // defensible to have on by default.
  //
  // Instruction-shaped English is ANSWERED and merely made uncacheable.
  // The asymmetry is the design: a false positive here costs a colleague a
  // refusal, and one on the answer side costs a single cache miss.
  if (questionGuard.verdict === "refused") {
    await recordRefusal(supabase, {
      channel: channelKey,
      reason: INJECTION_REFUSAL_REASON,
      employeeId: identity.employee?.id ?? null,
      identityHint: identity.employee?.email ?? body.employeeExternalId ?? null,
      question: body.question,
      // Which rule fired is operator-facing only. The asker is never told,
      // because that sentence is a map of the detector.
      detail: questionGuard.detail,
    });
    return NextResponse.json(
      { error: INJECTION_REFUSAL_MESSAGE, reason: INJECTION_REFUSAL_REASON },
      { status: 400 }
    );
  }
  if (questionGuard.verdict === "flagged") {
    console.warn(`[brain/ask] injection guard flagged the question — ${questionGuard.detail}`);
  }

  // Only the tools this person may use are offered to the model. The model
  // cannot call what it never saw, so a missing capability produces an answer
  // that omits that ground rather than a mid-sentence refusal.
  //
  // FREE ON THIS PATH, which is why it can sit above every branch: the identity
  // was resolved WITH `gateAgentKey`, so `resolve_access_context()` already
  // returned this agent's permitted tool names in the same trip (16.B.16.4),
  // and `allowedToolNames` returns a copy of them without querying anything.
  const resolvedTools = identity.isServiceCaller
    ? undefined
    : await allowedToolNames(supabase, gateAgentKey, identity);

  // ── 16.F.10 — THE GATEWAY BUILDS THE SECURITY CONTEXT, ONCE ───────────────
  //
  // THIS LINE, and nowhere else on the live request path. Everything after it
  // reads `security.*`; nothing re-derives who this is or what they may see.
  //
  // ABOVE EVERY BRANCH, deliberately, and for the same reason 16.B.1's
  // injection guard sits above every branch a few lines up: a request's rights
  // are a property of the REQUEST, not of whichever lane happens to answer it.
  // Built inside the reasoner branch it would exist for a model answer and not
  // for the dify handoff, the static introduction, the fast path or the cache —
  // and the cache-eligibility check at the bottom of this function, which
  // decides whether an answer may be STORED under a capability fingerprint,
  // runs outside that branch. That check reading a hand-written copy of the
  // rule while the reasoner read the real one is exactly the two-sources-of-
  // truth split this object exists to end.
  //
  // This is also the first point where every input exists: `resolveChannel`
  // gave the door, agent and department; `resolveIdentity` gave the person and
  // their capabilities; `allowedToolNames` — the line immediately above — gave
  // the tool set. Building it earlier would mean building it from facts that
  // had not been resolved yet, which is how a context ends up carrying a
  // placeholder that reads like a decision.
  //
  // WHAT THIS REPLACED, because the shape is the point. Four hand-written
  // copies of `identity.isServiceCaller ? undefined : identity.capabilities`
  // and one of the tool equivalent were spread across this file — at the fast
  // path, the prefetch, direct.run() and the cache-eligibility check — and the
  // only thing keeping them in step was `evals/permission-order.mjs` COUNTING
  // them (`capsHole.length === 4`), with a failure message asking the next
  // person to update the number by hand. The rule now lives in
  // `buildSecurityContext`, and this file contains it ZERO times in executable
  // code — the sentence above is a comment, which is why the eval asserting
  // that reads comment-stripped source. CLAUDE.md has two incidents on record
  // of a checker matching its own documentation; this is the third shape of it,
  // caught while writing rather than on the first run.
  //
  // The service-caller exemption is applied INSIDE the builder, so passing
  // `resolvedTools` here is safe even though a service caller must be offered
  // everything: the builder discards it rather than trusting this call site to
  // have remembered the ternary.
  const gatewaySecurity = buildSecurityContext({
    identity,
    resolvedTools,
    channelKey: channel.key,
    agentKey: gateAgentKey,
    // From the `assistants` embed resolveDoor already makes — no extra round
    // trip on a pre-model path measured at 301ms per trip (16.B.16).
    departmentKey: channel.agentDepartmentKey,
    origin: "brain/ask",
  });

  // ── 16.F.19 wiring — AGENT-LEVEL FAN-OUT, ROUTING DOORS ONLY ──────────────
  //
  // Checked BEFORE resolveAgentForDoor()'s single-agent cascade below, not
  // as a fallback after it returns undecided — a genuine span (R1-R4 all
  // pass) is stronger evidence than what the classifier step would have to
  // work with, and running both in sequence would double latency on the
  // common ambiguous-but-not-spanning case for no benefit.
  //
  // BOUND DOORS NEVER REACH THIS. `decideAgent()`'s own channel-binding step
  // already gives a bound door zero decision to make — a door that NAMES an
  // agent is answered by that agent, full stop — and fan-out must respect
  // the identical priority. Only mira-lark is unbound today (16.F.17); the
  // roster load below is genuinely zero-cost for mira-api/mira-web, which
  // never evaluate the condition that reaches it.
  let agentSpan: ReturnType<typeof detectAgentSpan> = null;
  if (!channel.boundAgentKey && channel.agentDepartmentKey && !isIdentityQuestion(body.question)) {
    // Same precondition decideAgent() applies internally for the
    // non-fan-out path — reused, not reimplemented. An unreachable
    // department falls through to the cascade below, which refuses it with
    // the exact reason it always has; this file does not need a second
    // refusal path for the same fact.
    if (isDepartmentReachable(gatewaySecurity, channel.agentDepartmentKey)) {
      const roster = await loadDepartmentRoster(supabase, channel.agentDepartmentKey, BUILT_IN_ASSISTANT_KEY);
      agentSpan = detectAgentSpan(gatewaySecurity, body.question, channel.agentDepartmentKey, roster);
    }
  }

  // ── 16.F.15.2 — WHICH AGENT ANSWERS. A NO-OP FOR EVERY REAL DOOR TODAY ────
  //
  // The second half of the resolution order this item fixed. The door was
  // resolved first, above, from the kind alone; this is where what it implies
  // gets read. `resolveAgentForDoor` runs `decideAgentFromChannelBinding` —
  // 16.F.15.1's own step 1, the router's exported function and not a `"mira"`
  // literal — and for a door that NAMES an agent, that is the whole decision:
  // no roster query, no `employee_reaches_assistant()` round trip, no
  // classifier, no model call. All three real doors are bound, so every real
  // request takes exactly that branch and `agentKey === gateAgentKey`.
  //
  // WHY IT SITS HERE AND NOT EARLIER. `decideAgent()` takes a `SecurityContext`,
  // and there is exactly ONE in this request path — the line above. Building a
  // second one to decide an agent with would be a second gateway, which is the
  // thing 16.F.10 exists to have removed and `evals/permission-order.mjs`
  // counts construction sites to keep removed. So the agent is decided
  // immediately AFTER the context exists, and the only thing that has to be
  // reconciled afterwards is the TOOL SET — see the narrowing below.
  //
  // WHY IT IS NOT BEFORE `resolveIdentity` EITHER: that call gates on
  // `role_assistants` for the agent it is given, and on a routing door there is
  // no agent to give it yet. The gate is not skipped, it MOVES — to
  // `decideAgent()`'s own `employee_reaches_assistant()` check, which is the
  // same 0108 function `resolve_access_context` reads for `reaches_assistant`.
  const routed = await resolveAgentForDoor(gatewaySecurity, {
    question: body.question,
    boundAgentKey: channel.boundAgentKey,
    boundAgentDepartmentKey: channel.boundAgentDepartmentKey,
    departmentKey: channel.agentDepartmentKey,
    // LAZY. Never awaited for a bound door, so this query does not run for any
    // real request today.
    loadRoster: () =>
      loadDepartmentRoster(supabase, channel.agentDepartmentKey ?? "", BUILT_IN_ASSISTANT_KEY),
    reaches: makeAgentReachCheck(supabase, identity),
    // Step 3, the real one (16.F.15.2's second structural obstacle). Built here
    // rather than inside the router for the reason `agent-router.ts`'s header
    // gives: that module must stay loadable with no model call and no database.
    // The factory itself is cheap — no provider is resolved and no model is
    // called until `decideAgent` actually reaches step 3, which it cannot do
    // for a bound door.
    classify: {
      call: makeAgentClassifier(() =>
        loadAgentDescriptions(supabase, channel.agentDepartmentKey ?? "")
      ),
    },
    // 16.G.1. Loaded UNCONDITIONALLY rather than behind a flag: an empty or
    // unreadable table already produces exactly the pre-matrix behaviour, so a
    // flag would add a second way to be off with no second thing to protect.
    // One small query, and it only matters when the rules matched more than
    // one agent.
    capabilities: await loadAgentCapabilities(supabase),
  });
  if (!routed.ok) {
    // A routing door that could name no agent at all. Unreachable today (no
    // door routes), and a refusal rather than a fall-through for the reason
    // 16.F.15.1 states: substituting a different specialist for one that was
    // refused is the "silently reroute" failure this whole layer prevents.
    await recordRefusal(supabase, {
      channel: channelKey,
      reason: routed.decision.refusalReason ?? "agent_not_permitted",
      employeeId: employee?.id ?? null,
      identityHint: employee?.email ?? body.employeeExternalId ?? null,
      question: body.question,
      detail: routed.detail,
    });
    return NextResponse.json(
      {
        error:
          routed.decision.refusalMessage ??
          "No agent could be chosen to answer this question through this channel.",
        reason: routed.decision.refusalReason ?? "agent_not_permitted",
      },
      { status: 403 }
    );
  }
  const agentKey = routed.agentKey;

  // THE TOOL SET FOLLOWS THE AGENT, and this is the one thing the ordering
  // above leaves to reconcile.
  //
  // `resolvedTools` was resolved for `gateAgentKey`. When a routing door lands
  // on a different agent, that agent's own `assistant_permitted_tools()` set is
  // what it must answer with — a specialist's narrow tool set is part of what
  // the specialist IS, and letting it keep the generalist's wider one would
  // hand it tools its remit does not cover.
  //
  // `deriveForAgent` and NOT a second `buildSecurityContext`, deliberately.
  // 16.F.10.2 built it for exactly this hop: it copies the SUBJECT verbatim
  // (who is asking, what they may see) and can only ever INTERSECT
  // `allowedTools` — widening is not expressible in its parameter type, which
  // `evals/security-context.mjs` asserts against its source. So this cannot
  // grant anything the gateway did not already grant, which is why it is not a
  // second gateway.
  //
  // NOT the `identity.isServiceCaller ? undefined : await allowedToolNames(...)`
  // shape used above, and that matters: `evals/permission-order.mjs` asserts
  // that expression appears EXACTLY ONCE in this file. A machine caller is
  // offered every tool unfiltered (16.B.18.3's named hole), so there is nothing
  // to narrow for one.
  let security = gatewaySecurity;
  if (routed.routed && agentKey !== gateAgentKey && !identity.isServiceCaller) {
    const agentTools = await allowedToolNames(supabase, agentKey, identity);
    security = deriveForAgent(gatewaySecurity, {
      agentKey,
      departmentKey: channel.agentDepartmentKey,
      allowedTools: agentTools,
    });
  }

  // ── 16.A.4 — THE ANSWERING PHASE, WHICH CAN BE DELIVERED TWO WAYS ─────────
  //
  // Everything ABOVE this line decides whether the request may run at all, and
  // every one of those decisions is an HTTP STATUS: 400 for a caller bug, 403
  // for identity, channel, policy and privileged parameters, 404 for an unknown
  // prompt version, 429 for the rate limit and the spend cap. Everything BELOW
  // it produces the answer.
  //
  // **That is the split streaming forces, and it is the reason the gates are
  // not inside here.** The moment a `text/event-stream` response is returned
  // the status code is already 200 and already sent; a refusal after that point
  // can only be a line of text in a body the client has begun rendering. So the
  // gates run first, unstreamed, exactly as they always have, and the stream
  // does not open until the request has been cleared to run. A caller that is
  // rate-limited gets the same 429 whether or not it asked for a stream.
  //
  // WHY A NESTED CLOSURE AND NOT A MODULE-LEVEL FUNCTION. This body reads about
  // thirty things the gates above resolved — `security`, `channel`, `identity`,
  // `employee`, `questionGuard`, `turnSource`, `pinnedPrompt`, the conversation
  // id, the clock. Lifting it out would mean an argument list of that size, and
  // an argument list of that size is precisely what 16.F.10 has just finished
  // removing from this request path for the second time. Keeping it in this
  // file is also what keeps `buildSecurityContext` appearing here exactly ONCE
  // — `evals/permission-order.mjs` counts construction sites across named files
  // and a new file would have been invisible to that census, which is the
  // quietest possible way to grow a second gateway.
  //
  // IT RETURNS A VALUE RATHER THAN A `NextResponse`. The three refusals that
  // genuinely belong inside the answering phase (policy, an unconfigured Dify,
  // a reasoner that threw) still carry their exact status, and the caller turns
  // that into a 403/502/503 in JSON mode or a visible `error` event in stream
  // mode. Nothing about which turns are refused, or with what words, changed.
  //
  // ITS BODY IS DELIBERATELY NOT RE-INDENTED. Six hundred lines shifted two
  // columns would be a six-hundred-line diff over a change that moved no logic
  // at all, on a wave with no CI run and no deployment to catch what such a
  // diff hides. The reviewable diff is the one where the only lines that
  // changed are the lines that changed.
  type AskOutcome =
    | { kind: "ok"; body: Record<string, unknown> }
    | { kind: "http"; status: number; body: Record<string, unknown> };

  async function produceAnswer(onEvent?: (event: ReasonerEvent) => void): Promise<AskOutcome> {
  let answer: string;
  let modelUsed: string;
  // 16.A.11 — THE LANE. Did this turn reach a model AT ALL, decided once, at
  // the same four points modelUsed is already set below, never inferred from
  // model_used afterwards. Distinct from routingLabel: that answers WHICH
  // TIER and only means anything once a request is already known to need a
  // model, so it stays null for two of this variable's three values. See
  // lib/brain/lane.ts for what each value means and why a fourth
  // ("fast_path", 16.A.6) is not on the list yet.
  let lane: Lane;
  // Undefined for the Dify branch and for the static introduction — neither
  // reports tokens. Left undefined rather than zeroed: zero is a claim that a
  // call consumed nothing, which is a different statement from "not measured".
  let usage: LlmUsage | undefined;
  // What the router decided, so a downgrade is visible in the log rather than
  // something to infer from which model happened to answer.
  let routingLabel: string | null = null;
  // 15.1.3 — THE LEDGER. Every one of these is a value this route already has
  // and used to throw away. Declared beside answer/modelUsed/usage because
  // they are decided inside the branch and written after it, the same shape.
  // Null for the Dify branch and the static introduction, correctly: neither
  // picks a tier or runs a prompt, and zero would be a claim rather than an
  // absence.
  let tierUsed: string | null = null;
  let providerKey: string | null = null;
  /**
   * 6.15.5 / 0198. NULL means NOT CHECKED, never clean — the same three-state
   * rule as `guard_verdict` two columns along. A reasoner that cannot see its
   * own tool results (the Dify handoff) leaves this undefined and it stays
   * NULL, which is the honest answer rather than a green tick for a check that
   * did not happen.
   */
  let figureCheck: { checked: number; unsupported: string[] } | null = null;
  let promptVersionUsed: string | null = null;
  // Empty for the Dify branch and the static introduction, correctly: neither
  // calls a tool, so there is no path to record.
  // 16.E.11.12. Loaded once where the prompt is built, reused when the answer
  // is assembled. Stays empty when the prompt path did not run (a cache hit,
  // the identity fast path), which correctly yields no uncertainty line.
  let escalationRoutes: EscalationRoute[] = [];
  let trace: ToolTrace[] = [];

  // 16.A.5. Resolved inside the reasoner branch, because the key includes the
  // FULLY ASSEMBLED prompt — base or pinned, plus the escalation block, plus the
  // channel formatting rules. Keying on the prompt VERSION would miss the last
  // two, and 0101/0102 made them differ per channel.
  let cacheAddress: ResolvedAddress | null = null;
  let cacheStatus: "hit" | "miss" | "disabled" | "not_eligible" | "stored" | "error" = "disabled";
  let cachedAt: string | null = null;

  if (isIdentityQuestion(body.question)) {
    // Read from the assistant record so an edit in the console takes effect,
    // falling back to the built-in constant when nobody has overridden it.
    answer = (await getAssistantConfig(supabase, agentKey)).introduction;
    modelUsed = "static:introduction";
    lane = "static_answer";
  } else if (reasoner === "dify") {
    const difyBaseUrl = process.env.DIFY_API_BASE_URL;
    const difyApiKey = process.env.DIFY_APP_API_KEY;

    if (!difyBaseUrl || !difyApiKey) {
      return {
        kind: "http",
        status: 503,
        body: {
          error:
            "BRAIN_REASONER=dify but Dify is not configured (DIFY_API_BASE_URL / DIFY_APP_API_KEY missing). " +
            "See ai/dify/apps/maintenance-brain-agent.yml.",
        },
      };
    }

    // Dify's Chat Messages API — https://docs.dify.ai (Chat App API).
    const difyResponse = await fetch(`${difyBaseUrl}/chat-messages`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${difyApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        inputs: { client_id: body.clientId ?? "" },
        query: body.question,
        response_mode: "blocking",
        // Prefer the resolved employee — a Lark asker has no email in the
        // request, only an open_id, so falling back to employeeEmail alone
        // would label every Lark question "anonymous" even when we know who
        // it was.
        user: employee?.email ?? body.employeeEmail ?? body.employeeExternalId ?? "anonymous",
      }),
    });

    if (!difyResponse.ok) {
      const text = await difyResponse.text();
      return {
        kind: "http",
        status: 502,
        body: { error: `Dify request failed: ${difyResponse.status} ${text}` },
      };
    }

    const difyResult = await difyResponse.json();
    answer = difyResult.answer ?? "";
    modelUsed = difyResult.metadata?.usage?.model ?? "dify_default";
    // A model answered — Dify's own, whichever it chose. reasoner_key already
    // records that this ran through the dify branch rather than direct; lane
    // does not need to say it twice.
    lane = "model";
  } else {
    try {
      // 16.B.8. THE POLICY ENGINE. docs/ARCHITECTURE_DECISION.md's gateway
      // diagram places this between identity and the (not yet built) unified
      // permission context, i.e. as early as possible after identity — but
      // this rule's subject is WHICH TOOLS this request could reach, which
      // does not exist until the line above has run. This is therefore the
      // earliest point in the CURRENT route where it can be evaluated
      // meaningfully, not a deliberately late placement. It sits before the
      // cache lookup below on purpose: a cached answer must not bypass a
      // policy that has since started firing, and the check is cheap (one
      // small reference-table read) relative to everything after it.
      //
      // Deliberately NOT evaluated for the identity-question fast path above
      // this branch or the dify branch below — neither computes a tool set at
      // all, so there is nothing here for this rule's subject to be. See
      // lib/brain/policy.ts's header for the same gap stated against
      // `undefined` tools (the service-caller case), which this inherits
      // rather than re-deciding.
      // 16.F.10: reads the gateway's context rather than a separately-derived
      // local. Still a compiler-enforced ordering link — `security` does not
      // exist until `buildSecurityContext` has run, which does not exist until
      // `allowedToolNames` has returned — so hoisting this above either still
      // fails to build.
      const policyVerdict = await checkToolCallPolicies(supabase, security.allowedTools);
      if (policyVerdict.verdict === "flag") {
        console.warn(`[brain/ask] policy flagged — ${policyVerdict.detail}`);
      } else if (policyVerdict.verdict !== "allow") {
        await recordRefusal(supabase, {
          channel: channelKey,
          reason: policyVerdict.reason ?? "policy_refused",
          employeeId: identity.employee?.id ?? null,
          identityHint: identity.employee?.email ?? body.employeeExternalId ?? null,
          question: body.question,
          detail: policyVerdict.detail,
        });
        return {
          kind: "http",
          status: 403,
          body: {
            error: policyVerdict.message ?? "This request is blocked by policy.",
            reason: policyVerdict.reason,
          },
        };
      }

      let { systemPrompt } = await getAssistantConfig(supabase, agentKey);

      // Pin a candidate prompt. Validated ABOVE this branch (16.0.2.8); by the
      // time we are here it has already resolved, so this is the application.
      if (pinnedPrompt) {
        systemPrompt = pinnedPrompt;
        // 15.1.3, guarantee 5. Set only where the prompt is actually APPLIED —
        // the identity fast path never reaches this line, so the ledger cannot
        // record a version that did not run.
        promptVersionUsed = body.promptVersionId ?? null;
      }

      // Append the escalation routing (migration 0054). Appended rather than
      // stored in the prompt itself so an edit in the console cannot delete it,
      // and so a person changing roles is a database change rather than a
      // deploy. It sits at the end of the stable prefix, so it caches.
      // Assigned to the OUTER `escalationRoutes` rather than a local, so the
      // answer path can name the same person the prompt was told about. Two
      // loads would be two chances to disagree about who handles what.
      escalationRoutes = await getEscalationRoutes(supabase, agentKey);
      systemPrompt += escalationPromptBlock(escalationRoutes);

      // FORMATTING, from THIS channel's config (15.2.3).
      //
      // It used to sit in the middle of the shared prompt, phrased entirely
      // about Lark — no tables, no headings — and therefore constrained the web
      // console, which renders HTML. Appended here for the same reasons the
      // escalation block is: a console prompt edit cannot delete it, and it
      // rides at the end of the stable prefix so it caches.
      //
      // 0101 seeded the identical text on all three channels, so this changed
      // nothing when it moved. An absent value appends nothing rather than
      // falling back to a hardcoded copy — a second copy is what this is
      // removing, and reintroducing one as a "safe default" would put the two
      // back out of step the first time somebody edits the row.
      const formatting = channel.config.formatting_rules;
      if (typeof formatting === "string" && formatting.trim()) {
        systemPrompt += `\n\n${formatting.trim()}`;
      }

      cacheAddress = resolveAddress({
        question: body.question,
        capabilities: identity.capabilities,
        assistantKey: agentKey,
        channelKey: channel.key,
        clientIdHint: body.clientId ?? null,
        systemPrompt,
      });

      // The READ gate must stay identical to the write gate’s first two branches,
      // or a turn could be stored and never looked up — a cache that only ever
      // grows. `cacheEligibility` refuses exactly these two for the same reasons.
      //
      // Placed AFTER the identity gate (capabilities must be resolved), AFTER the
      // rate limit (somebody who is over their cap should be told, not handed a
      // cheerful cached answer), and BEFORE routeQuestion() — which is itself a
      // model call, so a cache consulted after it has already spent what it exists
      // to save.
      const mayUseCache =
        cacheEnabled &&
        !identity.isServiceCaller &&
        turnSource === "human" &&
        // 16.B.1. A flagged question is never served FROM the cache either —
        // the read gate and the write gate must refuse the same turns, or an
        // entry can be stored and never looked up, or worse, the reverse.
        questionGuard.cacheSafe;
      const cached = mayUseCache
        ? await lookupAnswer(supabase, cacheAddress)
        : ({ hit: false, reason: "disabled" } as const);

      // 16.A.6 — FAST PATH, tried right after the cache lookup and before
      // anything else in this branch. A hit means no reasoner runs at all,
      // so this must resolve before the prefetch/routing/reasoner machinery
      // below even starts — hence computed here, not inside that block.
      // Skipped entirely on a cache hit: a stored answer is already cheaper
      // than the one Postgres round trip this costs.
      //
      // SAME GATE AS A LIVE TOOL CALL (16.A.6.3), and since 16.F.10 that is
      // true BY CONSTRUCTION rather than by two expressions being written
      // identically: this is handed the same `security` object direct.run()
      // gets a few lines below, so a refused or redacted result here refuses
      // and redacts identically to the slow path — see lib/brain/fast-path.ts.
      // The pair of arguments it used to take (`{capabilities, tools}`, both
      // `Set<string> | undefined`) is gone; there is one object and nothing to
      // mismatch.
      // `identity` (row-level ABAC, 16.B.14) is deliberately NOT passed here,
      // matching reasoner.ts's own call to executeBrainTool exactly: that
      // parameter is not yet threaded through a live question anywhere on
      // the model path either (see executeBrainTool's own doc comment —
      // "NOT YET POPULATED FROM A LIVE QUESTION"), so passing it only here
      // would apply a row-scope restriction to the fast path that the slow
      // path does not apply, which is the opposite of "the SAME gate".
      const fastPath = cached.hit ? null : await tryFastPath(supabase, body.question, security);

      if (cached.hit) {
        answer = cached.answer;
        // 15.0.4.1 — no model ran, and the ledger says so rather than naming one
        // that was never called.
        modelUsed = CACHE_HIT_MODEL;
        routingLabel = "cache-hit";
        lane = "cache_hit";
        cacheStatus = "hit";
        cachedAt = cached.createdAt;
        // usage, tierUsed, providerKey and trace stay at their declared values.
        // Zero would claim a call that consumed nothing; there was no call.
      } else if (fastPath) {
        // 16.A.6.4 — composed by a template, and the template says so: see
        // lib/brain/fast-path-rules.ts's buildXAnswer functions, every one of
        // which ends its answer with the same "no AI model was involved"
        // sentence. No paraphrase, because no model ever saw this question.
        answer = fastPath.answer;
        modelUsed = FAST_PATH_MODEL_SENTINEL;
        lane = "fast_path";
        // One real tool call happened — recorded exactly like a live one,
        // through the same summariseToolResult() the reasoner's own loop
        // uses, tagged [fast_path] the same way a prefetch hit is tagged
        // [prefetch] (16.A.7.4's precedent).
        trace = [fastPath.trace];
        // usage, tierUsed, providerKey stay at their declared values — no
        // model ran, so none of them were produced.
        // 16.0.2.8's own rule, applied to the second no-model path: a pinned
        // prompt version cannot have been exercised by an answer no model
        // ever saw.
        if (body.promptVersionId) promptVersionApplies = false;
      } else {
        // 16.A.7 — PRE-EMPTIVE FIRST LOOKUP, fired here and nowhere earlier.
        //
        // Everything it needs is already resolved: since 16.F.10 that is the
        // single `security` object — the same one the model's own tool calls
        // are gated by — instead of the two loose `Set<string> | undefined`
        // arguments it used to take in positions 4 and 5. A prefetch is not
        // exempt from the gate a live tool call gets, and firing before the
        // context existed would mean guessing at both halves of it.
        //
        // THIS CALL WAS THE ITEM'S OWN WORKED EXAMPLE, STILL LIVE. It read
        // `firePrefetchForQuestion(conversationId, supabase, body.question,
        // capabilities, tools)` — five positional parameters whose last two
        // were the identical type, so swapping them compiled. There is now one
        // argument and nothing to swap.
        //
        // Placed BEFORE routeQuestion() and its own Promise.all, not after:
        // this call is synchronous and does not await anything, so the
        // speculative search_clients round trip(s) it starts run CONCURRENTLY
        // with routing-config resolution and routeQuestion()'s own classifier
        // call below, rather than queuing behind them. Never awaited, and
        // never will be — see lib/brain/prefetch.ts's header for why blocking
        // on this here would defeat the entire point.
        //
        // Consumed, if at all, from inside the reasoner's own tool dispatch
        // (reasoner.ts → tools.ts's executeBrainTool, "search_clients" case) —
        // never injected into the model's context here. A wrong guess costs
        // one extra concurrent query and nothing else; see
        // lib/brain/prefetch-candidates.ts for the measured reason most
        // sentence-shaped questions will miss it safely rather than use it.
        firePrefetchForQuestion(conversationId, supabase, body.question, security);

        // 16.F.12 — TWO SEPARATE QUERIES, deliberately, not one .select() list
        // naming all four columns together. PostgREST errors — and returns
        // null `data`, not a partial result — for a select naming a column
        // that does not exist (CLAUDE.md: "POSTGREST FAILS SILENTLY ON A BAD
        // COLUMN NAME").
        // During the window between this code deploying and migration 0144
        // landing (CLAUDE.md's "MIGRATE-BEFORE-DEPLOY WINDOW"), a merged query
        // would have failed AS A WHOLE and silently read `model_routing` as
        // undefined too — switching routing off for every assistant, which is
        // the exact regression this item was built not to cause. Run
        // concurrently so the split costs no latency.
        const [{ data: routingCfg }, policyRow] = await Promise.all([
          supabase.from("assistants").select("model_routing").eq("key", agentKey).maybeSingle(),
          supabase
            .from("assistants")
            .select("preferred_tier, fallback_tier, task_ceiling_tier")
            .eq("key", agentKey)
            .maybeSingle()
            .then(({ data, error }) => {
              if (error) {
                console.warn(`[brain/ask] could not read model policy for "${agentKey}" — ${error.message}`);
                return null;
              }
              return data;
            }),
        ]);
        const routed = await routeQuestion(body.question, Boolean(routingCfg?.model_routing));
        if (routed.fallbackReason) {
          console.warn(`[brain/ask] routing fell back to medium — ${routed.fallbackReason}`);
        }

        // The agent's own bias on top of the classifier's verdict (16.F.12) —
        // composes with routeQuestion/pickModel, does not replace either. See
        // lib/brain/model-policy.ts for the three-field precedence.
        const policy = readModelPolicy(policyRow);
        let chains: Partial<Record<Tier, ChainEntry[]>> = {};
        // Only read the registry snapshot when a fallback_tier could actually
        // use it — every assistant today has none set, so this is a no-op.
        if (policy?.fallbackTier) chains = await tierChains();
        const adjusted = applyModelPolicy(routed, policy, chains);

        // A caller may FORCE a tier, and only a machine caller may do it.
        //
        // This exists for the benchmark the programme plan asks for in §5 —
        // "model routing benchmarked against real Verz tickets". Deciding whether
        // the cheap tier can run the tool loop requires actually running the
        // suite on it, and there was no way to ask for that.
        //
        // Service-caller only, because letting anyone pick their own model turns
        // a cost control into a suggestion. Applied AFTER the agent's own policy,
        // and the policy is never consulted here — a forced tier is a deliberate
        // human override for a benchmark and must still win outright.
        const forced = identity.isServiceCaller ? body.tier : undefined;
        const tier = forced && ["cheap", "medium", "strong"].includes(forced) ? forced : adjusted.tier;
        routingLabel = forced
          ? `forced:${forced}`
          : adjusted.policyApplied
            ? `${routed.label}+${adjusted.policyApplied}`
            : routed.label;
        tierUsed = tier;
        console.log(`[brain/ask] tier=${tier} (${routingLabel})`);

        // 15.4.4 — THROUGH THE SEAM, not around it.
        //
        // This called `answerQuestion` directly, which left `direct.run()` in
        // lib/brain/reasoners.ts as dead code: the whole Reasoner registry —
        // the six guarantees, GUARANTEEING_REASONERS, all of 15.4.1 — had no
        // importer anywhere in the repo. Both files say the seam exists so that
        // "switching reasoners is a config change, not a rewrite", and that was
        // not true of a route calling the implementation directly.
        //
        // ONLY the direct path moves. The dify branch above stays where it is,
        // deliberately: it is a different request shape end to end, and routing
        // it through here would imply the guarantees hold — which is the one
        // claim that must not be made about a handoff.

        // 16.E.17 wiring — single-agent path only (produceAnswer), never the
        // fan-out dispatcher (dispatchOneFanoutAgent): no established
        // multi-agent shape for "the previous turn" when this turn is itself
        // N concurrent sub-answers, the same restraint cache/fast-path
        // already apply to fan-out sub-calls.
        //
        // `channelKey` below is session-memory.ts's OWN param name for what
        // it actually queries — ai_conversations.channel, the KIND ("lark"/
        // "web"/"api") — NOT this file's own `channelKey` local (the
        // resolved DOOR, e.g. "mira-api", used for 16.0.5.4.6's fix a few
        // waves ago). Passing the wrong one here would not error; it would
        // just silently never match a row.
        const sessionMemory = await resolveSessionMemory(supabase, {
          currentEmployeeId: employee?.id ?? null,
          channelKey: kind,
          excludeConversationId: conversationId,
          explicitPreviousConversationId: body.previousConversationId ?? null,
          currentAllowedTools: security.allowedTools,
        });

        const result = await direct.run({
          supabase,
          question: body.question,
          clientIdHint: body.clientId,
          sessionContext: sessionMemory?.contextLine,
          systemPrompt,
          // 16.F.10. ONE object, built by the gateway above, carrying the tool
          // set AND the capability set that used to arrive here as two
          // independent, optional, identically-typed fields. The service-caller
          // exemption (both undefined, so nothing changes for n8n or Dify) is
          // applied once inside the builder rather than restated here.
          security,
          tier,
          promptVersionId: promptVersionUsed,
          // 16.A.2: generated above, before any of this started, so a question that
          // dies mid-loop still has an id. Here it decides whether this
          // conversation keeps its tool payloads for replay.
          conversationId,
          // 16.A.13.3 — THE SAME INSTANT `latency_ms` IS MEASURED FROM, so the
          // reasoner's wall-clock budget bounds the request rather than just
          // the loop inside it. Everything between `startedAt` and here —
          // identity resolution, the rate-limit check, the prefetch and
          // routeQuestion()'s own model call — used to sit OUTSIDE the budget:
          // measured at 6,667ms best and 21,684ms worst over the turns that
          // actually spent it, which is why an "85s" ceiling produced answers
          // recorded at 106,684ms. Handing the loop the request's own clock is
          // what makes the number mean what it says.
          turnStartedAt: startedAt,
          // 16.A.4 — THE ONLY LANE THAT CAN STREAM, and passing it only here
          // is the honest statement of that. The cache hit, the fast path and
          // the stored introduction all produce their whole answer in one
          // step with no model involved, so there is nothing incremental for
          // them to report; they arrive on the `final` event a few hundred
          // milliseconds later, which is faster than any streamed answer.
          // Undefined in JSON mode, which is what makes the provider request
          // identical to the one this route has always made.
          onEvent,
        });
        answer = result.answer;
        modelUsed = result.model;
        // A model call was attempted this turn — including the
        // 'deadline:exceeded' outcome (lib/brain/reasoners.ts), which spent
        // real tool rounds before its wall-clock budget ran out. That is a
        // failure OUTCOME of the model lane, not an absence of one.
        lane = "model";
        // The reasoner has always returned this and the route has always thrown
        // it away, which left every cost figure in the console an estimate and
        // `assistants.spend_cap_usd` unenforceable.
        usage = result.usage;
        trace = result.trace;
        // The provider that actually served it, from the adapter the model
        // resolved to — which is what this comment claimed since 15.5.2 and what
        // the line underneath it did not do. It read process.env.BRAIN_LLM_PROVIDER,
        // so the ledger recorded the env var rather than the vendor. Correct today
        // only because one provider is active and the env var names it; measured
        // across 127 conversations, all moonshot. The first active Claude row in
        // any tier would have had this reporting moonshot for a Claude answer.
        providerKey = result.providerKey ?? null;
        figureCheck = result.figureCheck ?? null;
      }
    } catch (e) {
      // Record the path before returning the failure. This is the branch the
      // trace table exists for: no `ai_conversations` row is written here, so
      // without this a failed answer leaves nothing at all behind and the only
      // evidence is a line in the Vercel log that scrolls away in a week.
      if (e instanceof ReasonerError)
        await writeTrace(supabase, conversationId, e.trace, agentKey);
      // 16.A.7 — this branch is the one realistic path that fires a prefetch
      // and then never reaches the cleanup below (a platform-level kill is
      // the other, and lib/brain/prefetch.ts's own TTL sweep is what bounds
      // that one instead — nothing runs here at all when Vercel kills the
      // function outright).
      clearPrefetch(conversationId);
      return {
        kind: "http",
        status: 502,
        body: { error: `Reasoner failed: ${e instanceof Error ? e.message : String(e)}` },
      };
    }
  }

  // 16.A.7 — the success-path cleanup. Covers the identity-question and dify
  // branches too (a harmless no-op there: nothing was ever fired for them,
  // since firePrefetchForQuestion only runs inside the direct reasoner's
  // not-cached branch above) as well as the ordinary reasoner success path.
  clearPrefetch(conversationId);

  // 16.B.1, THE SECOND CALL SITE, and the one that bites on the surface the
  // item actually names. Ticket subjects and Lark notes never reach the
  // gateway: they arrive inside tool results, on a `role: "tool"` message,
  // after this request was already let through. If the model complied, the
  // compliance is in the text it just wrote.
  //
  // NEVER refuses. The answer was produced and paid for, and the person in
  // front of it has already seen the tool result anyway. What this stops is it
  // being stored and served to the other 111 people on the same fingerprint.
  // ── 16.E.20.6 + .7 — WHERE THIS CAME FROM, AND HOW OLD IT IS ──────────────
  //
  // Note 14. Appended HERE — before the cache write and before the conversation
  // insert — and the placement is the opposite of the disclaimer's, for a
  // reason worth stating.
  //
  // The disclaimer is a constant, true of any answer, so it is appended after
  // the cache write and applies to hits as well. This line is a FACT ABOUT THIS
  // ANSWER: which systems it drew on and when those were last synced. Cached
  // with the answer it stays true, because it describes the data that answer
  // actually used. Recomputed at hit time it would describe a sync the cached
  // answer never saw — an answer built at 01:00 stamped with the 03:00 run.
  //
  // Two extra round trips on a turn whose median is ~7.8s, and only when tools
  // actually ran. Skipped entirely for a cached or static answer, which have no
  // trace.
  // 16.E.11. Derived HERE rather than beside the conversation row, because the
  // uncertainty line below needs it too. One derivation, two consumers: the
  // text a person reads and the number the row stores can never disagree about
  // the same turn.
  const answerConfidence = deriveConfidence(trace);

  if (trace && trace.length > 0) {
    try {
      const [{ data: srcRows }, { data: connRows }] = await Promise.all([
        supabase.from("tool_sources").select("tool_name, connection_key"),
        supabase.from("connections").select("key, name, last_run_at, last_run_status"),
      ]);
      const toolSources = new Map<string, string[]>();
      for (const r of srcRows ?? []) {
        const list = toolSources.get(r.tool_name) ?? [];
        list.push(r.connection_key);
        toolSources.set(r.tool_name, list);
      }
      // What this answer actually rested on, computed BEFORE the provenance
      // line so that line can be narrowed to the systems these records live
      // in rather than every system the tool could have read.
      // FILTERED TO WHAT THE ANSWER ACTUALLY SAYS. The reasoner receives a
      // whole client_360 and picks from it, so citing everything it returned
      // credited a one-line hosting answer to fourteen Laravel records —
      // reported by Rupash twice. citationsUsedIn keeps only records whose own
      // distinctive values appear in the reply.
      const citedRecords = citationsUsedIn(answer, trace.flatMap((t) => t.citations ?? []));

      // `citedRecords` is passed so the SYSTEMS named match the RECORDS named.
      // Without it this reported every system find_client could have touched.
      const line = buildProvenanceLine(trace, toolSources, connRows ?? [], citedRecords);
      // OPENS THE FOOTER WITH A RULE. Rupash, 2026-08-29: "--- on top before
      // this starts so that we know that this is not the part of the real
      // output but just a sources." Everything below the rule is machinery —
      // where it came from and how old it is — and the rule is what tells a
      // reader at a glance that the answer itself has ended.
      if (line) answer = `${answer}\n\n---\n\n${line}`;

      // WHICH RECORDS, not just which systems. Rupash: "quote the source of
      // the information ... so that we can know if the answer is accurate or
      // not." The provenance line above names Freshdesk and Laravel; this one
      // names maintenance record #4087 and Lark line recuTxHnLm.
      //
      // Read out of what the tools RETURNED, never asked of the model — a
      // model will happily produce a plausible record number for an answer it
      // invented, and a fabricated citation is worse than none because it is
      // more convincing.
      const cited = renderCitations(citedRecords);
      // Joins the block the provenance line opened, or opens it itself when
      // no provenance line was produced. Never a second rule.
      if (cited) {
        answer = /\n---\n/.test(answer)
          ? `${answer}\n${cited}`
          : `${answer}\n\n---\n\n${cited}`;
      }

      // 16.E.11.12 — UNCERTAINTY, NAMED. Rupash asked for this in the live
      // group chat after seeing the measured rate: 5.2% of human questions.
      //
      // BEFORE the cache write, like provenance and unlike the disclaimer: it
      // is a fact about THIS answer’s evidence, so a cache hit re-serving it
      // is re-serving something still true. Recomputed at hit time it would
      // describe a lookup that answer never made.
      //
      // NOT on the `api` channel. A machine caller has no person to ask, and
      // appending to eval output would change the text every suite matches on.
      if (body.channel !== "api" && answerConfidence.score < LOW_CONFIDENCE) {
        const uncertainty = buildUncertaintyLine(agentKey, answerConfidence.reasons, escalationRoutes, body.question);
        if (uncertainty) answer = `${answer}

${uncertainty}`;
      }
    } catch (e) {
      // Best-effort, and NOT retried. A missing provenance line is a smaller
      // harm than a failed answer, and this is the one place in the turn where
      // that trade is clearly right — unlike the conversation insert, where a
      // lost row is a lost cost against the spend cap.
      console.warn(`[brain/ask] could not build the provenance line — ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const answerGuard = guardAnswer(answer, injectionMode);
  if (!answerGuard.cacheSafe) {
    console.warn(`[brain/ask] injection guard flagged the ANSWER — ${answerGuard.detail}`);
  }
  // 0118. NULL means NOT CHECKED and must never be read as clean — the same
  // rule as an unrated conversation never folding into neutral.
  const guardVerdict =
    injectionMode === "off"
      ? null
      : !questionGuard.cacheSafe
        ? `flagged:${questionGuard.hits.map((h) => h.rule).join(",") || questionGuard.reason}`
        : !answerGuard.cacheSafe
          ? `flagged:answer/${answerGuard.hits.map((h) => h.rule).join(",") || answerGuard.reason}`
          : "clean";

  const latencyMs = Date.now() - startedAt;

  // Priced at the rates in force now, and stamped onto the row. A cost
  // recomputed later against a changed price list is not what this call cost.
  const { costUsd, reason: costReason } = await computeCost(supabase, modelUsed, usage, providerKey);
  if (usage && costUsd === null) {
    // Worth a line in the log rather than silence: an unpriced model is how a
    // spend figure quietly becomes an undercount.
    console.warn(`[brain/ask] not priced — ${costReason}`);
  }


  const conversationRow = {
      id: conversationId,
      channel: body.channel ?? "api",
      requested_by_employee_id: employee?.id ?? null,
      client_id: body.clientId ?? null,
      question: body.question,
      model_used: modelUsed,
      answer,
      latency_ms: latencyMs,
      input_tokens: usage?.inputTokens ?? null,
      output_tokens: usage?.outputTokens ?? null,
      reasoning_tokens: usage?.reasoningTokens ?? null,
      cached_input_tokens: usage?.cachedInputTokens ?? null,
      cost_usd: costUsd,
      // 15.1.3. Recorded as they were at the time; no FK on the text keys, so
      // "mira answered this in August" survives mira being renamed or retired.
      // 16.0.5.4: read from the resolved door, not compiled in. A door names
    // the agent behind it; the route does not get to decide which.
    assistant_key: agentKey,
      // The real `channels.key` (0099). This held the KIND until now, which
      // duplicated `channel` in a column named as though it referenced
      // channels.key — and a column that reads like a foreign key gets joined
      // on eventually.
      channel_key: channel.key,
      tier: tierUsed,
      reasoner_key: reasoner,
      provider_key: providerKey,
      prompt_version_id: promptVersionUsed,
      // 15.1.4 / 0096. WHY this tier was chosen, not only which one answered.
      // Computed a hundred lines above and, until now, only console.logged —
      // so it survived exactly as long as a serverless log, which cannot be
      // joined against anything. "routing-off" and "standard" both land on
      // medium and have opposite causes.
      routing_label: routingLabel,
    // 16.A.11. Decided at the same four points model_used is set above, never
    // derived from it here — see the declaration site for why that matters.
    lane,
    // 16.B.1 / 0118. NULL means NOT CHECKED, never clean.
    guard_verdict: guardVerdict,
    // 15.1.7. What this turn WAS. Adoption counts `human` only; the spend cap
    // counts every row regardless, because an eval spends real money.
    source: turnSource,
    // 16.E.11 / 0174. DERIVED FROM THE TRACE, never asked of the model — see
    // `answer-confidence.ts`. Written WITH the row rather than patched in
    // afterwards, so a turn cannot exist unscored: a follow-up UPDATE would
    // fail independently and leave NULL, which this column defines as "never
    // scored" and would then be indistinguishable from a row predating 0174.
    confidence: answerConfidence.score,
    confidence_reasons: answerConfidence.reasons,
    // 6.15.5 / 0198. Written WITH the row for the same reason `confidence` is:
    // a follow-up UPDATE would fail independently and leave NULL, which this
    // column defines as "never checked" and would then be indistinguishable
    // from a row predating the migration.
    figure_check: figureCheck,
  };

  // RETRY ONCE, THEN SAY SO (15.1.4).
  //
  // This row carries `cost_usd`, and the spend cap is computed from these
  // rows. A failed insert therefore means the request cost nothing as far as
  // the cap is concerned — one failure is a rounding error, a persistent one
  // means the cap silently stops capping while every response still looks
  // successful.
  //
  // One retry, not three: the realistic causes are a transient blip, which a
  // second attempt fixes, or a schema or constraint problem, which no number of
  // attempts fixes. A third would only add latency to the case already lost.
  let conversation: { id: string } | null = null;
  let insertError: { message: string; code?: string } | null = null;

  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await supabase.from("ai_conversations").insert(conversationRow).select().single();
    if (!res.error) {
      conversation = res.data;
      insertError = null;
      break;
    }
    insertError = res.error;
    if (attempt === 0) {
      console.warn("[brain/ask] conversation insert failed, retrying once", res.error.message);
    }
  }

  if (insertError) {
    console.error(
      "[brain/ask] failed to log conversation after a retry — this turn's cost " +
        "will NOT reach the spend cap",
      insertError
    );
  }

  // Awaited, not fired and forgotten. A promise left floating after the
  // response is returned has no guarantee of completing on a serverless
  // platform — the function can be frozen the moment the response is sent —
  // and this is one insert of at most six rows against a request that has
  // already spent 20-40 seconds in the model.
  // 16.A.5. After the conversation insert, so the entry can name the turn that
  // produced it. Awaited rather than floated, for the same serverless reason
  // writeTrace is: the function can be frozen the moment the response returns.
  if (cacheEnabled && cacheAddress && cacheStatus !== "hit") {
    const eligible = cacheEligibility({
      isServiceCaller: security.isServiceCaller,
      turnSource,
      // 16.F.10 — the SAME OBJECT handed to direct.run(), so eligibility sees
      // exactly what redaction saw. It used to be the same EXPRESSION, written
      // out again here, and the comment on it warned that passing
      // `identity.capabilities` instead would let a service caller's unredacted
      // answer be stored under a narrow fingerprint. That warning is now
      // structural: there is one object, built once, and this reads it.
      //
      // `cacheEligibility` still takes the two as separate parameters rather
      // than a context, deliberately — they are a `boolean` and a `Set`, so
      // there is no swap hazard between them, and its own eval
      // (`evals/cache-capability-split.mjs`) constructs them directly in a
      // dozen fixtures. Changing its signature would be churn for no boundary.
      capabilities: security.capabilities,
      answer,
      trace,
    });
    // Both halves. A flagged QUESTION must not have its answer stored either,
    // and `eligible` knows nothing about the guard.
    if (eligible.cacheable && questionGuard.cacheSafe && answerGuard.cacheSafe) {
      const res = await storeAnswer(supabase, {
        address: cacheAddress,
        question: body.question,
        assistantKey: agentKey,
        channelKey: channel.key,
        clientIdHint: body.clientId ?? null,
        answer,
        modelUsed,
        tier: tierUsed,
        providerKey,
        toolsUsed: eligible.toolsUsed,
        sourceConversationId: conversationId,
      });
      cacheStatus = res.stored ? "stored" : "error";
    } else {
      cacheStatus = "not_eligible";
      console.log(`[brain/ask] not cached — ${eligible.reason}`);
    }
  }

  await writeTrace(supabase, conversationId, trace, agentKey);

  // 16.A.4. THE AUTHORITATIVE PAYLOAD, and it is the SAME OBJECT in both
  // delivery modes — this is what the JSON response body is, and what the
  // stream's closing `final` event carries. One expression, so a streamed turn
  // and a blocking turn cannot report different answers, different conversation
  // ids or different caveats for the same question. Notice what it comes after:
  // the conversation insert, the cache write and the trace write have all
  // already happened, so `final` describes a turn that is fully recorded rather
  // than one still being written down.
  return {
    kind: "ok",
    body: {
    // Rupash's note 12. Appended HERE and nowhere earlier, deliberately:
    //
    //   * the conversation insert and the cache write have both already
    //     happened (see the comment above), so `ai_conversations.answer` and
    //     `answer_cache` keep the RAW model answer. The log stays clean and the
    //     cache is not poisoned with a notice that would then be double-added
    //     on the next hit.
    //   * a cache HIT returns through this same expression, so a cached answer
    //     carries the notice too. Appending before the cache write would have
    //     given it to the first asker only.
    //   * it is one expression feeding both delivery modes, so a streamed turn
    //     and a blocking turn cannot disagree about whether it appeared.
    //
    // NOT applied to the static introduction lane: that answer is a stored
    // string, not model output, and it already carries Rupash's own longer
    // caveat. Stamping "AI-generated" on hardcoded text would be false — the
    // same reason refusals, which are all hardcoded, never reach this line.
    answer: MODEL_FREE_LANES.has(lane) ? answer : withDisclaimer(answer),
    // Reported from the row that was actually written, not from the id we
    // minted: if the insert failed there is no conversation to point a
    // follow-up at, and saying otherwise would be a lie the client acts on.
    conversationId: conversation?.id ?? null,
    latencyMs,
    // 15.1.4. Present ONLY when the turn was not recorded, so an ordinary
    // response is unchanged and nothing has to start reading a new field.
    //
    // The answer is still returned. The model was paid for and somebody asked
    // a real question; withholding it would turn a bookkeeping failure into a
    // service failure. What the caller gets is the knowledge that this turn is
    // absent from cost, adoption and quality reporting — and that no rating can
    // be attached to it, because there is no row to attach one to.
    // 16.0.2.8. Present only when a version was pinned and could not be
    // applied, so an ordinary response is unchanged. Without it a harness
    // counts a canned introduction as a passing test of a prompt that never
    // ran, and reports it green.
    ...(promptVersionApplies
      ? {}
      : {
          promptVersionApplied: false,
          promptVersionNote:
            "This question is answered from the assistant's stored introduction without calling a " +
            "model, so the pinned prompt version was not exercised. Exclude this turn when scoring " +
            "the version rather than counting it as a pass.",
        }),
    ...(insertError
      ? {
          recorded: false,
          recordedError:
            "This answer was not written to the conversation log, so it is missing from " +
            "cost and usage reporting and cannot be rated. The answer itself is unaffected.",
        }
      : {}),
    },
  };
  }

  // ── 16.F.19 wiring — THE FAN-OUT ANSWERING PHASE ──────────────────────────
  //
  // A SIBLING of produceAnswer(), not a modification of it — deliberately.
  // That closure is ~670 lines the single-agent path has been proven
  // against for weeks; refactoring it to share code with a brand-new branch
  // would risk the one thing that must not happen here, which is breaking
  // mira-api/mira-web or the non-spanning mira-lark case. This function
  // reuses the SAME underlying primitives (getAssistantConfig,
  // getEscalationRoutes, routeQuestion, readModelPolicy/applyModelPolicy,
  // direct.run, computeCost, guardAnswer, writeTrace) rather than
  // reimplementing any of their logic — only the ORCHESTRATION of "call
  // these in order, once per participating agent" is written twice, and
  // that is a much smaller, more mechanical duplication than a decision
  // rule would be.
  //
  // SAME OUTCOME SHAPE AS produceAnswer(): both are `(onEvent?) =>
  // Promise<AskOutcome>`, so the streaming/non-streaming envelope at the
  // bottom of this file needs no change at all — it already treats
  // produceAnswer() as a value, and picking between the two is one ternary
  // there, not two copies of the delivery code.
  //
  // NO INCREMENTAL DELTAS. `onEvent` is accepted (so the signature matches)
  // but never called — a fan-out has no single token stream to preview,
  // the identical shape cache-hit and fast-path already use for the same
  // reason. The streaming wrapper still sends exactly one `final` event
  // once this resolves, which is what those two paths already prove works.
  //
  // KNOWN, NAMED LIMITATION: a sub-agent whose direct.run() throws loses
  // its PARTIAL trace. fanOut()'s own dispatchOne already guarantees the
  // failure becomes a real, visible `verdict: "error"` part rather than
  // aborting the whole turn — that property is reused, not rebuilt — but
  // it captures only `err.message`, not the ReasonerError-carried partial
  // trace the single-agent path's catch block writes. Acceptable for v1: a
  // failed sub-agent is still named and visible, just without a trace row
  // to inspect afterward.
  async function produceFanoutAnswer(onEvent?: (event: ReasonerEvent) => void): Promise<AskOutcome> {
    void onEvent;
    const span = agentSpan;
    if (!span) {
      // Defensive — produceFanoutAnswer is only ever selected when agentSpan
      // is set. See the ternary at the two call sites below.
      return { kind: "http", status: 500, body: { error: "internal: fan-out selected with no span" } };
    }

    async function assembleFanoutPrompt(assistantKey: string): Promise<string> {
      let systemPrompt = (await getAssistantConfig(supabase, assistantKey)).systemPrompt;
      const routes = await getEscalationRoutes(supabase, assistantKey);
      systemPrompt += escalationPromptBlock(routes);
      const formatting = channel.config.formatting_rules;
      if (typeof formatting === "string" && formatting.trim()) {
        systemPrompt += `\n\n${formatting.trim()}`;
      }
      return systemPrompt;
    }

    async function dispatchOneFanoutAgent(
      assistantKey: string,
      question: string,
      agentSecurity: typeof gatewaySecurity
    ) {
      const rowId = crypto.randomUUID();
      const dispatchStartedAt = Date.now();

      // ── 16.F.25 — A LEG RUNS WITH ITS OWN AGENT'S TOOLS, NOT THE GATEWAY'S ──
      //
      // `fanOut` hands every leg the SAME SecurityContext it was called with —
      // deliberately, and correctly: one identity, never re-derived, never
      // unioned (fanout.ts property (a)). But that object's `allowedTools` was
      // resolved for the GATEWAY agent, which on a routing door is the
      // department generalist `mira` with all ten tools. So an `ssl` leg was
      // being offered `client_360`, `client_tickets`, `expiring_maintenance`
      // and `portfolio_summary` — none of which `assistant_permitted_tools`
      // grants it.
      //
      // The single-agent path has narrowed correctly since 16.F.15.2
      // (`deriveForAgent`, above). The fan-out path had no equivalent, so
      // "a specialist's narrow tool set is part of what the specialist IS"
      // held on one path and not the other.
      //
      // MEASURED BEFORE FIXING, because the difference matters: across 68 real
      // fan-out legs making 114 tool calls, ZERO went outside their own grant.
      // So this was never exercised — the boundary was being held by each
      // specialist's SYSTEM PROMPT. That is exactly what this repo says does
      // not count ("a prompt instruction is not an enforcement"), and it is one
      // unlucky question away from mattering.
      //
      // `deriveForAgent` only ever INTERSECTS (security-context.ts), so this
      // cannot widen a leg's rights, and the asker's capabilities — which is
      // what field redaction reads — are copied verbatim and untouched.
      let legSecurity = agentSecurity;
      if (!identity.isServiceCaller) {
        const legTools = await allowedToolNames(supabase, assistantKey, identity);
        legSecurity = deriveForAgent(agentSecurity, {
          agentKey: assistantKey,
          departmentKey: channel.agentDepartmentKey,
          allowedTools: legTools,
        });
      }

      const [systemPrompt, [{ data: routingCfg }, policyRow]] = await Promise.all([
        assembleFanoutPrompt(assistantKey),
        Promise.all([
          supabase.from("assistants").select("model_routing").eq("key", assistantKey).maybeSingle(),
          supabase
            .from("assistants")
            .select("preferred_tier, fallback_tier, task_ceiling_tier")
            .eq("key", assistantKey)
            .maybeSingle()
            .then(({ data, error }) => {
              if (error) {
                console.warn(`[brain/ask fan-out] could not read model policy for "${assistantKey}" — ${error.message}`);
                return null;
              }
              return data;
            }),
        ]),
      ]);

      // Per agent, not shared across the fan-out — an agent's own
      // `model_routing` flag and its own tier policy (16.F.18) can
      // genuinely differ from a sibling's, and a fan-out that silently
      // picked one tier for everyone would make that per-agent setting
      // pointless for exactly the questions that most need it.
      const routed = await routeQuestion(question, Boolean(routingCfg?.model_routing));
      const policy = readModelPolicy(policyRow);
      let chains: Partial<Record<Tier, ChainEntry[]>> = {};
      if (policy?.fallbackTier) chains = await tierChains();
      const adjusted = applyModelPolicy(routed, policy, chains);
      const tier = adjusted.tier;
      const routingLabel = adjusted.policyApplied ? `${routed.label}+${adjusted.policyApplied}` : routed.label;

      // No cache lookup, no fast path — both are single-question
      // optimisations with no established multi-agent shape yet, and
      // skipping them is safe: a sub-call is simply not sped up by them,
      // never wrong. No prompt-version pinning either (service-caller-only,
      // out of scope for a mechanism nowhere near that testing workflow).
      const result = await direct.run({
        supabase,
        question,
        clientIdHint: body.clientId,
        systemPrompt,
        security: legSecurity,
        tier,
        conversationId: rowId,
        turnStartedAt: dispatchStartedAt,
        // onEvent deliberately omitted — see this function's own header.
      });

      const { costUsd, reason: costReason } = await computeCost(supabase, result.model, result.usage, result.providerKey ?? null);
      if (result.usage && costUsd === null) {
        console.warn(`[brain/ask fan-out] not priced — ${costReason}`);
      }

      // Computed once and reused for both columns -- calling deriveConfidence
      // twice would be two chances for the score and its stated reasons to
      // disagree about the same turn.
      const legConfidence = deriveConfidence(result.trace);

      const fanoutAnswerGuard = guardAnswer(result.answer, injectionMode);
      const fanoutGuardVerdict =
        injectionMode === "off"
          ? null
          : !questionGuard.cacheSafe
            ? `flagged:${questionGuard.hits.map((h) => h.rule).join(",") || questionGuard.reason}`
            : !fanoutAnswerGuard.cacheSafe
              ? `flagged:answer/${fanoutAnswerGuard.hits.map((h) => h.rule).join(",") || fanoutAnswerGuard.reason}`
              : "clean";

      const conversationRow = {
        id: rowId,
        channel: body.channel ?? "api",
        requested_by_employee_id: employee?.id ?? null,
        client_id: body.clientId ?? null,
        question,
        model_used: result.model,
        answer: result.answer,
        latency_ms: Date.now() - dispatchStartedAt,
        input_tokens: result.usage?.inputTokens ?? null,
        output_tokens: result.usage?.outputTokens ?? null,
        reasoning_tokens: result.usage?.reasoningTokens ?? null,
        cached_input_tokens: result.usage?.cachedInputTokens ?? null,
        cost_usd: costUsd,
        assistant_key: assistantKey,
        channel_key: channel.key,
        tier,
        reasoner_key: reasoner,
        provider_key: result.providerKey ?? null,
        prompt_version_id: null,
        routing_label: routingLabel,
        lane: "model" as Lane,
        guard_verdict: fanoutGuardVerdict,
        source: turnSource,
        // The correlator — the OUTER, request-level id every participating
        // agent's own row shares, so a future rollup can group them back
        // into one user-facing exchange. See migration 0162.
        fanout_group_id: conversationId,
        // 16.E.11. A FAN-OUT LEG IS SCORED TOO, from its OWN trace.
        //
        // Leaving this NULL would put live rows into the state 0174 reserves
        // for "never scored" -- rows predating the column -- and the two would
        // then be indistinguishable, which is the whole distinction that
        // column comment exists to protect.
        //
        // A leg is also the turn most worth scoring: it answers one part of a
        // question out of one agent's NARROWER tool set, so "ran and found
        // nothing" is likelier here than on the main path.
        confidence: legConfidence.score,
        confidence_reasons: legConfidence.reasons,
      };

      // RETRY ONCE, THEN SAY SO — same discipline the single-agent path
      // applies at its own insert, for the identical reason: this row
      // carries cost_usd, and a lost insert is a lost dollar as far as the
      // spend cap is concerned.
      let inserted = false;
      for (let attempt = 0; attempt < 2; attempt++) {
        const res = await supabase.from("ai_conversations").insert(conversationRow).select().single();
        if (!res.error) {
          inserted = true;
          break;
        }
        if (attempt === 0) {
          console.warn(`[brain/ask fan-out] conversation insert failed for "${assistantKey}", retrying once`, res.error.message);
        } else {
          console.error(`[brain/ask fan-out] failed to log "${assistantKey}"'s turn after a retry — this cost will NOT reach the spend cap`, res.error.message);
        }
      }
      void inserted;

      await writeTrace(supabase, rowId, result.trace, assistantKey);

      return { answer: result.answer, model: result.model, usage: result.usage, agentKey: assistantKey };
    }

    const reach = makeAgentReachCheck(supabase, identity);
    const unreachableRefusal: FanoutReachabilityRefusal = {
      reason: "agent_not_permitted",
      message: (key) => `You are not set up to reach the ${key} agent, so this part was not answered.`,
    };

    const result = await fanOut(
      gatewaySecurity,
      span.requests,
      (key, question, dispatchSecurity) => dispatchOneFanoutAgent(key, question, dispatchSecurity),
      reach,
      unreachableRefusal
    );

    // 16.F.24 — AN ERRORED LEG LEAVES A ROW, NOT JUST A SENTENCE.
    //
    // A leg that throws never reaches the insert above, so before this it was
    // shown to the asker as "### Hosting (could not answer)" and persisted
    // NOWHERE — no row, no tool_calls entry, no audit line. On 2026-08-28 the
    // 16.F.23 flake was investigated hours later and the evidence had already
    // been destroyed by design: `hasGaps` said a gap existed and could never
    // say why. Three concurrent sub-calls share one provider's capacity, so a
    // leg failing is expected occasionally — and a rate nobody can query is a
    // rate nobody checks.
    //
    // `model_used: "leg:error"` is a SENTINEL, exactly like the
    // "deadline:exceeded" one the reasoner already writes for a spent budget:
    // not a real model id, so computeCost() leaves it unpriced, and zero usage
    // because none was spent. That keeps "unpriced" meaning one thing.
    //
    // Best-effort and deliberately NOT retried, unlike the insert above: that
    // row carries cost_usd and a lost one is a lost dollar against the spend
    // cap. This one is diagnostic and costs nothing, so failing a user's
    // answer in order to record why part of it is missing would be the wrong
    // trade.
    for (const part of result.parts) {
      if (part.verdict !== "error") continue;
      const { error: legErr } = await supabase.from("ai_conversations").insert({
        channel: body.channel ?? "api",
        requested_by_employee_id: employee?.id ?? null,
        client_id: body.clientId ?? null,
        // The question THIS leg was given, not the user's original — for a
        // spanning turn they differ, and the per-leg one is what failed.
        question: span.requests.find((r) => r.key === part.key)?.question ?? body.question,
        model_used: "leg:error",
        answer: `[leg failed] ${part.error ?? "no message"}`,
        latency_ms: part.tookMs,
        input_tokens: 0,
        output_tokens: 0,
        cost_usd: 0,
        assistant_key: part.key,
        channel_key: channel.key,
        // tier and routing_label are deliberately LEFT NULL. They are the
        // outcome of a routing decision this leg never got far enough to make,
        // and writing the gateway's own values here would put a number in the
        // column that describes a choice nobody took — the flattering-figure
        // failure, in miniature.
        lane: "model" as Lane,
        source: turnSource,
        fanout_group_id: conversationId,
      });
      if (legErr) {
        console.error(`[brain/ask fan-out] could not record the failure of leg "${part.key}"`, legErr.message);
      }
    }

    // Combined, cheaply — each agent's answer under its own heading, no
    // extra synthesis model call. Keeps this in the question lane's cost
    // profile by construction: N concurrent calls, never N+1. Nothing is
    // dropped: a refused or errored part is still named, in order.
    const sections = result.parts.map((part) => {
      const heading = part.key.charAt(0).toUpperCase() + part.key.slice(1);
      if (part.verdict === "ok") return `### ${heading}\n\n${part.result?.answer ?? ""}`;
      if (part.verdict === "refused") return `### ${heading} (not answered)\n\n${part.refusalMessage ?? "This part was refused."}`;
      return `### ${heading} (could not answer)\n\n${part.error ?? "This part failed."}`;
    });
    const answer = sections.join("\n\n");
    const latencyMs = Date.now() - startedAt;

    return {
      kind: "ok",
      body: {
        // The fan-out path assembles its own payload and is easy to miss — the
        // single-agent return is 350 lines away and does the same thing. A
        // spanning question is still model output and needs the notice as much
        // as any other. `withDisclaimer` is idempotent, so a future refactor
        // that routes one path through the other cannot produce two.
        answer: withDisclaimer(answer),
        // No single conversationId — see fanoutGroupId, which correlates
        // the N real rows this turn wrote (one per participating agent,
        // see migration 0162's own header for why that shape was chosen
        // over one combined row).
        fanoutGroupId: conversationId,
        agentKeys: result.parts.map((p) => p.key),
        hasGaps: result.hasGaps,
        // WHICH keys gapped, and WHY, not just that something did.
        // fanout.ts goes to deliberate trouble to keep "refused" (permission —
        // you may not ask this) distinct from "error" (reachable, but it
        // broke), for the same reason tool_calls distinguishes an erroring
        // tool from an empty one. Collapsing both into one boolean here threw
        // that distinction away at the boundary: a caller could see a gap and
        // not tell a permission decision from an outage. Additive fields, so
        // no existing caller changes. Added 2026-08-28 (16.F.23) after a flaky
        // eval could not say which of the two it had hit.
        refusedKeys: result.parts.filter((p) => p.verdict === "refused").map((p) => p.key),
        erroredKeys: result.parts.filter((p) => p.verdict === "error").map((p) => p.key),
        latencyMs,
      },
    };
  }

  // ── 16.A.4 — DELIVERY ─────────────────────────────────────────────────────
  //
  // OPT-IN, AND THE DEFAULT IS EXACTLY WHAT IT WAS. Eleven callers reach this
  // endpoint — the Lark webhook, n8n's workflow 02, the console's suggestion
  // buttons and eight eval suites — and every one of them wants a single JSON
  // document. Grepped before writing this: NOTHING sends `stream` today, so an
  // absent value cannot break a caller, and a present one can only come from a
  // client written after this line existed. That is the same split 15.3.2's
  // `assistantKey` uses, and for the same reason: strict on a present value,
  // defaulting on an absent one.
  //
  // A FIELD RATHER THAN A SECOND ROUTE. A parallel `/api/brain/ask/stream`
  // would need its own copy of the channel resolution, the identity gate, the
  // rate limit, the injection guard and — worst of all — its own
  // `buildSecurityContext` call. That last one is not a maintenance cost, it is
  // a second gateway: 16.F.10 spent a whole wave collapsing four hand-written
  // copies of one rule into one object, and the first thing a new route would
  // do is write a fifth. One door, two ways out of it.
  // 16.F.19 — a span selects the fan-out closure instead, everywhere
  // produceAnswer() would otherwise be called. One ternary, not two copies
  // of the delivery code below — see produceFanoutAnswer's own header for
  // why it was built as a same-shaped sibling specifically so this works.
  const answerFn = agentSpan ? produceFanoutAnswer : produceAnswer;

  if (body.stream !== true) {
    const outcome = await answerFn();
    return outcome.kind === "http"
      ? NextResponse.json(outcome.body, { status: outcome.status })
      : NextResponse.json(outcome.body);
  }

  // ── THE STREAM ────────────────────────────────────────────────────────────
  //
  // Server-sent events, one JSON object per event, `event:` naming the kind so
  // a client can switch on it without inspecting the payload:
  //
  //   status  the lane has been decided, or a tool is running. Cosmetic.
  //   delta   a fragment of the answer, in order.
  //   reset   discard every delta since the last reset (see ReasonerEvent).
  //   final   THE ANSWER, plus everything the JSON response carries. The client
  //           REPLACES its accumulated text with `answer` rather than trusting
  //           what it assembled — so the screen and `ai_conversations.answer`
  //           cannot disagree even if every delta above was wrong.
  //   error   a refusal or failure that arrived after the 200. Terminal.
  //
  // WHY `final` IS AUTHORITATIVE RATHER THAN DECORATIVE. A client that renders
  // the concatenation of deltas is trusting a transport to reconstruct an
  // answer, and the moment that is true, a dropped chunk becomes a silently
  // truncated answer that reads as complete — the same failure the provider
  // adapter refuses to commit when a stream ends with no finish reason. Here
  // the deltas are a preview and the last event is the record.
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const send = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          // The client hung up. The run continues to completion deliberately:
          // it has already spent the model tokens, and abandoning it here would
          // skip the conversation insert — so the turn's cost would never reach
          // the spend cap, which is 15.1.4's failure in a new place.
          closed = true;
        }
      };

      try {
        const outcome = await answerFn((event) => {
          if (event.type === "delta") send("delta", { text: event.text });
          else if (event.type === "reset") send("reset", {});
          else send("status", { phase: "tool", tool: event.name, round: event.round });
        });

        if (outcome.kind === "http") {
          // A refusal that could only be decided once the answering phase had
          // begun — policy, an unconfigured Dify, a reasoner that threw. The
          // status is carried in the payload rather than in the HTTP status
          // line, which was already sent as 200 when the stream opened, and the
          // client shows it exactly where it shows a failed fetch today.
          send("error", { ...outcome.body, status: outcome.status });
        } else {
          send("final", outcome.body);
        }
      } catch (e) {
        // The answering phase is not supposed to throw — its own reasoner catch
        // turns a failure into an `http` outcome. This is the backstop for
        // everything else (a Supabase client that dies, a bug in this file), and
        // its whole job is that the client sees SOMETHING terminal. A stream
        // that simply stops leaves the UI spinning forever, which is the exact
        // shape of the 2026-08-20 Lark incident: not an error, silence.
        console.error("[brain/ask] streamed answer failed outside the answering phase", e);
        send("error", {
          error: `The answer failed while streaming: ${e instanceof Error ? e.message : String(e)}`,
          status: 500,
        });
      } finally {
        if (!closed) controller.close();
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      // `no-transform` is the load-bearing half. A proxy that helpfully
      // compresses or re-chunks the body would buffer it, and a buffered stream
      // is a slow blocking request wearing a stream's content type — which
      // would look exactly like this feature working right up until it was
      // deployed behind something that does that.
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      // nginx and several CDNs read this; harmless everywhere else.
      "X-Accel-Buffering": "no",
    },
  });
}
