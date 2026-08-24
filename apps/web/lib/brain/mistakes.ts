/**
 * MISTAKE REGISTER — ROADMAP 16.E.14, migration 0145.
 *
 * "A wrong outcome recorded WITH what should have happened. Not a list of
 * failures: a negative example carrying its correction, checked before
 * similar work is attempted again." Full grounding — the live measurement,
 * why this is NOT a new table, the concrete case that was tested and not
 * found — lives in migration 0145's header. This file is what that decision
 * implies: closing the one real gap it found, and the reader the roadmap
 * item's own phrase requires.
 *
 * ── NO NEW TABLE. THIS FILE OPERATES OVER TWO THAT ALREADY EXIST ────────────
 *
 * A mistake register row IS a `teaching_corrections` row (0141) — that table's
 * own `correction_text` NOT NULL + non-blank constraint means one cannot exist
 * without carrying a correction, which is the roadmap item's own definition,
 * enforced by construction rather than by a second table's convention. What
 * this file adds is (1) closing the loop `episodes` (0140) left open — its
 * correction socket was built for "whichever mechanism ships first" and
 * `captureCorrection()` never touched it, confirmed by grep, zero references
 * outside episodes.ts/episodes-report.mjs/evals/episodes.mjs — and (2) a real
 * lookup, because "checked before similar work is attempted again" names a
 * reader, not a log nothing consults.
 *
 * ── THE SIMILARITY FUNCTION IS REUSED, NOT A FOURTH DEFINITION ──────────────
 *
 * `signal-detect.ts`'s `similarity()` (token-containment over question text)
 * is already the proven answer to "are these two questions about the same
 * thing" in this codebase, tuned against real re-ask data (16.E.1): the two
 * genuine re-asks score 0.33/0.78, the highest-scoring non-signal pair scores
 * 0.40. This file imports it rather than inventing a third scoring function
 * for a closely related problem — the exact failure `readFixtureDates()`,
 * `v_service_expiry` and the merge detector all trace back to, named in this
 * repo's own history as "two definitions of the same concept is the failure
 * this repo keeps re-learning."
 *
 * `MISTAKE_MIN_SIMILARITY` reuses `REASK_MIN_SIMILARITY` (0.3) rather than
 * inventing a new floor. This is an honest reuse, not a validated one for
 * THIS corpus — `teaching_corrections` holds 0 real rows as this is written,
 * so there is no real data to tune a mistake-specific floor against, and
 * pretending otherwise would be the same mistake `REASK_WINDOW_MINUTES`'s own
 * header warns against ("any claim that 15 was tuned would be false"). It is
 * the SAME primitive (token containment over question-shaped text) being
 * asked the same question ("are these about the same thing"), so the same
 * floor is the defensible starting point — re-tune it against
 * `scripts/mistakes-measure.mjs`'s own numbers once real corrections exist.
 *
 * ── RAW-NODE LOADABLE ────────────────────────────────────────────────────────
 *
 * `evals/mistakes.mjs` imports this `.ts` directly (Node 24 strips types on
 * import) — no path aliases, `.ts` extensions on relative imports, nothing
 * type-stripping cannot erase, matching `episodes.ts`/`teaching.ts`. The pure
 * matching function (`findSimilarMistakes`) needs no Supabase client at all;
 * `linkCorrectionToEpisode` takes one as a parameter rather than constructing
 * one, same as `teaching.ts`'s functions.
 */

import { similarity } from "./signal-detect.ts";

/* eslint-disable-next-line */
type Db = any;

/** Same floor as 16.E.1's re-ask gate — see the header on why it is reused, not re-derived. */
export const MISTAKE_MIN_SIMILARITY = 0.3;

/** Default number of matches `findSimilarMistakes` returns. */
export const MISTAKE_LOOKUP_LIMIT = 5;

/**
 * The row shape `v_mistake_register` (migration 0145) returns. Structural,
 * matching PostgREST's snake_case column names directly — same convention as
 * `episodes.ts`'s `ConversationRow`/`ToolCallRow` and `signal-detect.ts`'s own
 * row types — so a fixture literal and a real query row are interchangeable.
 */
export interface MistakeRow {
  id: string;
  corrected_at: string;
  destination: string;
  status: string;
  correction_text: string;
  original_question?: string | null;
  original_answer?: string | null;
  conversation_id?: string | null;
  episode_outcome?: string | null;
  anchor?: "standalone" | "traced" | "conversation_without_episode";
}

