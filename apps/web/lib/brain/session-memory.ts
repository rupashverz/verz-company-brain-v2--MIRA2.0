import type { SupabaseClient } from "@supabase/supabase-js";
// 16.F.14. Type-only, same as the `SupabaseClient` import above — erased by
// Node's type-stripping, so this adds no runtime dependency on access.ts (and
// therefore none on settings.ts/supabase.ts, which access.ts imports as
// values). See access.ts's header for what CapabilitySet/ToolNameSet are.
import type { ToolNameSet } from "./access.ts";

/**
 * §16.E.17 — SESSION memory: resolving "what about the hosting?" against the
 * previous turn, safely.
 *
 * §16.E designs LEARNING memory (what the system knows across everyone) and
 * `ai_conversations` records what was asked. Neither resolves a follow-up
 * against the turn just before it — every question is answered cold. This
 * file is the RESOLUTION half of that gap: given a candidate prior turn and
 * the CURRENT asker's CURRENT identity, decide what — if anything — is safe
 * to carry forward into the new question's context.
 *
 * ── 16.E.17.1 — IT IS OURS, NOT THE MODEL'S ─────────────────────────────────
 *
 * Nothing here touches a provider's own conversation/thread feature. The
 * "session" is built entirely from rows this codebase already owns —
 * `ai_conversations` (the question, who asked it, when) and `tool_calls`
 * (which tool ran, with which ARGUMENTS — never the result). Swapping the
 * model vendor (16.A.1's whole reason for existing) cannot silently change
 * what a follow-up resolves against, because the model is never asked to
 * remember anything; it is TOLD, on every turn, by code that reads our own
 * tables.
 *
 * ── 16.E.17.2 — SCOPED BY THE SAME PERMISSIONS AS EVERYTHING ELSE ──────────
 *
 * "A follow-up must not resolve against a previous turn the asker would not
 * be allowed to ask today." Two gates, both re-evaluated against the CURRENT
 * request, never trusted from when the candidate turn was written:
 *
 *   1. IDENTITY. `resolveSessionReference` refuses outright unless the
 *      candidate conversation's `requested_by_employee_id` equals the
 *      CURRENT resolved employee's id. A different person's prior turn is
 *      refused regardless of the current asker's own capabilities — even a
 *      super admin does not inherit a colleague's session. This also covers
 *      "roles change": the check is on WHO asked, and identity does not
 *      drift the way a capability set can, so this gate alone already stops
 *      the coarsest form of leakage (see 16.E.17.3 in this file's own eval,
 *      `evals/session-memory.mjs`, for the constructed and the LIVE proof).
 *
 *   2. CAPABILITY. Even for the SAME person, a role can be downgraded between
 *      the candidate turn and now. `resolveSessionReference` only extracts a
 *      reference from a tool call whose tool name is STILL in the CURRENT
 *      asker's `allowedTools` — the exact same `ToolNameSet` (16.F.14)
 *      `lib/brain/access.ts`'s `allowedToolNames()` already computed to
 *      decide what the model may call THIS turn. Nothing here recomputes
 *      "does this capability cover this tool" — it reuses the one place that
 *      decision is already made, so a drift there is a drift here too, by
 *      construction rather than by a second copy of the rule.
 *
 *   THE FIELD-LEVEL CASE, AND WHY IT NEVER ARISES. `client.money` gates
 *   FIELDS inside a tool result (`redactMoney`/`stripDeep`, `lib/brain/
 *   redact.ts`), not whole tools — so capability re-checking a TOOL NAME
 *   cannot, on its own, stop a money figure crossing the session boundary.
 *   The reason it still cannot happen here: this module never reads
 *   `tool_calls.result_summary` or `.result_payload` at all — only
 *   `.arguments`, which is the SEARCH TERM the model itself chose to send
 *   (a client id, a query string, a domain), never a result. A `CoveredTotal`
 *   aggregate CAN embed a real dollar figure inside `result_summary`'s
 *   `[cov: …]` suffix when the ORIGINAL asker held `client.money`
 *   (`trace.ts`'s `coverageSuffix`) — so a design that reused that text
 *   verbatim would need its own redaction pass, and would be one more place
 *   for the `hosting`-leak shape (CLAUDE.md, "MONEY IS A REAL CAPABILITY") to
 *   recur. Reading only `.arguments` sidesteps the whole question: what
 *   crosses the boundary is a pointer ("look this client up again"), never a
 *   figure, and the actual re-lookup runs through the SAME tool-execution
 *   path — `executeBrainTool` → `redactMoney` — that already gates every
 *   live call for the CURRENT asker's CURRENT capabilities. `evals/
 *   session-memory.mjs` proves this with a fixture whose `result_summary`
 *   DOES carry a live dollar figure, and asserts the built context line
 *   contains it nowhere.
 *
 * ── 16.E.17.3 — WHERE THIS SITS ON BOTH MAPS ────────────────────────────────
 *
 * The 2026-08-23 review names three layers by LIFETIME (session / persistent
 * / learning, ROADMAP.md's own table under this item). This file is the
 * session layer, full stop — it dies with the conversation, by construction:
 * `SESSION_WINDOW_MINUTES` bounds how far back a candidate can be, and
 * nothing here writes a row that outlives the two conversations it reads.
 *
 * §16.E.4 names five stores by KIND (fact / belief / policy / experience /
 * memory). This file is not a sixth kind and does not belong on that table at
 * all — it stores NOTHING new. It is pure resolution: given that an earlier
 * turn already recorded a fact (a client id it looked up), decide whether
 * POINTING the current turn at that same fact is safe. The kind of thing
 * being pointed at is whatever the underlying tool call already was — a
 * `client_360` lookup is still a FACT lookup once resolved a second time via
 * this hint, because the hint only ever causes a fresh, fully-gated re-fetch
 * (see `buildSessionContextLine`). Nothing here reads as though it were
 * itself authoritative. 16.E.18 (persistent memory, the BELIEF store — "this
 * client may be unhappy", "Rupash prefers short answers") is the item that
 * would actually add a sixth kind of content; this one adds none.
 *
 * ── TURN-LINKING: THE FINDING, NOT AN ASSUMPTION ────────────────────────────
 *
 * Checked live (2026-08-25) before designing anything: `ai_conversations` has
 * no column of any kind for referencing another row as a continuation — no
 * `parent_conversation_id`, no `thread_id`, no `session_id`. `POST /api/brain
 * /ask`'s `AskRequestBody` has no such field either. `conversationId` is
 * `crypto.randomUUID()`, minted fresh in `route.ts` on EVERY request — 16.A.7
 * already established this is unlinked; this item re-confirms it and adds
 * the DB-schema half. So "session" as a caller could name it today does not
 * exist — every question is not just "answered cold", there is genuinely
 * nothing to key a warm answer off yet.
 *
 * ONE CONCRETE, ALREADY-HALF-BUILT EXCEPTION, found while checking: the web
 * chat UI (`apps/web/app/chat.tsx`) already keeps a `Turn[]` array in React
 * state with each turn's own `conversationId` (used today only to attach a
 * 👍/👎 rating) — so the ONE caller that already renders a continuous,
 * multi-turn thread on screen already holds the exact value an explicit link
 * would need, and never sends it. `findCandidateSessionTurn` below accepts an
 * optional `explicitPreviousConversationId` for exactly this reason: the day
 * a caller is wired to send it, this file needs no change to use it — only
 * the IMPLICIT fallback path (recency + identity, below) is needed for a
 * caller with no client-side session state, which describes Lark today.
 *
 * ── NOT WIRED INTO `/api/brain/ask` OR `reasoner.ts`, DELIBERATELY ─────────
 *
 * Same restraint `lib/brain/fanout.ts` (16.F.8) and `lib/brain/
 * department-grants.ts` (16.F.7) both used the immediately preceding waves,
 * for a sharper reason than "nothing to wire to yet": this wave's own brief
 * names a SPECIFIC, live collision risk — another lane (16.A.6, the
 * fast-path router) is concurrently editing `app/api/brain/ask/route.ts` in
 * this SAME shared checkout. Read live before deciding (`docs/ROADMAP.md`
 * 16.A.6's rewritten text): that item inserts a NEW branch — "recognition is
 * a rule… resolve the entity… run the one tool… the SAME gate… composed by a
 * template" — in the exact stretch of `route.ts` between identity resolution
 * and the reasoner call, which is precisely where this item's own wiring
 * would also need to land (to build the hint before `direct.run()` is
 * called) and precisely where a half-added, half-wired field would become
 * the `channels.config`/`client.money` shape CLAUDE.md warns about twice —
 * "a control that looks configured and is not" — if only PART of the wiring
 * landed under a concurrent edit. Shipping the mechanism unwired removes the
 * collision risk entirely rather than managing it.
 *
 * What ships here is the full, PROVEN mechanism — `evals/session-memory.mjs`
 * runs both the in-memory adversarial proofs and a live section against real
 * `ai_conversations`/`tool_calls` rows. Wiring it in later needs exactly
 * three additive changes, none of which exist yet:
 *
 *   1. `AskRequestBody` gains an optional `previousConversationId?: string`.
 *   2. `route.ts`, after `identity`/`employee` are resolved and before
 *      `direct.run()` is called, awaits `resolveSessionMemory(supabase, {
 *      currentEmployeeId: employee?.id ?? null, currentAllowedTools: tools,
 *      channelKey: kind, excludeConversationId: conversationId,
 *      explicitPreviousConversationId: body.previousConversationId ?? null })`
 *      and threads `.contextLine` through as one new field on the object
 *      already passed to `direct.run()`.
 *   3. `ReasonerRequest`/`AnswerQuestionOptions` (`reasoner-interface.ts`)
 *      gains an optional `sessionContext?: string`, and `reasoner.ts`'s
 *      message-building appends it next to `clientIdHint` — same shape, same
 *      spot, one more optional line.
 *
 * `apps/web/app/chat.tsx` sending `previousConversationId:
 * turns.at(-1)?.conversationId` is the one-line change that would let the
 * one caller that already has the state use it explicitly; every other
 * caller (Lark, machine callers) falls back to the implicit recency+identity
 * path automatically, with no caller-side change at all.
 */

