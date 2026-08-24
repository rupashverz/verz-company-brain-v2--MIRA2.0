/**
 * EPISODES — ROADMAP 16.E.13. The unit of work `tool_calls` was never meant to be.
 *
 * `tool_calls` (0049) records a STEP: "searched clients, 3 rows, 540ms". An
 * episode is the JOB that step belonged to: what was asked, what was done,
 * how it ended, and what a human changed afterward. Stages 3-5 of the
 * apprenticeship Rupash described (doing / being corrected / teaching the
 * next person) have no object to attach to without this one.
 *
 * ONE IMPLEMENTATION, TWO CALLERS: `scripts/episodes-sweep.mjs` writes with
 * it, `evals/episodes.mjs` tests it. Same shape as `lib/brain/signal-detect.ts`
 * (16.E.1) and for the same reason — two definitions of "how did this episode
 * end" is the failure this repo keeps re-learning.
 *
 * RAW-NODE LOADABLE, and `scripts/check-eval-imports.mjs` enforces it: no path
 * aliases, no extension-less local imports, no enums, no parameter properties.
 * Deliberately pure — no Supabase client, no env, no I/O — which is what lets
 * the eval seed a failure without a database.
 *
 * ── AN EPISODE IS A THIN WRAPPER, NOT A RESTATEMENT ─────────────────────────
 *
 * Every fact this module could copy from `ai_conversations` (who asked, which
 * channel, which source) is one join away via `conversation_id` and is
 * deliberately NOT duplicated onto the episode row — the same argument 0119
 * makes for leaving `assistant_key` off `learning_signals`: "there is one
 * agent... and conversation_id is one lookup away. A second copy of an agent
 * id is a second copy that can drift." "What was done" is likewise never
 * restated here: it is `tool_calls` rows sharing the same `conversation_id`,
 * read by joining, never copied onto this row as a count or a list.
 *
 * ── WHY `conversation_id` IS A HARD FOREIGN KEY, UNLIKE `tool_calls` AND
 *    `learning_signals` ──────────────────────────────────────────────────────
 *
 * Both of those tables deliberately have NO FK to `ai_conversations`, because
 * they can be written WHILE an answer is still being produced or after it died
 * mid-loop — and a trace or a signal from a question that never got an answer
 * is the most interesting row in either table. An episode does not have that
 * problem, and confirmed directly against `app/api/brain/ask/route.ts` rather
 * than assumed: the `catch` block that handles `ReasonerError` (a mid-loop
 * death) writes a trace via `writeTrace` and explicitly does NOT insert an
 * `ai_conversations` row — the comment there reads "no `ai_conversations` row
 * is written here". So there is no such thing as an episode for a question
 * that died mid-loop; there is only ever a `tool_calls` trace for it, exactly
 * as 0049 already provides. An episode is built FROM a completed conversation
 * row, which makes the FK a correct constraint rather than a limitation.
 *
 * ── OUTCOME IS AN OBSERVABLE FACT, NEVER A STORED VERDICT ───────────────────
 *
 * "How it ended" for a QUESTION is not success/failure the way a task's would
 * be — the item itself says so. The only two endings observable from a
 * completed conversation, without inventing a new judgement, are exactly the
 * two `lib/brain/signal-detect.ts` already established for dead ends:
 *
 *   'answered'   nothing in the trace or the answer text claims a lookup came
 *                back empty.
 *   'no_match'   the answer said it could not find something (
 *                `answerSaysNotFound`), or a LOOKUP_TOOLS call returned zero
 *                rows (`needleOf`) — reused from signal-detect.ts, not
 *                reimplemented, because a second copy of "what counts as a
 *                dead end" is how `readFixtureDates()` happened.
 *
 * `no_match` is NOT a claim the episode went badly — 0119 measured that most
 * zero-row lookups are CORRECT (35 of 44 named something genuinely absent).
 * It is a claim about how the episode ended, and whether that ending was the
 * right one is computed by a reader against TODAY'S corpus, exactly like
 * 0119's corpus-gap/search-gap split — never stored, because a needle that was
 * unfindable when asked can become findable later (`CareCorner`, 0057) and a
 * stored verdict would then be a wrong answer arriving as a right one.
 *
 * NEITHER 'refused' NOR 'errored' IS IN THE VOCABULARY, and that is a
 * structural fact rather than an oversight. A refused request
 * (`access_refusals`, 0097) never becomes a conversation — `learning_signals`
 * already documents this — and a reasoner death never becomes one either (see
 * above). Both endings are real and both are already captured, just not by
 * this table: a refusal by `access_refusals`, a mid-loop death by `tool_calls`
 * alone. An episode can only ever describe an ending that produced an answer.
 *
 * ── THE CORRECTION FIELDS ARE A SOCKET, NOT A FEATURE ───────────────────────
 *
 * "What a human changed afterward" has no mechanism yet — 16.E.9 (human
 * teaching interface) is being built this same wave, in parallel, and is
 * explicitly not this lane's to build. So `correction_source` / `correction_ref`
 * / `corrected_at` are nullable and, as measured at build time, empty on every
 * row: nothing in this system produces a structured correction today.
 *
 * This is not the `laravel_client_id` shape (a column named as the join key
 * while being structurally unable to ever hold one). It differs on the same
 * three conditions 0086 used to decide what counts as dead schema: it is named
 * by an OPEN roadmap item actively being built this wave (16.E.9), not a
 * closed or abandoned one; it has a READER (`scripts/episodes-report.mjs`
 * reports the count, honestly, as zero); and it is documented here as empty
 * BY MEASUREMENT rather than claimed as working. A future correction mechanism
 * — 16.E.9's or another — writes `correction_source` (which mechanism),
 * `correction_ref` (that mechanism's own row id, kept as text rather than
 * uuid for the same reason `learning_signals.source_ref` is text: a future
 * source keyed on something other than a uuid needs no column change), and
 * `corrected_at` (from THAT row's own timestamp, never `now()` — the same
 * occurred-vs-detected discipline this table already applies to itself).
 * POINTER, NEVER A COPY — 0119's rule for `access_refusals`, applied again.
 */

