/**
 * 16.E.11 — how much EVIDENCE an answer had, derived from what actually ran.
 *
 * Sibling of `answer-provenance.ts` and built on the same trace, deliberately:
 * provenance says *which systems were consulted*, this says *whether they gave
 * anything back*. Two readings of one record rather than two records.
 *
 * ── IT IS NOT A CORRECTNESS SCORE, AND THE NAME OVERSELLS IT ────────────────
 *
 * Stated first because everything downstream depends on reading it right. This
 * measures whether the answer RESTED ON ANYTHING — tools ran, they succeeded,
 * they returned rows. A confidently wrong answer built on a full client record
 * scores 1.0. A correct answer the model happened to know without looking
 * scores 0.
 *
 * That second case is the uncomfortable one and it is the right behaviour
 * anyway: this system's value is that it answers from Verz's own records, so an
 * answer produced without consulting them is exactly the answer somebody should
 * look at, whether or not it happens to be right.
 *
 * ── WHY NOT ASK THE MODEL ───────────────────────────────────────────────────
 *
 * Because a model's self-rated confidence is fluent, stable and evidence-free,
 * and it is highest precisely when it is confabulating — recall and invention
 * feel identical from the inside. `provenance.ts` already named this shape:
 * *"an inference wearing a citation."* A self-reported 0.9 is the same object.
 *
 * The trace cannot flatter. It is a worse signal in the sense that it knows
 * nothing about the answer's content, and a better one in the sense that every
 * bit of it is a fact.
 *
 * ── THE THRESHOLD IS DELIBERATELY NOT A CONSTANT HERE ───────────────────────
 *
 * `LOW_CONFIDENCE` is exported so the route, the console and any future report
 * read the same number. It is not in the database, because a settings row read
 * by one caller is the `channels.config` failure: a control that looks
 * configurable and is consulted nowhere. It moves here, in one place, when
 * there is evidence to move it.
 */

/** Same shape `answer-provenance.ts` takes. `ToolTrace` satisfies both. */
export interface ConfidenceTrace {
  toolName: string;
  ok: boolean;
  resultRows: number | null;
}

export interface AnswerConfidence {
  /** 0..1, matching `ai_conversations.confidence`'s check constraint. */
  score: number;
  /**
   * The named facts behind the score, stored alongside it. A score whose
   * reasoning cannot be read is one nobody can challenge — and the point of
   * this column is to make somebody look.
   */
  reasons: string[];
}

/**
 * Below this, a person should see the answer.
 *
 * 0.5 rather than something finer because the score has only a handful of
 * distinct values in practice, and a precise threshold over a coarse signal
 * implies a discrimination it cannot make.
 */
export const LOW_CONFIDENCE = 0.5;

/**
 * Score a turn from its trace.
 *
 * A missing or empty trace scores 0 with `no_tools_ran`, NOT null: the model
 * answered from its own prompt, which is a real and knowable state rather than
 * an absence of information. Null is reserved for "never scored" — rows
 * predating 0174 — which is why this function does not return it.
 */
export function deriveConfidence(trace: readonly ConfidenceTrace[] | null | undefined): AnswerConfidence {
  const reasons: string[] = [];

  if (!trace || trace.length === 0) {
    return { score: 0, reasons: ["no_tools_ran"] };
  }

  const errored = trace.filter((t) => !t.ok);
  const succeeded = trace.filter((t) => t.ok);
  const withRows = succeeded.filter((t) => (t.resultRows ?? 0) > 0);

  if (errored.length > 0) reasons.push("tool_errored");

  if (withRows.length === 0) {
    // Every tool ran and found nothing, and an answer was produced anyway. This
    // is the `/admin/platform/quality` dead-end signal — the one CLAUDE.md
    // says "needs nobody to press anything" — reaching the row it describes.
    reasons.push(succeeded.length > 0 ? "all_tools_empty" : "every_tool_errored");
    return { score: 0, reasons };
  }

  // The proportion of tool calls that actually produced evidence. Not a
  // count: two successful lookups out of two is a stronger position than two
  // out of six, and a raw count cannot tell those apart.
  const ratio = withRows.length / trace.length;

  // An erroring tool caps the score regardless of how well the others did,
  // because part of the picture is missing and the answer cannot know which
  // part. Capped rather than subtracted: a fixed penalty would let a turn with
  // many successful calls out-score its own failure.
  const score = errored.length > 0 ? Math.min(ratio, 0.5) : ratio;

  if (reasons.length === 0) {
    reasons.push(withRows.length === trace.length ? "all_tools_returned_rows" : "some_tools_empty");
  }

  // Two decimals, matching `numeric(3,2)`. Rounded HERE rather than left to the
  // column, so the value this code compares against LOW_CONFIDENCE is the same
  // value the database stores — otherwise a turn could be treated as low
  // confidence in the route and read back as 0.5.
  return { score: Math.round(score * 100) / 100, reasons };
}

/** Whether this turn is one a person should look at. */
export function isLowConfidence(c: AnswerConfidence | null | undefined): boolean {
  return c != null && c.score < LOW_CONFIDENCE;
}