/** Shorter than `FEEDBACK_WINDOW_MINUTES` (30, `lib/brain/feedback.ts`), and
 * deliberately so — a different question is being asked. Feedback ("was that
 * right") stays meaningful however long the gap; a bare pronoun ("what about
 * the hosting?") gets LESS trustworthy to resolve the longer the gap, because
 * the odds of an unrelated question landing in between rise with it. No
 * session has ever existed to measure an ideal value against — unlike 16.E.1's
 * re-ask gate, which swept 2m-24h against 751 real conversations and found
 * the answer was flat past 5 minutes, there is no equivalent corpus for THIS
 * question yet. 15 is a stated, revisitable judgement call, not a measured
 * one — the same honesty this file's own header owes to 0146's "seeded to
 * zero" and fanout.ts's "constructed, not observed live".
 */
export const SESSION_WINDOW_MINUTES = 15;

export function sessionWindowStart(now: Date = new Date()): string {
  return new Date(now.getTime() - SESSION_WINDOW_MINUTES * 60_000).toISOString();
}

/** One tool call as already recorded on `tool_calls` — arguments only, never
 * `result_summary` or `result_payload`. See this file's header for why. */
export interface RecordedToolCall {
  seq: number;
  toolName: string;
  arguments: Record<string, unknown>;
}

