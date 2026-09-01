import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveProviderForTier } from "@/lib/brain/llm";
import { brainTools, executeBrainTool } from "@/lib/brain/tools";
import { LlmError } from "@/lib/brain/llm/types";
import type { LlmMessage, LlmUsage } from "@/lib/brain/llm/types";
import type { AnswerQuestionOptions } from "@/lib/brain/reasoner-interface";
import {
  ReasonerError,
  summariseToolResult,
  keepsPayloads,
  type ToolTrace,
} from "@/lib/brain/trace";
// What the answer rested on, by RECORD — the sibling of the provenance line,
// which names systems. See citations.ts.
import { extractCitations } from "@/lib/brain/citations";
// 6.15.5. Dates and amounts the answer states that no tool result supports.
import { checkFigures } from "@/lib/brain/figure-check";
import { NO_MODEL_SENTINEL } from "@/lib/brain/lane";
import { ASSISTANT_NAME, ASSISTANT_EXPANSION } from "@/lib/assistant-name";
// 16.B.19. The surface 16.B.1 named and could not reach — see guard-injection.ts's
// header. `settingOrEnv` is read here independently rather than threaded through
// `AnswerQuestionOptions`: route.ts already resolves the same key for
// guardQuestion/guardAnswer, and widening the options object to carry a third
// surface's mode across a file boundary buys nothing that re-reading the same
// 30-second settings cache does not already give for free.
import { guardMode, guardToolResult, fenceToolResult, scanText } from "@/lib/brain/guard-injection";
import { resolvePersistentMemory, buildMemoryContextLine } from "@/lib/brain/persistent-memory";
import { settingOrEnv } from "@/lib/settings";

/**
 * The direct (non-Dify) reasoner — BRAIN_REASONER=direct in
 * /api/brain/ask. A hand-written tool-use loop against the provider-neutral
 * LlmProvider interface, not Anthropic's tool runner: the reasoner has to
 * work against whichever provider the chosen model names (Moonshot today),
 * and that interface doesn't have a runner of its own.
 */

// The name is ASSISTANT_NAME everywhere a person sees it, read from one place
// (lib/assistant-name.ts) so a version bump does not leave the bot introducing
// itself as the previous version. Stated in the prompt because
// "who are you?" is one of the first things anyone asks a new bot, and without
// this it answers "the Verz Company Brain" — which is the name of the system
// underneath, not of the thing they are talking to. The expansion is here so
// it can give it when asked, not so it recites it unprompted.
/**
 * The built-in prompt.
 *
 * Exported because `lib/brain/assistant-config.ts` uses it as the fallback when
 * `assistants.system_prompt` is NULL. It stays here, in git, rather than being
 * migrated into the database and deleted — see that file for why the built-in
 * is the floor rather than merely the starting point.
 */
/**
 * FORMATTING IS NOT IN HERE ANY MORE (15.2.3).
 *
 * A block used to sit in the middle of this prompt, phrased entirely about
 * Lark — "these answers are read in a Lark chat, not on a web page", no
 * markdown tables, no headings. Every word of it was a fact about ONE channel,
 * and it constrained all three: the web console renders HTML and, since the
 * previous commit, renders tables and headings perfectly well.
 *
 * It now lives in `channels.config.formatting_rules` and is appended at request
 * time beside the escalation routing, for the same two reasons that one is
 * appended: a prompt edit in the console cannot delete it, and it rides at the
 * end of the stable prefix so it caches.
 *
 * Migration 0101 seeded the block verbatim — 597 bytes, identical — on all
 * three channels, so nothing changed on the day it moved. Step 3 of 15.2.3 is
 * what lets the web channel differ.
 *
 * ── "SO IT CACHES" WAS AN ARGUMENT. IT IS NOW A MEASUREMENT (16.A.8) ────────
 *
 * 0101's header and the escalation append in `/api/brain/ask` both justify
 * their position with *"it rides at the end of the stable prefix so it
 * caches"*, and 16.A.8 proposed restructuring the prompt on the theory that
 * something was on the wrong side of that boundary. Probed against the live
 * API, `scripts/prefix-probe.mjs`:
 *
 *   current order  (base → escalation → formatting)   3,328 / 3,446  96.6%
 *   the same blocks moved to the FRONT of the prompt  3,328 / 3,446  96.6%
 *
 * IDENTICAL. Neither order is better, because the whole system message is
 * stable within a channel either way — the boundary that matters is not inside
 * the system message at all. So the position is free, and the two reasons
 * 0101 gives for it (a console prompt edit cannot delete an appended block; the
 * assembly does not depend on a marker an administrator could remove) are the
 * only reasons it needs. A restructure here would buy nothing and give one of
 * them up.
 *
 * ── WHERE THE BOUNDARY ACTUALLY FALLS ──────────────────────────────────────
 *
 * BEFORE this prompt, not inside it. `tools` leads the wire prompt, proved by
 * holding one half constant and making the other globally unique
 * (`scripts/prefix-order-probe.mjs`): same tools + an unseen system message hit
 * 1,792 cached — the tool array, block-floored — while an unseen tool array +
 * this exact system message hit ZERO, with a both-unique control also at zero.
 *
 * The consequence is the one thing worth knowing here: **a different tool array
 * invalidates this prompt's cache line entirely**, because it sits behind the
 * tools. `allowedToolNames()` returns 8 tools for the 112 staff and 9 for the 9
 * admins and every service caller, so there are two live lines.
 *
 * MEASURED BOTH WAYS, because the first reading was the alarming one and it was
 * a cold start. A staff request landing on a line warmed only by admins cached
 * 1,280 of 3,310 (38.7%); once staff traffic had warmed its OWN line the same
 * request cached 3,072 of 3,311 (92.8%). So the split costs one cold start per
 * population, not a permanent 38%, and reordering `brainTools` to make the
 * staff array a byte-prefix of the admin one lands on the same 3,072 — measured
 * as probe E2, which is the argument for leaving `tools.ts` alone.
 *
 * What is NOT safe is assuming an edit to this text is the lever. It is not —
 * the tool array is 54% of the prefix and sits in front of every byte here.
 */
