import { createHash } from "node:crypto";

/**
 * A prompt version's verdict, and whether it still describes anything real.
 *
 * ── THE DEFECT THIS EXISTS FOR (16.0.5.5) ───────────────────────────────────
 *
 * `assistant_prompt_versions` rows may carry `system_prompt = null`. That is
 * not a missing value — it is the save that REVERTED to the built-in, and
 * `getPromptVersion` resolves it to the `SYSTEM_PROMPT` constant. The row is a
 * POINTER to the constant, not a snapshot of it.
 *
 * That design is fine and deliberately kept: the alternative is a second copy
 * of the prompt in the database, which is the exact defect the 15.2.3 work
 * spent a day removing. What is NOT fine is the eval verdict sitting beside it.
 * Version `8135afff` carries `passed 9/9` from 2026-08-15 and `reasoner.ts` has
 * changed eight times since, so a green badge describes a prompt that no longer
 * exists — and the console's one-click "put back the version that passed"
 * applies TODAY's constant, never the one that scored 9/9.
 *
 * A verdict is a claim about a specific piece of text. Storing the text again
 * would prove it and cost a duplicate; storing a HASH of it proves the same
 * thing and costs 64 bytes. So the eval writes the digest of the EFFECTIVE
 * prompt — the text actually sent, i.e. the constant when `system_prompt` is
 * null — onto the row, and anything reading the verdict re-computes that digest
 * and compares. Equal means the verdict still applies. Different means STALE.
 *
 * ── WHAT THE DIGEST COVERS, AND WHAT IT DOES NOT ────────────────────────────
 *
 * It covers the version-resolved system prompt: the row's own text, or the
 * built-in constant when the row is a pointer. It does NOT cover the blocks
 * appended per channel at request time — `channels.config.formatting_rules`
 * (0101/0102) and the escalation routing (0054).
 *
 * Deliberate, and it is a real limitation rather than an oversight. Those
 * blocks differ per channel, so folding them in would mean a version has three
 * digests and no single answer to "is this verdict still good". Editing a
 * channel's formatting rules therefore does NOT mark a verdict stale, and that
 * is worth knowing: this catches prompt drift, not channel-config drift.
 *
 * ── RAW-NODE LOADABLE, ON PURPOSE ───────────────────────────────────────────
 *
 * Only `node:crypto`, no `@/` aliases, no extensionless relative imports —
 * the rules `scripts/check-eval-imports.mjs` enforces. `reasoner.ts` is not
 * loadable by raw Node (it pulls in the tool layer and the provider registry
 * through path aliases), so if the comparison lived beside `SYSTEM_PROMPT` no
 * script could ever exercise it. Everything here is pure and takes its inputs
 * as arguments; `assistant-config.ts` is the thin layer that supplies the
 * constant.
 */

/** Named rather than assumed: a stored digest is only comparable to one algorithm. */
export const PROMPT_DIGEST_ALGORITHM = "sha256";

/**
 * The digest of a prompt exactly as it would be sent.
 *
 * NOT trimmed, NOT normalised, NOT lowercased. A prompt that gained a trailing
 * newline is a different prompt as far as a model is concerned, and a digest
 * that forgives whitespace would report "unchanged" for an edit that changed
 * every answer's shape. The point of this value is to be brittle.
 */
export function promptDigest(prompt: string): string {
  return createHash(PROMPT_DIGEST_ALGORITHM).update(prompt, "utf8").digest("hex");
}

/** For screens and logs. Full digest stays in the database; nobody reads 64 hex digits. */
export function shortDigest(digest: string | null | undefined): string {
  return digest ? digest.slice(0, 12) : "—";
}

/** What the suite recorded when it ran. Mirrors the CHECK constraint from 0050. */
export type RecordedEvalStatus = "untested" | "passed" | "failed";

/** What a screen should show. `stale` is a fourth state, not a re-labelled third. */
export type ShownEvalVerdict = RecordedEvalStatus | "stale";

export interface PromptVerdict {
  /** What to render. */
  verdict: ShownEvalVerdict;
  /** What the suite actually recorded, before staleness was considered. */
  recorded: RecordedEvalStatus;
  /**
   * Why the recorded verdict no longer describes what would run.
   *
   * `no-digest`    — the verdict predates this column, so it cannot be checked.
   * `prompt-moved` — it can be checked, and the prompt has changed since.
   */
  staleReason: "no-digest" | "prompt-moved" | null;
  /** The digest of what this version resolves to right now. */
  effectiveDigest: string;
  /** The digest recorded when the suite ran, or null on a verdict that predates it. */
  recordedDigest: string | null;
}