/** The already-recorded state of a candidate prior turn — built from
 * `ai_conversations` + `tool_calls`, never re-derived from raw source data. */
export interface CandidateTurn {
  conversationId: string;
  /** null for a machine/unknown-person turn — such a turn can never be "this
   * same person's", so it can never pass the identity gate below. */
  employeeId: string | null;
  question: string;
  createdAt: string;
}

export type SessionEntityKind = "client" | "website";

/** What was carried forward — a POINTER, never a fetched value. */
export interface SessionReference {
  toolName: string;
  kind: SessionEntityKind;
  argKey: string;
  argValue: string;
}

/**
 * Tools whose ARGUMENTS name one concrete entity, in the priority order used
 * when more than one qualifying call exists in the same candidate turn (the
 * scan below is by DESCENDING seq, so priority order here only matters for
 * the tie-break comment, not the walk itself — see `extractReference`).
 *
 * Deliberately excludes `search_clients` (its own description: a candidate
 * LIST, not a resolved entity — carrying forward "the asker searched for
 * 'Group'" would assert a specific client where none was confirmed) and the
 * cross-client tools (`expiring_services`, `expiring_maintenance`,
 * `portfolio_summary`, `knowledge_search`) — none of them names ONE entity.
 *
 * `find_client`'s argument is a SEARCH STRING, not a confirmed id — carried
 * forward anyway, because the whole point of `find_client` (per its own tool
 * description, "PREFER THIS when a question names one client") is that the
 * model already believed this one string named a single client when it chose
 * to call it. Re-running the identical search on the follow-up, through the
 * CURRENT asker's own live gate, is exactly as safe as the asker retyping the
 * same name — no different from `clientIdHint` already being an unchecked
 * string handed to the model today (`reasoner.ts`).
 */