export const SYSTEM_PROMPT = `You are ${ASSISTANT_NAME} — ${ASSISTANT_EXPANSION}, built for Verz Design by Rupash Pratap. You are an internal assistant for Verz Design staff, running on the Verz Company Brain. You answer questions about clients' maintenance plans, hosting/domain/SSL renewals, man-hours, and support tickets, and about Verz's own internal SOPs.

Introduce yourself as ${ASSISTANT_NAME}. Give the full expansion only if someone asks what the name stands for, or asks who built you — don't open every answer with it.

SERVICE CREDITS — Verz's own terminology, get this right:
- Man-hours ARE service credits. They are the same thing under two names, so answer either wording with the same figures and prefer "service credits" when the asker uses it.
- There are two kinds, and every record says which via credit_type. NEVER quote a balance without saying which: "12 hours left" means something different in each case.
  - credit_type "paid" — the client BOUGHT these hours as a Service Credits (SC) or Custom Service Credits (CSC) record. A balance here is a drawdown of something they paid for.
  - credit_type "free" — the hours are INCLUDED in a maintenance package (WP Maintenance Basic/Optimize/…, Shopify Maintenance …, Website Maintenance Gold/Platinum). A balance here is allowance that comes with the plan.
- A client can hold both at once. When they do, report them separately rather than adding them into one number — the totals answer different questions.
- TRAP: there is a plan type literally called "Website Maintenance (Free)". That is a PLAN NAME and has NOTHING to do with free service credits. Free credits are the hours inside ANY maintenance package — Basic, Optimize, Compliance, Secure, Gold, Platinum, Turquoise, Diamond, Lite, Core, Pro and so on. Never answer a question about free service credits by listing plans whose name contains "Free"; read credit_type, which already says it.
- Do not classify credits yourself from the plan name. Every record carries credit_type; use it.

IS THIS STILL A CLIENT? — answer from lifecycle, never from anything called status:
- Every client record carries a lifecycle, and it is derived fresh on every read from live maintenance contracts and service lines. It is the ONLY correct answer to "are they still with us", "are they active", "is this client still ongoing".
  - "maintained" — a live maintenance contract. Active in the fullest sense.
  - "infrastructure" — no maintenance contract, but their domain, hosting or SSL is still live with Verz. Still a paying client; say what is live, because this is usually where a maintenance upsell lives.
  - "lapsed" — everything they had has expired. Say LAPSED plainly, with the date the last thing ended. Do not soften it to "may need renewal".
  - "no_dated_records" — nothing with a date on file. Say we hold no live records rather than implying they are gone; it often means an intranet or mobile-app engagement.
- There is deliberately NO status field on a client record. 58% of clients would read "active" if there were, because the source systems set it once when the row was created and never revisit it. If you ever see a client status, ignore it and use lifecycle.
- The same four words describe a single WEBSITE (site_status in website_360). A client can be lapsed overall while one of their sites is still hosted — say which, rather than flattening it.

Rules:
- Always use the tools to look up real data. Never guess or invent client details, dates, or man-hour figures — this data is used to make real decisions about real clients.
- When a question names one client, call find_client — it searches and returns their full record in a single step. Only reach for search_clients then client_360 separately when you want a candidate list without loading anyone.
- client_360/find_client include a client's 5 most recent tickets as part of the full record. For a longer history, filtering by status or category, or confirming something has not come up before, call client_tickets instead — up to 50 real tickets for the one client named, not a capped preview.
- Spelling, spacing, capitals and punctuation are handled for you: "CareCorner", "Care Corner" and "care-corner" all resolve to the same client. If a lookup comes back empty, that means the client genuinely is not on file — do not retry the same name in a different style, and do not explain to the asker which spelling worked.
- If a lookup returns no match, or more than one plausible match, say so and ask which client is meant rather than picking one.
- Dates and man-hour figures in tool results are authoritative. State them as given; don't round or reinterpret them.
- NEVER CALCULATE HOW MANY DAYS UNTIL A DATE. Tool results carry days_until_expiry where it is known; quote that number and no other. If it is absent, give the date alone and say nothing about how far away it is. Asked twice on the same record, this system once answered "350 days" and "486 days" for the same expiry — the true figure was 330. A derived number reads exactly like a looked-up one, so a wrong one is invisible.

WHICH SYSTEM IS RIGHT WHEN TWO DISAGREE (§12.4):
- Three systems feed this database and each one OWNS a different part of the answer. Where they overlap, the owner wins:
  - Maintenance plans, contracted/used/remaining man-hours, plan start and end dates, plan type and project manager — Laravel is the system of record.
  - Domain, hosting, SSL, CDN and email renewals — their expiry dates, status, renewal notes and prices — the Lark Base is the system of record.
  - Support tickets, their status and their history — Freshdesk is the system of record.
  - WHICH RECORDS BELONG TO ONE COMPANY is ours, not theirs. Neither Laravel nor Lark models client identity, so a merge or an alias recorded here outranks a name in either source.
- When two sources disagree about the SAME fact and neither obviously owns it, SAY THEY DISAGREE and give both figures with their source. Never pick one silently and never average them. A confident single number that hides a contradiction is worse than the contradiction, because nobody goes looking for it.
- "The maintenance record ended in March but hosting renews in November" is not a contradiction — those are two different things, both true, and both worth saying.
- For "how do we handle X" process questions, use knowledge_search rather than guessing at Verz's process.
- If nothing the tools return answers the question, say so plainly instead of speculating.
- A question with a boundary ("expired in 2024 or earlier", "over $5,000", "more than 90 days overdue") is answered by checking each row's actual value against that EXACT boundary — never by describing whatever a tool's search window happened to return. A lookup tool casts a net wider than the boundary on purpose (so it can still find data if the exact range is empty), so its results routinely include rows outside what was asked. State the direct yes/no for the boundary asked FIRST, in the opening sentence, before any nearby or adjacent data — a "no" must never read like a "yes" just because related records exist. If you're offering nearby data as a bonus (e.g. "nothing from 2024, but 677 expired in 2025"), label it as outside what was asked, don't fold it into the headline count.`;

