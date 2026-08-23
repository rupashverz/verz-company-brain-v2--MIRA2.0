/**
 * Is this hours balance a fact, an untouched default, or nothing at all?
 *
 * ROADMAP 16.0.8.3 established the first half: **2,243 of 3,220 maintenance
 * plans with contracted hours have `used_man_hours = 0`**, so MIRA was
 * reporting "N hours remaining" for figures nobody had ever measured.
 *
 * ROADMAP 16.0.8.5 is the half it got wrong. The caveat it emitted said the
 * number "is the full contracted allowance rather than a measured balance" —
 * and on **1,154 of those 2,243** plans `bal_man_hours` is **0**, so the
 * sentence told the reader that ZERO was a full allowance. `HoursInput`
 * carried only `used_man_hours`, `start_date` and `end_date`, so the function
 * could not see the difference. **A caveat that is wrong is worse than no
 * caveat**, because it is read as the careful version.
 *
 * THE FIVE REAL SHAPES, re-measured over all 4,544 plans on 2026-08-24 rather
 * than inherited (paginated with `.range()`, `error` checked on every page):
 *
 *   used > 0                                        978   a measured balance
 *   used = 0, bal = contracted > 0                1,089   untouched allowance
 *   used = 0, bal = 0, contracted > 0             1,154   NO HOURS DATA AT ALL
 *   used = 0, bal = 0, contracted = 0             1,322   plan carries no hours
 *   used = 0, bal > 0, bal <> contracted              1   unverifiable
 *                                                 -----
 *                                                 4,544
 *
 * Two things that measurement settled, and that the wording now rests on:
 *
 * - **Where `used = 0` and `bal > 0`, `bal` equals `man_hours` exactly on
 *   1,089 of 1,090 rows.** That is what licenses the phrase "the contracted
 *   allowance". It is not assumed: the one row where they disagree
 *   (`contracted = 0`, `bal > 0`) is routed to `unverified_balance`, which
 *   makes no claim about what the figure is.
 * - **`man_hours` is never NULL and `bal_man_hours` is never NULL** — Laravel
 *   stores a literal `0`. So `null` and `0` mean the same thing here, and only
 *   an ABSENT field (`undefined`) means "not supplied", which is why the two
 *   are distinguished below rather than both coalesced to zero.
 *
 * AND THE SAME MEASUREMENT CORRECTS MIGRATION 0026 (16.0.8.6). Of the 1,157
 * contracted rows where `used + bal <> contracted`, **1,154 are `used = 0 AND
 * bal = 0`** and only **3** are genuine drift. That arithmetic is an EMPTINESS
 * DETECTOR, not an integrity check, and reading it as drift is what sent
 * 16.0.8 hunting a sync fault in data that is simply absent.
 *
 * WHY THIS IS NOT THE SYNC'S JOB TO FIX. 16.0.8.1 wanted to ask Laravel
 * whether it holds the hours we are missing. It cannot be asked from here:
 * `ER_HOST_NOT_PRIVILEGED` — that MySQL host whitelists source IPs, which is
 * what R5's droplet exists for. So the cause is still unknown, and this file
 * deliberately does not guess at it. It reports what can be said with
 * certainty from our own data: whether anything was ever logged.
 *
 * The same instinct as `credit_type`, which the reasoner is already instructed
 * never to omit — a number about hours means different things depending on a
 * qualifier beside it, so the qualifier travels with the number rather than
 * being left for the reader to infer.
 *
 * Plain types and no path aliases: raw Node loads this file directly from the
 * eval suite, the same arrangement as `lib/brain/eval-suite.ts`.
 */

export type HoursTracking =
  /** Hours have been logged against this plan. The balance means what it says. */
  | "tracked"
  /** Nothing logged, and the plan is new or has not started. Zero is honest. */
  | "too_early"
  /** Nothing logged on a plan running long enough that zero is not credible. */
  | "none_logged"
  /** Nothing logged and the contract has ENDED. There is no "remaining". */
  | "ended_unlogged"
  /** No start date, so how long it has run is unknowable. */
  | "unknown"
  /**
   * Used AND balance are both zero. The record holds no hours activity either
   * way — the zero is an absence, not an exhausted allowance. 16.0.8.5.
   */
  | "no_hours_recorded"
  /**
   * The plan has no contracted hours at all: contracted, used and balance are
   * all zero. There is no allowance to quote. 16.0.8.5.
   */
  | "no_contracted_hours"
  /**
   * The balance cannot be qualified — either the caller did not supply it, or
   * it is non-zero and does not equal the contracted allowance. No claim is
   * made about what the figure represents. 16.0.8.5.
   */
  | "unverified_balance";