const ENTITY_ARG_KEYS: Record<string, { kind: SessionEntityKind; keys: readonly string[] }> = {
  client_360: { kind: "client", keys: ["clientId"] },
  find_client: { kind: "client", keys: ["query"] },
  website_360: { kind: "website", keys: ["websiteId", "domain"] },
  live_site_check: { kind: "website", keys: ["domain"] },

  // ── 16.F.29.7 — THE PER-CLIENT SPECIALISTS, ADDED AFTER A FLAKY EVAL ────
  //
  // Every one of these takes a REQUIRED `clientId` — the identical argument
  // `client_360` takes, three lines up, and a resolved UUID rather than
  // `find_client`'s unverified search string. So they name one client at
  // least as precisely as the two entries already trusted here.
  //
  // FOUND BY A TEST THAT USUALLY PASSES. `evals/memory-wiring-live.mjs`
  // failed once in a gate run and passed on re-run: the model had answered
  // "what hosting does SNM have" with `search_clients` + `get_hosting`
  // instead of `find_client`, and NEITHER was listed here, so the follow-up
  // carried nothing. The flake was not noise — it was the eval catching a
  // real hole on the one run where the model happened to walk into it, and
  // re-running until green would have buried it.
  //
  // It matters for exactly the bug 16.F.29 is about: a hosting or SSL
  // question is one of the likeliest things to be followed by "and when does
  // it expire?" — and until now that was the shape of question that carried
  // the LEAST context forward.
  //
  // Safe for the same three reasons the existing entries are: the value is a
  // pointer, never a fetched value; GATE 2 re-checks each tool against the
  // CURRENT asker's own allowed set, so nothing is inherited from a tool
  // this asker may not call; and the re-resolution runs through the ordinary
  // `executeBrainTool` → `redactMoney` path, gated live.
  //
  // `search_clients` is STILL excluded, deliberately and for its original
  // reason: it returns a candidate LIST, so carrying it forward would assert
  // a specific client where none was confirmed.
  client_tickets: { kind: "client", keys: ["clientId"] },
  get_maintenance: { kind: "client", keys: ["clientId"] },
  get_service_credits: { kind: "client", keys: ["clientId"] },
  get_domains: { kind: "client", keys: ["clientId"] },
  get_hosting: { kind: "client", keys: ["clientId"] },
  get_ssl: { kind: "client", keys: ["clientId"] },
  get_cdn: { kind: "client", keys: ["clientId"] },
  get_contacts: { kind: "client", keys: ["clientId"] },
  get_websites: { kind: "client", keys: ["clientId"] },
};

/** Every tool this module knows how to extract a reference from. Exported so
 * a caller (or an eval) can sanity-check it against `brainTools`/
 * `assistant_tools` without re-deriving the list. */
export const ENTITY_TOOL_NAMES: readonly string[] = Object.keys(ENTITY_ARG_KEYS);

function firstUsableString(args: Record<string, unknown>, keys: readonly string[]): { key: string; value: string } | null {
  for (const key of keys) {
    const v = args?.[key];
    if (typeof v === "string" && v.trim()) return { key, value: v.trim() };
  }
  return null;
}

/** Pure. Does this ONE call name an entity? Returns null for anything else,
 * including a call this module does not recognise at all — an unrecognised
 * tool contributes nothing rather than being guessed at. */
function extractReference(call: RecordedToolCall): SessionReference | null {
  const spec = ENTITY_ARG_KEYS[call.toolName];
  if (!spec) return null;
  const found = firstUsableString(call.arguments ?? {}, spec.keys);
  if (!found) return null;
  return { toolName: call.toolName, kind: spec.kind, argKey: found.key, argValue: found.value };
}

/**
 * THE DECISION — pure, no I/O, exhaustively provable in memory. Given a
 * candidate prior turn (or none) and the CURRENT asker's identity/allowed
 * tools, decide what — if anything — is safe to surface.
 *
 * Mirrors the `planFanout`/`isDepartmentReachable` split in `fanout.ts`: the
 * SAFETY decision lives here, entirely separable from how the candidate was
 * fetched, so it can be proven against constructed fixtures AND against real
 * rows fetched by `findCandidateSessionTurn` below with the identical
 * function — one implementation, both callers, the `readFixtureDates()`
 * lesson applied here on purpose.
 *
 * `currentAllowedTools: undefined` means "no filtering" — the same contract
 * `ReasonerRequest.allowedTools` already uses (a service caller, or
 * allow_all mode): every entity-tool is treated as reachable. This is not a
 * hole opened by this file — a service caller already sees every tool result
 * unfiltered today, so a reference drawn from one is no wider a grant than
 * the live call it points back to.
 */