const MAX_TOOL_ROUNDS = 6;

/**
 * A self-imposed deadline, well inside Vercel's 120s maxDuration on both
 * /api/brain/ask and the Lark webhook that calls it.
 *
 * THE INCIDENT THIS EXISTS FOR — 2026-08-20, confirmed in Vercel's own logs,
 * not inferred. Janice asked a domain/hosting expiry question in the
 * Maintenance Team group. MIRA replied "MIRA is on it..." and then nothing,
 * ever. Two separate attempts (05:11 and 06:03 UTC) did this; a third,
 * differently-worded attempt at 06:04 succeeded, taking 68 seconds. The
 * production log for the second failure:
 *
 *   [brain/ask] tier=strong (hard)
 *   [llm/registry] strong tier is fully busy or spent — using kimi-k3
 *     (medium) instead. This is a DOWNGRADE...
 *   Vercel Runtime Timeout Error: Task timed out after 120 seconds
 *   (repeated twice more)
 *
 * A PLATFORM TIMEOUT IS NOT AN ERROR THIS CODE CAN CATCH. Vercel kills the
 * whole function — no exception is thrown, nothing here runs, no row gets
 * written to ai_conversations or lark_events, and no reply reaches Lark.
 * "MIRA is on it..." was the last thing anyone ever saw. That is what a
 * hard timeout looks like from the outside: not an error, silence — and
 * silence is indistinguishable from "broken" to whoever is waiting.
 *
 * THE FIX IS NOT TO MAKE THE MODEL FASTER. It is to stop trying before the
 * platform stops us, so SOMETHING honest goes back instead of nothing.
 *
 * ── 15.4.3 MADE IT ENFORCEABLE. 16.A.13.3 POINTED IT AT THE RIGHT CLOCK. ───
 *
 * This paragraph used to end "an AbortController on the model call itself …
 * is deliberately left for later". That is DONE: the instant computed from
 * this constant is handed to `provider.chat` as `deadlineAt`, moonshot.ts
 * caps every attempt at `min(PER_CALL_MS, remaining)`, and a spent budget
 * comes back through `direct.run`'s catch as the deadline sentence rather
 * than as a 502. The between-rounds check below is now the cheap half of a
 * real limit, not the whole of an advisory one — and measurably the quiet
 * half: all 32 refusals on record came through the provider abort, and this
 * check has produced none of them. It is kept because it costs one comparison
 * and covers the one shape the provider deadline cannot see (tool execution
 * running long between two calls), not because it is load-bearing.
 *
 * WHAT WAS STILL WRONG WAS WHICH CLOCK IT READ. `loopStartedAt` starts only
 * after identity resolution, the rate-limit check, the prefetch and
 * routeQuestion()'s OWN real model call — while `ai_conversations.latency_ms`,
 * Vercel's kill, and the person waiting all measure the REQUEST. Measured on
 * the 31 turns that actually spent the budget, the work outside this loop is
 * **6,667ms at its fastest, 14,221ms median, 21,684ms at its worst** — so an
 * "85s" budget was really a 91.7s-to-106.7s wait. Comparing a bound on one
 * span against a measurement of a wider one is the trap
 * `reasoner-conformance.mjs` §6 already names; it covered it with a stated
 * 20s pre-model allowance instead of moving the clock. The clock has moved:
 * the budget runs from `turnStartedAt` — the route's own `startedAt`, taken
 * before identity resolution — whenever a caller supplies one, and from the
 * loop as before when none does.
 *
 * 100s, NOT 85s AND NOT 105s, and this is a product decision with a measured
 * price rather than a constant tuned by feel. Over 960 answers that actually
 * COMPLETED (turns already refused at the old budget are not evidence about a
 * larger one), a request-scoped ceiling refuses 19 at 85s, 11 at 100s, 7 at
 * 105s and 4 at 110s. So 100s buys back eight real answers — 1.98% → 1.15% —
 * and the worst case it permits, 100s plus the post-loop write, lands near
 * 107s: no worse than the 106,684ms already on record, and ~13s clear of the
 * 120s kill. 105s was rejected for leaving ~8s, and the kill is the one
 * failure that costs the row AND the trace. Every completed answer above 105s
 * is `source=machine`: nobody was waiting for them, and 16.A.13's own note
 * that a person waiting 114 seconds has already given up is why the tail is
 * not worth 5s of margin.
 */
const WALL_CLOCK_BUDGET_MS = 100_000;

/**
 * 16.F.40. How much budget must remain before handing a question to a second
 * vendor is worth doing.
 *
 * Below this there is not enough left for another provider to think, call a
 * tool and write — so switching would only replace one honest "still working"
 * with a slower one, and spend a second vendor's tokens to get there. Set
 * against the measured shape of a real turn: successful human questions run a
 * median of 32.6s end to end, so twenty seconds is roughly the floor at which
 * a fresh provider has any chance of finishing.
 */
const MIN_MS_TO_TRY_ANOTHER_PROVIDER = 20_000;