export interface HoursInput {
  used_man_hours: number | string | null | undefined;
  start_date: string | null | undefined;
  end_date: string | null | undefined;
  /**
   * `bal_man_hours`. **Load-bearing, not decoration** — without it every state
   * that names the contracted allowance collapses to `unverified_balance`,
   * because the difference between "you have your whole allowance" and "we
   * have no idea" IS this column. Optional only so that a caller not yet
   * passing it degrades to a caveat that is still TRUE rather than failing to
   * compile; `undefined` means not supplied, `null` means Laravel's zero.
   */
  bal_man_hours?: number | string | null | undefined;
  /**
   * `man_hours`, the contracted allowance. Refines two things: it separates a
   * plan with an allowance nobody logged against (`no_hours_recorded`) from one
   * that never had an allowance (`no_contracted_hours`), and it is what proves
   * a non-zero balance really IS the full allowance before a caveat says so.
   */
  man_hours?: number | string | null | undefined;
}

/** 90 days: long enough that a maintenance contract with any activity would
 *  have logged something, short enough not to flag a genuinely new plan. Only
 *  1.4% of zero-used plans fall inside it. */
const SETTLING_DAYS = 90;

/** `undefined` = the caller did not supply it. `null` = Laravel's literal zero. */
function supplied(v: number | string | null | undefined): number | null {
  return v === undefined ? null : Number(v ?? 0);
}

export function hoursTracking(plan: HoursInput, todayIso?: string): HoursTracking {
  const today = todayIso ?? new Date().toISOString().slice(0, 10);
  const used = Number(plan.used_man_hours ?? 0);
  if (used > 0) return "tracked";

  const bal = supplied(plan.bal_man_hours);
  const contracted = supplied(plan.man_hours);

  // THE SHAPE OF THE FIGURE IS CHECKED BEFORE ITS AGE, and that ordering is
  // the whole of 16.0.8.5. "This contract has ended, so the allowance shown is
  // not available to use" is a sentence about a figure that EXISTS; on the
  // 1,070 ended plans whose balance is zero there is no figure to qualify, and
  // saying it anyway is how zero came to be described as a full allowance.
  if (bal === null) return "unverified_balance";

  if (bal === 0) {
    // Both sentences are true when the allowance is unknown, so the general
    // one is the safe default and the specific one needs `man_hours` to earn.
    return contracted === 0 ? "no_contracted_hours" : "no_hours_recorded";
  }

  // bal > 0 with nothing used. The caveats below CALL THIS THE CONTRACTED
  // ALLOWANCE, so that has to be verified rather than assumed — it holds on
  // 1,089 of 1,090 real rows, and the exception is routed away from the claim.
  if (contracted === null || bal !== contracted) return "unverified_balance";

  const start = plan.start_date ? String(plan.start_date).slice(0, 10) : null;
  const end = plan.end_date ? String(plan.end_date).slice(0, 10) : null;

  // Checked BEFORE the start-date branches: a contract that has ended is
  // conclusive whatever its start date, and 903 plans are in exactly that
  // state. Ordering the other way would file most of them as "unknown".
  if (end && end < today) return "ended_unlogged";

  if (!start) return "unknown";
  if (start > today) return "too_early";

  const days = (Date.parse(today) - Date.parse(start)) / 86_400_000;
  return days < SETTLING_DAYS ? "too_early" : "none_logged";
}

/**
 * What the answer should say instead of quoting a balance. Returned alongside
 * the number rather than replacing it — where the figure really is the
 * contracted allowance that is worth knowing; what changes is the claim made
 * about it.
 *
 * **Every sentence here must be true of every plan that can reach it.** The
 * claim each one makes is asserted against the live table by
 * `node evals/hours-caveats.mjs`, so a state that stops matching its own
 * wording fails rather than quietly going on being read as the careful version.
 */
export function hoursCaveat(t: HoursTracking): string | null {
  switch (t) {
    case "tracked":
      return null;
    case "ended_unlogged":
      return "This contract has ended and no hours were ever logged against it, so this is the contracted allowance, not a balance available to use.";
    case "none_logged":
      return "No hours have been logged against this plan since it started, so this figure is the full contracted allowance rather than a measured balance. Confirm before quoting it to a client.";
    case "too_early":
      return "The plan is new, so no hours logged yet is expected. The figure shown is the contracted allowance, untouched.";
    case "unknown":
      return "This plan has no start date, so whether zero logged hours is expected cannot be judged from our records. The figure shown is the contracted allowance, untouched.";
    case "no_hours_recorded":
      return "Both the hours used and the hours remaining are zero on this plan, so nothing has ever been logged against it either way. Read the zero as no record, not as an allowance that has been used up.";
    case "no_contracted_hours":
      return "This plan carries no hours at all — contracted, used and remaining are all zero. There is no allowance or balance to quote from this record.";
    case "unverified_balance":
      return "No hours have been logged against this plan, so the figure beside it is not a measurement of work done.";
  }
}