export interface MistakeMatch {
  mistake: MistakeRow;
  score: number;
  /** Which field actually produced the score, so a caller (or a person reading a printed result) can tell a question match from a correction-text-only match. */
  matchedOn: "original_question" | "correction_text";
}

/**
 * "Has something like this happened before" — the reader the roadmap item's
 * own phrase requires. Pure: takes whatever rows the caller already fetched
 * (from `v_mistake_register`, live, or a fixture list in a test), so it can
 * be seeded and proven without a database, the same discipline
 * `buildEpisodes`/`deriveOutcome` and `detectReasks`/`detectDeadEnds` already
 * follow.
 *
 * Scores against BOTH `original_question` and `correction_text` and keeps the
 * higher — a standalone correction (0141's "anything agents do" case) has no
 * question to match against at all, and would be invisible to a
 * question-only search. A row with a real question usually scores higher on
 * it (the question is what a future asker's own text most resembles), so
 * `matchedOn` records which one actually fired rather than asserting it.
 */
export function findSimilarMistakes(queryText: string, mistakes: MistakeRow[], opts: { minSimilarity?: number; limit?: number } = {}): MistakeMatch[] {
  const floor = opts.minSimilarity ?? MISTAKE_MIN_SIMILARITY;
  const limit = opts.limit ?? MISTAKE_LOOKUP_LIMIT;

  const scored: MistakeMatch[] = [];
  for (const m of mistakes) {
    const hasQuestion = Boolean(m.original_question && m.original_question.trim());
    const qScore = hasQuestion ? similarity(queryText, m.original_question as string) : -1;
    const cScore = similarity(queryText, m.correction_text);
    const useQuestion = qScore >= cScore;
    const best = useQuestion ? { score: qScore, matchedOn: "original_question" as const } : { score: cScore, matchedOn: "correction_text" as const };
    if (best.score >= floor) scored.push({ mistake: m, score: best.score, matchedOn: best.matchedOn });
  }

  // Stable sort on score alone would leave ties in fetch order, which is
  // `corrected_at desc` when the caller queried the view that way — an
  // acceptable, deterministic tiebreak rather than an arbitrary one.
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

export interface EpisodeLinkResult {
  linked: boolean;
  reason: string;
}

/**
 * Close the loop 0140 built and 0141 never wired. Given a captured
 * correction's conversation_id, find the matching `episodes` row (unique on
 * `conversation_id`, so at most one) and set its correction socket —
 * `correction_source` names the mechanism, `correction_ref` is this
 * correction's own id, `corrected_at` is copied from the correction's own
 * timestamp, never `now()` — exactly the contract 0140's header states for
 * "whichever mechanism ships first."
 *
 * BEST-EFFORT, NEVER THROWS. `teaching_corrections` is the durable, primary
 * record of a correction; a failure to additionally link it to an episode
 * (the episode does not exist yet because the sweep has not run, or a
 * transient error) must not fail the correction capture itself — the same
 * directional choice `writeAudit` already makes elsewhere in this codebase
 * (log and continue, never throw over a secondary write).
 *
 * ALWAYS OVERWRITES ON A REPEAT CALL for the same conversation_id, rather
 * than skipping when already set — same reasoning `service_lines` re-upserts
 * every sync run instead of skip-if-exists: a later correction on the same
 * conversation is a real update (someone corrected it again, or more
 * precisely), not a duplicate to be ignored.
 */
export async function linkCorrectionToEpisode(sb: Db, args: { conversationId: string; correctionId: string; correctedAt: string }): Promise<EpisodeLinkResult> {
  try {
    const { data, error } = await sb
      .from("episodes")
      .update({
        correction_source: "teaching_corrections",
        correction_ref: args.correctionId,
        corrected_at: args.correctedAt,
      })
      .eq("conversation_id", args.conversationId)
      .select("id");
    if (error) return { linked: false, reason: `episodes update failed: ${error.message}` };
    if (!data || data.length === 0) {
      return {
        linked: false,
        reason: "no episode exists yet for this conversation_id (the sweep has not run since, or the conversation died mid-loop and — per 0140's header — can never have one)",
      };
    }
    return { linked: true, reason: `episodes.${data[0].id} correction socket updated` };
  } catch (e) {
    return { linked: false, reason: `unexpected error: ${e instanceof Error ? e.message : String(e)}` };
  }
}