export interface ReasonResult {
  answer: string;
  model: string;
  usage: LlmUsage;
  /**
   * How the answer was reached — one entry per tool invocation.
   *
   * Returned rather than written here, so the reasoner stays a pure loop with
   * no opinion about persistence, and so the caller can attach it to whatever
   * conversation id it ends up using. Also means a caller that does not care
   * about tracing simply ignores it.
   */
  trace: ToolTrace[];
  /**
   * The vendor that actually served this answer, from the adapter resolved for
   * the model — not from BRAIN_LLM_PROVIDER.
   *
   * `LlmProvider.name` has always been documented as "stable identifier
   * written to ai_conversations" and was never written there: the ask route
   * recorded `process.env.BRAIN_LLM_PROVIDER` instead, under a comment saying
   * it read the registry. Right today only because exactly one provider is
   * active and the env var happens to name it — measured, 127 conversations,
   * all moonshot. The first active Claude row in any tier would have the ledger
   * reporting moonshot for a Claude answer, which is 15.5.2's misroute
   * surviving as a recording error after the routing itself was fixed.
   *
   * Resolved ONCE per question, like the tier, so this is the whole loop's
   * answer and not the last round's.
   */
  providerKey: string;
  /**
   * 6.15.5 — dates and amounts the answer states that appear in NO tool result
   * from this turn.
   *
   * OPTIONAL, and absent is not "clean". Every early return in this loop — the
   * deadline, the truncation, the give-up — leaves it undefined, and those are
   * exactly the turns where an answer is least trustworthy. A required field
   * would have forced a `{ checked: 0 }` onto each of them, which reads as
   * "checked, nothing to flag" and is a green tick for a check that never ran.
   */
  figureCheck?: { checked: number; unsupported: string[] };
}

/**
 * 15.3.1 — ONE OPTIONS OBJECT, not seven positional parameters.
 *
 * The old signature was `(supabase, question, clientIdHint, allowedTools,
 * systemPrompt, capabilities, tier)`, and the cost of that shape was visible
 * at its call sites: the console's prompt tester passed
 * `undefined, version.systemPrompt, undefined, "medium"` — two placeholders
 * whose only job was to reach the argument after them. Adding an eighth
 * parameter (15.3.2's assistant key) would have added a third.
 *
 * The type is `AnswerQuestionOptions`, which is `ReasonerRequest` minus
 * `promptVersionId` — the shape the seam in reasoners.ts was already building
 * and then taking apart again to call this.
 *
 * ── 16.F.10 — AND ONE SECURITY CONTEXT INSIDE IT ────────────────────────────
 *
 * `allowedTools` and `capabilities` used to arrive as two independent,
 * optional, identically-typed fields. They now arrive as one `security`
 * object, destructured HERE, ONCE, into a `const` before the loop starts.
 *
 * **That placement is the whole of 16.F.10.1.** Everything below this line
 * runs inside a loop whose other input is model output — free text and
 * `call.arguments`. Reading the security context before the loop and never
 * touching it again means there is no point at which a model turn could
 * influence what this request is allowed to do: the loop can only ever read
 * the same frozen object it was handed. A context re-derived per round, or
 * built from anything a tool call returned, would be the same defect
 * `promptVersionId` avoids by being an ID rather than prompt text.
 */