/**
 * Compare a recorded verdict against the prompt that would run today.
 *
 * ── THE FAIL DIRECTION: NO DIGEST READS STALE, NEVER PASSED ─────────────────
 *
 * This is the decision in the item, and it is not theoretical — BOTH rows that
 * exist today predate this column, so whichever way it falls is what is on the
 * screen tomorrow.
 *
 * A verdict's only job is to answer "is it safe to pin or revert to this". A
 * verdict that cannot be tied to any particular text cannot answer that, and
 * the row it protects is the one that started the item: `8135afff`, 9/9, a
 * POINTER to a constant that has moved eight times since it was scored. We do
 * not suspect that verdict has drifted — we have measured that it has.
 *
 * The asymmetry decides it:
 *
 *   - Wrong toward stale: an amber label on a verdict that might still be fine.
 *     Cost of clearing it is one eval re-run — six minutes and a few cents.
 *   - Wrong toward passed: a green tick on a prompt nobody has tested, which is
 *     precisely the state this item exists to end.
 *
 * It is also the house rule from 15.2.2 applied to a verdict instead of a
 * config key: an absent or unrecognised value falls to the strict path, never
 * the open one.
 *
 * ── STALE IS NOT FAILED, AND MUST NOT LOOK LIKE A PROMOTION ─────────────────
 *
 * A recorded `failed` goes stale too — that verdict describes a vanished prompt
 * just as much as a passing one does. But rendering it in warning amber would
 * turn a red badge into a softer one, which reads as an improvement nobody
 * earned. So `verdict` says stale and `recorded` is kept beside it: the caller
 * keeps the danger tone for a stale failure and changes only the words. Callers
 * that ignore `recorded` get a correct but blunter screen, never a wrong one.
 *
 * An `untested` version has no verdict, so there is nothing to be stale about.
 * "Never run" and "ran against something else" are different facts and the
 * console has always insisted on rendering the first rather than leaving it
 * blank; collapsing the second into it would undo that.
 */
export function promptVerdict(input: {
  evalStatus: string | null | undefined;
  recordedDigest: string | null | undefined;
  effectiveDigest: string;
}): PromptVerdict {
  // Anything unrecognised is treated as untested rather than trusted. The
  // column has a CHECK, so this only fires if the constraint is ever widened
  // without this file being told.
  const recorded: RecordedEvalStatus =
    input.evalStatus === "passed" || input.evalStatus === "failed" ? input.evalStatus : "untested";

  const recordedDigest = input.recordedDigest ?? null;

  if (recorded === "untested") {
    return { verdict: "untested", recorded, staleReason: null, effectiveDigest: input.effectiveDigest, recordedDigest };
  }

  const staleReason = !recordedDigest
    ? ("no-digest" as const)
    : recordedDigest !== input.effectiveDigest
      ? ("prompt-moved" as const)
      : null;

  return {
    verdict: staleReason ? "stale" : recorded,
    recorded,
    staleReason,
    effectiveDigest: input.effectiveDigest,
    recordedDigest,
  };
}

/**
 * One sentence saying what happened, for a badge title or a CLI line.
 *
 * Lives here rather than in the page so the console and `npm run prompts`
 * cannot describe the same row differently — the failure that put the CLI
 * suite and the console's Test button on different fixture dates.
 */
export function verdictExplanation(v: PromptVerdict): string {
  if (v.verdict === "untested") return "Never tested.";
  if (v.staleReason === "no-digest")
    return (
      `Recorded ${v.recorded}, but the run predates prompt digests (migration 0103), so there is no ` +
      `record of WHICH prompt was tested. Re-run the suite to get a verdict that can be checked.`
    );
  if (v.staleReason === "prompt-moved")
    return (
      `Recorded ${v.recorded} against a prompt digesting to ${shortDigest(v.recordedDigest)}; the prompt ` +
      `this version resolves to now digests to ${shortDigest(v.effectiveDigest)}. The verdict describes ` +
      `text that is no longer what would run.`
    );
  return `Recorded ${v.recorded} against the prompt that is still in force (${shortDigest(v.effectiveDigest)}).`;
}