export function resolveSessionReference(
  candidate: CandidateTurn | null,
  toolCalls: readonly RecordedToolCall[],
  current: { employeeId: string | null; allowedTools: ToolNameSet | undefined }
): SessionReference | null {
  if (!candidate) return null;

  // GATE 1 — IDENTITY. No candidate is ever resolved for an unidentified
  // current asker (service callers, unknown people under allow_all — the
  // same refusal `findRateableConversation` already applies for the
  // identical reason: there is no "this same person" to check a match
  // against). And a candidate with no attributed asker of its own can never
  // equal a real current employee id, so it is refused by the same
  // comparison without a separate branch.
  if (!current.employeeId) return null;
  if (candidate.employeeId !== current.employeeId) return null;

  // GATE 2 — CAPABILITY, per call, re-checked against the CURRENT tool set.
  // Scanned by DESCENDING seq — the most recent qualifying call in the prior
  // turn is what a bare "what about X" most plausibly continues.
  const sorted = [...toolCalls].sort((a, b) => b.seq - a.seq);
  for (const call of sorted) {
    if (current.allowedTools && !current.allowedTools.has(call.toolName)) continue;
    const ref = extractReference(call);
    if (ref) return ref;
  }
  return null;
}

/**
 * Pure. Builds the one line appended to the new question — the same shape
 * `reasoner.ts` already uses for `clientIdHint`
 * (`"${question}\n\n(Context: …)"`), extended to name the earlier question
 * too, because a bare id gives the model nowhere to check WHAT was being
 * asked before, only WHO it was about.
 *
 * Instructs the model to RE-RESOLVE via its own tool call rather than
 * asserting the entity as fact — this is the load-bearing sentence for
 * 16.E.17.2: nothing about the earlier answer is repeated here, so nothing
 * the earlier asker was shown (a contract value they held `client.money`
 * for) is repeated to someone who may no longer be allowed to see it. The
 * re-resolution itself goes through the ordinary `executeBrainTool` →
 * `redactMoney` path, gated for the CURRENT asker exactly as any other live
 * call is.
 */
export function buildSessionContextLine(candidate: CandidateTurn, ref: SessionReference): string {
  const subject = ref.kind === "client" ? "client" : "website";
  return (
    `(Session context: the previous question in this conversation was "${candidate.question}", ` +
    `which was answered by looking up the ${subject} identified by ${ref.argKey}="${ref.argValue}" ` +
    `(via ${ref.toolName}). If this question is a follow-up about that same ${subject} — using words ` +
    `like "it", "they", "that", "the hosting", "what about" — resolve it against that same ${subject} ` +
    `by calling the same lookup yourself. If this question clearly names something else, treat it as new.)`
  );
}

// ---------------------------------------------------------------------------
// The I/O half — reads `ai_conversations` + `tool_calls`. Kept in this same
// file, not a raw-Node-unloadable-free module, matching `access.ts`'s and
// `department-grants.ts`'s own precedent: the `SupabaseClient` AND `ToolNameSet`
// imports above are both TYPE-ONLY, erased by Node 24's own type stripping and
// by esbuild alike, so `evals/session-memory.mjs` can still import
// `resolveSessionReference`/`buildSessionContextLine` directly with no
// Supabase module — and, since 16.F.14, no access.ts/settings.ts module —
// ever loading.
// ---------------------------------------------------------------------------

export interface FindCandidateOptions {
  currentEmployeeId: string | null;
  channelKey: "lark" | "web" | "api" | string;
  /** Never resolve a conversation against itself. */
  excludeConversationId: string;
  /** From `route.ts`'s (not-yet-built) `body.previousConversationId`. When
   * present, this exact conversation is looked up — belonging to anyone —
   * and `resolveSessionReference`'s identity gate decides whether it may be
   * used. An explicit id that does not belong to the current asker is NOT a
   * bug to reject at the fetch layer; it is exactly the adversarial case
   * 16.E.17.2 exists for, and the decision belongs in one place. */
  explicitPreviousConversationId?: string | null;
  /** Injectable clock, defaulting to the real `new Date()`. Exists so a test
   * can pin "now" to shortly after a historical incident's own timestamp
   * rather than the wall clock at test-run time — the window is always
   * relative to WHEN THE QUESTION ARRIVES in real operation, never to when
   * the candidate turn happened, so a test exercising old fixture rows needs
   * the same relative anchor a live request would have had at the time. */
  now?: Date;
}