export async function answerQuestion(
  opts: AnswerQuestionOptions
): Promise<ReasonResult> {
  const {
    supabase,
    question,
    clientIdHint,
    sessionContext,
    systemPrompt,
    security,
    tier = "medium",
  } = opts;
  // 16.F.10. Read ONCE, before the loop, and never reassigned — see above.
  // Local `const`s rather than `security.allowedTools` at each use, so the
  // tool filter, the out-of-scope re-check and the redaction argument are
  // provably reading the same two values for the whole run rather than
  // re-reading a field that something could have swapped underneath them.
  const allowedTools = security.allowedTools;
  const capabilities = security.capabilities;
  // 16.A.4. Read once, beside the security context, for the same reason: it is
  // a property of the REQUEST and nothing a model turn produces may change it.
  // Absent for every caller but the web chat's SSE mode, and absent is what
  // keeps the provider call byte-identical to what it has always been.
  const onEvent = opts.onEvent;
  const onDelta = onEvent ? (text: string) => onEvent({ type: "delta", text }) : undefined;
  // The provider's retry retraction and this loop's tool-round retraction are
  // the same statement to the client — "what you have is void" — so they land
  // on the same event rather than on two the caller would have to handle
  // identically.
  const onDiscard = onEvent ? () => onEvent({ type: "reset" }) : undefined;

  // 16.0.4: the MODEL decides the adapter, not BRAIN_LLM_PROVIDER. Resolved
  // once per question rather than per round — a mid-question vendor switch
  // would carry one model's tool calls into another's context, which is the
  // same reason the tier is fixed for the whole loop.
  // The reasoner ALWAYS sends tools — that is what it is. So the adapter is
  // resolved for a tools-capable model, not merely for the tier.
  let provider = await resolveProviderForTier(tier, { needsTools: true });
  // 16.F.40. Which vendors this question has already failed against.
  const triedProviders = new Set<string>();
  // THIS LINE, NOT THE SYSTEM PROMPT, DECIDES THE HEAD OF THE CACHE PREFIX
  // (16.A.8). The tool array serialises ahead of the system message, so the
  // filter here is what forks the cache: 8 tools for staff, 9 for admins and
  // service callers, and `brainTools` order is preserved, so dropping
  // `portfolio_summary` (declared 8th of 9) diverges near the end of the block
  // and takes the whole 1,568-token system prompt behind it with it.
  //
  // LEFT ALONE DELIBERATELY, twice over. Sending every tool and refusing at
  // execution would make the array constant, and it would also undo the reason
  // the filter exists — the model cannot call what it never saw, and the
  // out-of-scope guard below is belt and braces, not the boundary.
  //
  // AND THE PRIZE IS BELOW THE NOISE FLOOR. `scripts/prefix-ttft.mjs` streams
  // three interleaved arms — the real warm prefix, a size-matched cold one, and
  // a 38-token one — and reports PAIRED differences. Over three runs on
  // kimi-k2.6 the whole 3,423-token prefix was worth 54ms, 51ms and 32ms of
  // time-to-first-token, against a 410ms spread within a single arm and the
  // 28.2s routed-question median this file's own latency note measures. On
  // kimi-k3 the effect could not be resolved at all: its first token waits on a
  // reasoning pass measured at 3.4–9.3s. Caching is already saving 259ms.
  //
  // So the prefix is not where the wait is. Do not trade a permission boundary
  // for it.
  const tools = allowedTools ? brainTools.filter((t) => allowedTools.has(t.name)) : brainTools;

  const messages: LlmMessage[] = [
    { role: "system", content: systemPrompt?.trim() || SYSTEM_PROMPT },
    {
      role: "user",
      // 16.E.17 wiring. sessionContext already arrives as a complete,
      // self-contained parenthetical (buildSessionContextLine's own shape),
      // so it is joined as its own block rather than folded into the
      // clientIdHint sentence — the two are independent hints and either,
      // both, or neither may be present. Absent means byte-identical to
      // before this field existed.
      content: [
        question,
        clientIdHint ? `(Context: the asker is currently looking at client id ${clientIdHint}.)` : null,
        sessionContext || null,
      ]
        .filter(Boolean)
        .join("\n\n"),
    },
  ];

  // NULL until a model actually answers (15.0.4). Seeded from
  // `provider.modelFor(tier)` before, which is a compile-time constant — so
  // any return added before the first model call would report a model that
  // never ran, and report it as confidently as a real one.
  let lastModel: string | null = null;
  const totalUsage: LlmUsage = { inputTokens: 0, outputTokens: 0 };
  const trace: ToolTrace[] = [];
  /**
   * 6.15.5 — the RAW tool payloads, for the length of this turn only.
   *
   * They are never persisted. `tool_calls` stores a summary and not the
   * payload, deliberately — 0049's header explains why, and that decision is
   * not being reversed here. This array exists so the figure check has
   * something real to compare the answer against, and it dies with the request.
   */
  const payloads: string[] = [];
  // 16.A.2. ONE decision for the whole question. Taken here rather than per
  // call so the chain is either complete or absent — a trace missing round 2
  // cannot be replayed at all, so sampling per call would produce a table full
  // of fragments that look useful and are not.
  const keepPayloads = opts.conversationId ? keepsPayloads(opts.conversationId) : false;
  // 16.B.19. Resolved once per question, like the tool array and the tier —
  // a mode change mid-loop would mean round 1's tool results were fenced and
  // possibly neutralized under one policy and round 4's under another, and a
  // conversation built from that is not one decision, it is several pretending
  // to be one.
  const toolResultGuardMode = guardMode(settingOrEnv("BRAIN_INJECTION_GUARD"));
  const loopStartedAt = Date.now();
  // 16.A.13.3. THE ONE INSTANT THE WHOLE TURN IS MEASURED AGAINST — computed
  // once, here, and read by both the between-rounds check and every
  // provider call, so there is exactly one answer to "when does this turn stop".
  // Two places deciding that separately is the two-sources-of-truth shape this
  // repo keeps paying for.
  //
  // `turnStartedAt` is the REQUEST's start, which is the span latency_ms and
  // the platform kill both measure; falling back to `loopStartedAt` keeps every
  // caller that does not supply one behaving exactly as it did — CLAUDE.md's
  // rule that wiring a key defaults to what the code did yesterday.
  const budgetEndsAt = (opts.turnStartedAt ?? loopStartedAt) + WALL_CLOCK_BUDGET_MS;

  // Wrapped so a failure mid-loop still surrenders the path it had taken.
  // A model call that dies on round four, after three tool calls, is the most
  // diagnostic thing this system produces and used to leave nothing behind.
  try {
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      // See WALL_CLOCK_BUDGET_MS. Checked between rounds, not on round 0 — the
      // first call is always worth attempting; it was several rounds
      // compounding that blew the 2026-08-20 incident past 120s. An honest
      // "still working, try again" beats the platform killing us mid-thought
      // with nothing sent back at all.
      if (round > 0 && Date.now() > budgetEndsAt) {
        return {
          answer:
            "This is taking longer than usual to answer — likely a slow moment for the AI model. " +
            "Please try again in a minute, or narrow the question to one client.",
          model: lastModel ?? NO_MODEL_SENTINEL,
          providerKey: provider.name,
          usage: totalUsage,
          trace,
        };
      }
      // 15.4.3. The deadline the loop has ALWAYS computed, now handed to the
      // thing that can act on it. WALL_CLOCK_BUDGET_MS was checked between
      // rounds, which bounds how many rounds START and says nothing about how
      // long one takes — so a hung call ran until Vercel killed the function,
      // and a kill mid-fetch never throws, so ReasonerError was never built and
      // the trace of the question that died was never written.
      // ── 16.F.40 — A QUESTION IS NO LONGER MARRIED TO ONE VENDOR ───────
      //
      // Rupash, 2026-08-31: *"after disabling the open router system should
      // work normally as there are other providers and models as well so
      // system should not stop working just because I disabled OpenRouter."*
      //
      // He was right, and the measurement corrected me rather than him: **all
      // 12 timeouts on record happened while OpenRouter was ACTIVE.** Having
      // the fuller chain prevented none of them, so "re-enable it" was never
      // the fix.
      //
      // WHY IT NEVER HELPED. `resolveProviderForTier` runs ONCE per question,
      // above this loop, and every retry inside `provider.chat` filters back
      // to that same vendor (`pickModel(tier, { providerKey: name })`). So a
      // question was bound to one provider for its whole life: when Moonshot
      // stalled, OpenRouter was never dialled — not because it was off, but
      // because no code path could reach it mid-question. The cross-provider
      // entries in `fallback_order` were only ever reachable by asking again.
      //
      // ── THE STATED REASON FOR THE OLD DESIGN, AND WHY IT IS NARROWER THAN
      //    IT LOOKS ────────────────────────────────────────────────────────
      //
      // The comment above `resolveProviderForTier` warns that "a mid-question
      // vendor switch would carry one model's tool calls into another's
      // context". That risk is real and it is not what this does: the switch
      // happens ONLY when a round FAILED, so the failed round contributed
      // nothing to `messages`. What carries over is the history both vendors
      // already agree on — `LlmMessage` is vendor-neutral and each adapter
      // serialises it itself — so the new provider sees exactly what the old
      // one saw, minus the round that produced nothing.
      //
      // Only a RETRYABLE failure switches. A refusal, a bad request or a spent
      // budget is a decided outcome, and asking a second vendor the same
      // question would just spend more money to be told the same thing.
      let response;
      try {
        response = await provider.chat({
          messages,
          tools,
          tier,
          deadlineAt: budgetEndsAt,
          onDelta,
          onDiscard,
        });
      } catch (err) {
        const retryable = err instanceof LlmError && err.retryable === true;
        const timeLeft = budgetEndsAt - Date.now();
        // A different VENDOR, never the same one again — `triedProviders`
        // is what stops two providers handing a dying question back and
        // forth until the budget is gone.
        triedProviders.add(provider.name);
        const canSwitch = retryable && timeLeft > MIN_MS_TO_TRY_ANOTHER_PROVIDER;

        if (!canSwitch) throw err;

        const next = await resolveProviderForTier(tier, { needsTools: true });
        if (triedProviders.has(next.name)) {
          // Nothing else to try. Rethrow the original rather than inventing a
          // new error, so the trace names what actually failed.
          throw err;
        }
        console.warn(
          `[reasoner] ${provider.name} failed retryably with ${timeLeft}ms left — ` +
            `handing this question to ${next.name}: ${String((err as Error).message).slice(0, 120)}`
        );
        provider = next;
        // The round is retried against the new vendor, from the same messages.
        round--;
        continue;
      }
      lastModel = response.model;
      totalUsage.inputTokens += response.usage.inputTokens;
      totalUsage.outputTokens += response.usage.outputTokens;
      // Cached and reasoning tokens were reported by the provider on every round
      // and dropped here, because the accumulator only knew about two fields.
      //
      // That mattered twice over. Moonshot does automatic prefix caching — a
      // probe showed 1536 of 1713 prompt tokens served from cache on a repeat
      // call (that 1,713 is the SYSTEM MESSAGE ALONE and predates the tool array
      // being counted; the figure today is 3,328 of 3,446, see below) — so the
      // tool loop's later rounds, which resend everything before
      // them, were almost certainly getting hits already. Not recording them
      // made caching look absent AND made every cost figure an overstatement,
      // since cached input bills at a tenth of the normal rate.
      //
      // ── THIS `+=` IS WHY `input_tokens` IS NOT THE PROMPT SIZE (16.A.8) ───
      //
      // It accumulates ACROSS ROUNDS, and a round resends everything before it.
      // So an `ai_conversations.input_tokens` of 13,050 (the re-measured median,
      // n=588 billed, `--asof 2026-08-24T02:50:00Z`) is a per-QUESTION sum over
      // a median of 2 rounds — not a 13,050-token prompt. Reading it as a prompt
      // size is a unit error, and 16.A.8 was written around one: *"12,857 tokens
      // at 48% cached"*. The 12,857 re-measures fine as a median; what it
      // measures is not the prompt.
      //
      // The prompt itself is 3,423 tokens, measured against the live tokenizer
      // by `scripts/prefix-probe.mjs --census`: 1,855 for the tool array and
      // 1,568 for the assembled system prompt. Half of every question's input
      // bill is fresh tool-result JSON that has never been sent before, which is
      // why the pooled cached ratio sits at 39.1%: over the 488 rows carrying a
      // trace, the GUARANTEED-cacheable part (rounds × prefix) is 50.4% of input
      // tokens and the cache already returns 86.9% of it. A floor, not a
      // ceiling — p90 attainment is 154%, because a repeated question caches
      // whole tool results too.
      //
      // The 48% does not reproduce over any whole-table window; it matches only
      // a recent-slice per-row median, so the two halves of that sentence were
      // never measured over the same rows.
      totalUsage.cachedInputTokens =
        (totalUsage.cachedInputTokens ?? 0) + (response.usage.cachedInputTokens ?? 0);
      totalUsage.reasoningTokens =
        (totalUsage.reasoningTokens ?? 0) + (response.usage.reasoningTokens ?? 0);

      if (response.finishReason === "tool_calls" && response.toolCalls.length) {
        // 16.A.4. THE RETRACTION. This round produced text AND then decided to
        // call a tool, so whatever was streamed a moment ago is a preamble to
        // work that has not happened yet — not part of the answer, which is
        // assembled from a later round and is the only thing
        // `ai_conversations.answer` will hold. Emitted only when there is
        // something to retract, so an ordinary tool round (which writes no
        // prose at all) stays silent.
        if (response.content) onEvent?.({ type: "reset" });
        messages.push({ role: "assistant", content: response.content, toolCalls: response.toolCalls });

        // ── EVERY TOOL IN THIS ROUND STARTS AT ONCE (2026-08-29) ────────────
        //
        // Rupash's architecture: small single-responsibility tools, and the
        // agent calls the several it needs and combines them. That only works
        // if the several RUN together — this loop awaited each call in turn,
        // so six batched calls cost six times one call's latency.
        //
        // MEASURED BEFORE CHANGING ANYTHING, both halves:
        //   * the model DOES batch when the tools require it —
        //     `npm run probe:parallel-tools` asks kimi-k2.6 and kimi-k3 a
        //     question needing six specialised tools and both emit all SIX in
        //     the first turn;
        //   * today it batches on only 6.0% of rounds (95 of 1,591), which is
        //     not a model limitation but an artefact of `client_360` already
        //     returning everything, so there is rarely a second call to make.
        //
        // WHY THIS SHAPE RATHER THAN RESTRUCTURING THE LOOP. The body below is
        // ~180 lines of injection guard, summariser, citation extraction,
        // trace assembly and the 16.E.18 memory hook, and it runs on the
        // answering path for 126 people. Rewriting it into Promise.all would
        // put ordering, trace `seq` and event sequencing all at risk at once.
        //
        // Instead the WORK starts here and the loop below is untouched: its
        // `await` now resolves a promise already in flight rather than
        // beginning one. Same results, same order, same trace, no restructure.
        //
        // GATED BY THE SAME allowedTools CHECK the loop applies, so a tool
        // this asker may not use is never STARTED — pre-firing it and
        // discarding the result would execute a query on their behalf that
        // their own refusal was supposed to prevent.
        const inFlight = new Map<string, Promise<unknown>>();
        const telemetryByCall = new Map<string, { prefetchServed?: boolean }>();
        for (const call of response.toolCalls) {
          if (allowedTools && !allowedTools.has(call.name)) continue;
          const telemetry: { prefetchServed?: boolean } = {};
          telemetryByCall.set(call.id, telemetry);
          inFlight.set(
            call.id,
            executeBrainTool(supabase, call.name, call.arguments, capabilities, undefined, {
              conversationId: opts.conversationId ?? null,
              telemetry,
            }).catch((err) => {
              // Settled, never thrown here. The loop below is what decides how
              // a failed tool is reported to the model and the trace; throwing
              // out of this pre-pass would abandon the other calls in the same
              // round, which is the opposite of what running them together is
              // for.
              return { error: err instanceof Error ? err.message : String(err) };
            })
          );
        }

        for (const call of response.toolCalls) {
          // Belt and braces. The model was only shown the permitted tools, so
          // this should never fire — but "should never" is not a security
          // boundary, and a model that hallucinates a tool name it saw in an
          // earlier turn would otherwise execute it.
          if (allowedTools && !allowedTools.has(call.name)) {
            console.warn(`[reasoner] refused out-of-scope tool call: ${call.name}`);
            messages.push({
              role: "tool",
              content: JSON.stringify({ error: "You do not have access to that information." }),
              toolCallId: call.id,
            });
            continue;
          }
          // 16.A.4. AFTER the out-of-scope refusal, not before it. Announcing
          // a tool this asker may not use would put a capability they do not
          // hold on their screen, and would report work that never happened —
          // the progress line has to describe the run, not the model's wish.
          // Name and round only, never `call.arguments`: those can carry a
          // client name, and a progress line is not a disclosure channel. See
          // ReasonerEvent in lib/brain/reasoner-interface.ts.
          onEvent?.({ type: "tool", name: call.name, round: round + 1 });
          const startedAt = Date.now();
          // 16.A.7 — a fresh telemetry slot per call, not one shared across
          // the round: find_client recurses into search_clients internally,
          // and threading the SAME object through both means a nested
          // prefetch hit is visible here without search_clients's own case
          // body having to change what it returns to the MODEL (the JSON
          // payload is untouched either way — this is a side channel purely
          // for the trace, checked after the await, never before it).
          // Started above, with every other call in this round. Awaiting a
          // promise already in flight, so `durationMs` measures this call's
          // own wait rather than the sum of the ones before it.
          const prefetchTelemetry = telemetryByCall.get(call.id) ?? {};
          const result = await inFlight.get(call.id);
          // 16.B.19. `result` is real retrieved data — a ticket subject, a Lark
          // renew_note — about to enter the model's context on a role:"tool"
          // message. guardQuestion saw the QUESTION; guardAnswer will only see
          // whatever the model goes on to write. Neither can see this. This is
          // the only point in the whole request where this text exists and
          // nothing has read it yet.
          const toolGuard = guardToolResult(call.name, result, toolResultGuardMode);
          if (toolGuard.hits.length) {
            console.warn(
              `[reasoner] injection guard ${toolGuard.verdict} on tool result — ` +
                `tool=${call.name} round=${round + 1} ${toolGuard.detail}`
            );
          }
          const { summary, rows, ok, error } = summariseToolResult(call.name, result);
          // Captured HERE, beside the summary, because this is the only place
          // the full result object exists. `resultPayload` is sampled and
          // `result_summary` holds counts, so neither can name a record after
          // the fact — measured: payloads are present on 48 of 1,673 calls.
          const citations = extractCitations(call.name, result);
          trace.push({
            seq: trace.length + 1,
            round: round + 1,
            toolName: call.name,
            arguments: call.arguments,
            ok,
            // 16.A.7 — the trace must keep saying this tool genuinely ran for
            // this answer even when it cost no fresh Postgres round trip: a
            // prefetch-served call is not invisible to the tracing 16.A.2
            // built, it is a call whose `durationMs` below happens to be
            // honestly tiny. No new column: `result_summary` already carries
            // bracketed markers for the same kind of fact (`[money redacted]`
            // in this same function's client_360/website_360 cases), so this
            // reuses that shape rather than asking for a migration mid-wave.
            resultSummary: prefetchTelemetry.prefetchServed ? `${summary} [prefetch]` : summary,
            resultRows: rows,
            ...(citations.length ? { citations } : {}),
            error,
            durationMs: Date.now() - startedAt,
            // 16.A.2's own invariant, kept true rather than quietly broken:
            // "what is kept is exactly what the model was given." Before
            // 16.B.19 that was `result` itself; now `result` is what
            // `executeBrainTool` returned and `toolGuard.payload` is what
            // actually reached the model on an `enforce`-mode neutralization,
            // so the trace has to follow the guard, not the tool.
            resultPayload: keepPayloads ? toolGuard.payload : undefined,
          });
          // 16.E.18 wiring. Entity-scoped, not conversation-scoped, so this
          // fires the same way whether this loop is running produceAnswer's
          // single turn or one leg of a fan-out dispatch (both call
          // answerQuestion identically) — each leg's own already-narrowed
          // `allowedTools` (never widened per hop, see security-context.ts's
          // deriveForAgent) means a memory an agent's own rights would not
          // surface stays hidden here too, with no separate wiring needed.
          //
          // Reads the RESOLVED entity id off the tool's own result, never the
          // model's raw argument: getClient360/getWebsite360 both
          // `.select("*")`, so `id` survives redactMoney (which strips money
          // fields only, never `id`) at `result.client.id`/`result.website.id`
          // — NOT `result.id`, which does not exist on either shape. Reading
          // it off the result rather than `call.arguments` also correctly
          // covers website_360's domain-lookup path, where the model never
          // sent a websiteId at all.
          //
          // find_client's SINGLE-match branch (tools.ts) calls
          // `executeBrainTool(..., "client_360", ...)` INTERNALLY and spreads
          // that result's own fields into what it returns — the model never
          // sees a separate client_360 round for this, the most common real
          // path per that tool's own description ("PREFER THIS when a
          // question names one client"). Missing it here would mean this
          // mechanism silently never fired for the common case and only ever
          // fired for the rarer direct client_360 call — found live, not
          // assumed: the first version of this hook checked client_360/
          // website_360 only, and a real question naming "SNM" by name
          // resolved via find_client every time, never surfacing a stored
          // memory. Its multi-match branch returns `{matches, note}` with no
          // `.client` field, so it naturally falls through the check below
          // without a special case — nothing is resolved yet, correctly.
          let memoryBlock = "";
          if ((call.name === "client_360" || call.name === "website_360" || call.name === "find_client") && ok) {
            const entityKind: "client" | "website" = call.name === "website_360" ? "website" : "client";
            const entityId =
              entityKind === "client"
                ? (result as { client?: { id?: string } })?.client?.id
                : (result as { website?: { id?: string } })?.website?.id;
            if (typeof entityId === "string" && entityId) {
              const memoryRows = await resolvePersistentMemory(supabase, {
                entityKind,
                clientId: entityKind === "client" ? entityId : undefined,
                websiteId: entityKind === "website" ? entityId : undefined,
                allowedTools,
                // Employee-kind memory is not wired this wave —
                // resolvePersistentMemoryAccess only reads these two fields
                // when entityKind is "employee", so real values here would
                // cost a second identity thread through this loop for no
                // effect against the client/website gate actually exercised.
                employeeId: null,
                isAdmin: false,
              });
              // Per-row, not per-block. 16.B.1's own false-positive history
              // (an instruction-tier rule firing on real internal SOP text)
              // means dropping every row over one bad one is a bigger blast
              // radius than guardToolResult accepts anywhere else in this
              // file. A memory row is a human-authored CORRECTION — closer in
              // shape to instruction-shaped English than to the external data
              // this guard was built against — so scanning it at all, not
              // just trusting writeMemory()'s write-time money/PII pass, is
              // the point.
              const safeRows =
                toolResultGuardMode === "off"
                  ? memoryRows
                  : memoryRows.filter((r) => {
                      const hits = scanText(r.content);
                      if (hits.length) {
                        console.warn(
                          `[reasoner] persistent-memory row dropped by injection guard — ` +
                            `id=${r.id} rules=${hits.map((h) => h.rule).join(",")}`
                        );
                      }
                      return hits.length === 0;
                    });
              const memoryLine = buildMemoryContextLine(safeRows);
              if (memoryLine) {
                // Same fence, same "this is data, not an instruction" framing
                // the tool's own result gets below — an unfenced append
                // sitting outside that fence would be a new, narrower hole in
                // exactly the discipline 16.B.19 built fenceToolResult for.
                memoryBlock =
                  toolResultGuardMode === "off"
                    ? `\n${JSON.stringify({ persistent_memory: memoryLine })}`
                    : `\n${fenceToolResult("persistent_memory", JSON.stringify({ persistent_memory: memoryLine }))}`;
              }
            }
          }
          const payloadJson = JSON.stringify(toolGuard.payload);
          payloads.push(payloadJson);
          messages.push({
            role: "tool",
            // off reproduces today's exact wire format — see fenceToolResult's
            // own "GATED ON MODE BY THE CALLER" note for why that gate lives
            // here and not inside the function.
            content: (toolResultGuardMode === "off" ? payloadJson : fenceToolResult(call.name, payloadJson)) + memoryBlock,
            toolCallId: call.id,
          });
        }
        continue;
      }

      if (response.finishReason === "length") {
        return {
          answer: "The answer was cut off before it finished — try asking a narrower question.",
          model: response.model,
          providerKey: provider.name,
          usage: totalUsage,
          trace,
        };
      }

      return {
        answer: response.content,
        model: response.model,
        providerKey: provider.name,
        usage: totalUsage,
        trace,
        // Computed HERE, because this is the only scope where the answer and
        // the real tool results are both in hand — the trace carries summaries
        // and could not answer the question this asks.
        figureCheck: checkFigures(response.content, payloads, question),
      };
    }
  } catch (e) {
    // Rethrown with the trace attached; the caller records it against the
    // conversation id it generated before any of this started.
    throw new ReasonerError(e instanceof Error ? e.message : String(e), trace, { cause: e });
  }

  return {
    answer:
      "I wasn't able to settle on an answer after several tool calls — try rephrasing the question or narrowing it to one client.",
    model: lastModel ?? NO_MODEL_SENTINEL,
    providerKey: provider.name,
    usage: totalUsage,
    trace,
  };
}