export const EPISODE_OUTCOMES = ["answered", "no_match"] as const;
export type EpisodeOutcome = (typeof EPISODE_OUTCOMES)[number];

/** Same two values and the same meaning as `learning_signals.origin` (0119). */
export const EPISODE_ORIGINS = ["backfill", "sweep"] as const;
export type EpisodeOrigin = (typeof EPISODE_ORIGINS)[number];

export { LOOKUP_TOOLS, needleOf, answerSaysNotFound, normaliseQuestion } from "./signal-detect.ts";
import { needleOf, answerSaysNotFound } from "./signal-detect.ts";

// ---------------------------------------------------------------------------
// The row shapes this module consumes. Structural, not classes: the sweep
// passes PostgREST rows, the eval passes literals — same convention as
// signal-detect.ts's ConversationRow / ToolCallRow.
// ---------------------------------------------------------------------------

export interface ConversationRow {
  id: string;
  answer?: string | null;
  created_at: string;
}

export interface ToolCallRow {
  conversation_id: string;
  tool_name: string;
  ok: boolean;
  result_rows?: number | null;
  arguments?: unknown;
}

export interface OutcomeResult {
  outcome: EpisodeOutcome;
  detail: {
    not_found_text: boolean;
    dead_end_tool_calls: number;
  };
}

/**
 * Decide how one conversation ended, from its answer text and ONLY the tool
 * calls that belong to it. Takes the pre-filtered list rather than the whole
 * ledger plus an id, so `buildEpisodes` can group once (O(n+m)) instead of
 * filtering the full `tool_calls` table once per conversation (O(n*m)) —
 * meaningful once this runs over the whole ledger rather than a handful of
 * signals.
 */
export function deriveOutcome(
  answer: string | null | undefined,
  toolCallsForConversation: ToolCallRow[]
): OutcomeResult {
  const notFoundText = answerSaysNotFound(answer);
  const deadEndCalls = toolCallsForConversation.filter(
    (t) => t.ok && t.result_rows === 0 && needleOf(t.tool_name, t.arguments) !== null
  ).length;
  return {
    outcome: notFoundText || deadEndCalls > 0 ? "no_match" : "answered",
    detail: { not_found_text: notFoundText, dead_end_tool_calls: deadEndCalls },
  };
}

/** What the sweep inserts. `origin` is added by the caller — see signal-detect.ts's DetectedSignal for the same split, and its comment on why: the detector must not be able to self-declare a backfill. */
export interface EpisodeInsert {
  conversation_id: string;
  occurred_at: string;
  outcome: EpisodeOutcome;
  outcome_detail: Record<string, unknown>;
}

/**
 * Every conversation, turned into the episode row that describes it.
 *
 * One row per conversation BY CONSTRUCTION: `conversation_id` is unique on the
 * table, so there is no separate dedupe key to derive the way
 * `learning_signals.dedupe_key` needed one — that table can hold several
 * signals per conversation (a re-ask AND a dead end on the same question);
 * this one cannot, because it IS the conversation, not an observation about it.
 */
export function buildEpisodes(conversations: ConversationRow[], toolCalls: ToolCallRow[]): EpisodeInsert[] {
  const byConversation = new Map<string, ToolCallRow[]>();
  for (const t of toolCalls) {
    const list = byConversation.get(t.conversation_id);
    if (list) list.push(t);
    else byConversation.set(t.conversation_id, [t]);
  }
  return conversations.map((c) => {
    const { outcome, detail } = deriveOutcome(c.answer, byConversation.get(c.id) ?? []);
    return {
      conversation_id: c.id,
      occurred_at: c.created_at,
      outcome,
      outcome_detail: detail as unknown as Record<string, unknown>,
    };
  });
}