/**
 * Fetch a candidate turn's already-recorded state. Never throws — a failure
 * here must not turn "no session context" into a broken question; the caller
 * gets `null` and answers cold, exactly as it does today.
 */
export async function findCandidateSessionTurn(
  supabase: SupabaseClient,
  opts: FindCandidateOptions
): Promise<{ candidate: CandidateTurn; toolCalls: RecordedToolCall[] } | null> {
  try {
    let conversationRow: { id: string; requested_by_employee_id: string | null; question: string; created_at: string } | null =
      null;

    if (opts.explicitPreviousConversationId) {
      const { data, error } = await supabase
        .from("ai_conversations")
        .select("id, requested_by_employee_id, question, created_at")
        .eq("id", opts.explicitPreviousConversationId)
        .maybeSingle();
      if (error) {
        console.warn(`[session-memory] explicit lookup failed: ${error.message}`);
        return null;
      }
      conversationRow = data ?? null;
    } else {
      if (!opts.currentEmployeeId) return null; // mirrors resolveSessionReference's own gate 1
      const { data, error } = await supabase
        .from("ai_conversations")
        .select("id, requested_by_employee_id, question, created_at")
        .eq("requested_by_employee_id", opts.currentEmployeeId)
        .eq("channel", opts.channelKey)
        .neq("id", opts.excludeConversationId)
        .gte("created_at", sessionWindowStart(opts.now ?? new Date()))
        // Upper-bounded too, not just lower-bounded. In real operation "now"
        // IS the wall clock, so no row is ever timestamped after it and this
        // is a no-op — the bound only bites when `opts.now` is pinned to a
        // moment in the past (a test replaying a historical incident against
        // a table that has since accumulated newer, unrelated rows), where
        // without it the query would silently pick up the CURRENT most
        // recent conversation instead of the one that was actually most
        // recent AT that pinned moment.
        .lte("created_at", (opts.now ?? new Date()).toISOString())
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) {
        console.warn(`[session-memory] implicit lookup failed: ${error.message}`);
        return null;
      }
      conversationRow = data ?? null;
    }

    if (!conversationRow || conversationRow.id === opts.excludeConversationId) return null;

    const { data: toolRows, error: toolErr } = await supabase
      .from("tool_calls")
      .select("seq, tool_name, arguments")
      .eq("conversation_id", conversationRow.id)
      .order("seq", { ascending: true });
    if (toolErr) {
      console.warn(`[session-memory] tool_calls lookup failed: ${toolErr.message}`);
      return null;
    }

    const candidate: CandidateTurn = {
      conversationId: conversationRow.id,
      employeeId: conversationRow.requested_by_employee_id,
      question: conversationRow.question,
      createdAt: conversationRow.created_at,
    };
    const toolCalls: RecordedToolCall[] = (toolRows ?? []).map((r) => ({
      seq: r.seq as number,
      toolName: r.tool_name as string,
      arguments: (r.arguments as Record<string, unknown>) ?? {},
    }));
    return { candidate, toolCalls };
  } catch (err) {
    console.warn(`[session-memory] findCandidateSessionTurn threw: ${String(err)}`);
    return null;
  }
}

export interface ResolvedSessionMemory {
  candidate: CandidateTurn;
  reference: SessionReference;
  contextLine: string;
}

/**
 * THE READY PRIMITIVE — what a future `route.ts` would call. Composes the
 * fetch, the decision and the text-building in one place so a caller does not
 * have to know the three exist separately. Never throws; `null` means
 * "nothing to add", not an error.
 */
export async function resolveSessionMemory(
  supabase: SupabaseClient,
  opts: FindCandidateOptions & { currentAllowedTools: ToolNameSet | undefined }
): Promise<ResolvedSessionMemory | null> {
  const found = await findCandidateSessionTurn(supabase, opts);
  if (!found) return null;
  const reference = resolveSessionReference(found.candidate, found.toolCalls, {
    employeeId: opts.currentEmployeeId,
    allowedTools: opts.currentAllowedTools,
  });
  if (!reference) return null;
  return {
    candidate: found.candidate,
    reference,
    contextLine: buildSessionContextLine(found.candidate, reference),
  };
}
