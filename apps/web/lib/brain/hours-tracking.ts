/**
 * Is this hours balance a fact, or an untouched default?
 *
 * ROADMAP 16.0.8.3. **2,243 of 3,220 maintenance plans with contracted hours
 * have `used_man_hours = 0`**, and `bal_man_hours` therefore equals the full
 * allowance. MIRA reports that as "N hours remaining", which reads as a
 * measured balance and frequently is not.
 *
 * The distribution settles what to do about it:
 *
 *   not started yet          89   4.0%   zero is correct
 *   running < 90 days        31   1.4%   zero is plausible
 *   running 90 days – 1yr   145   6.5%   doubtful
 *   running > 1 year      1,978  88.2%   not credible
 *   no start_date            70   3.1%   unknowable
 *
 *   ALREADY ENDED with 0 used: 1,973 — a contract that ran its full term and
 *   logged nothing. 903 of those still show a balance equal to the allowance.
 *
 * **A finished contract does not have hours "remaining".** Whether the work
 * went unlogged or the hours went unused, "you have 10 hours left" on a
 * contract that ended in 2023 is wrong on its face, and it is the kind of
 * wrong somebody acts on.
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
  | "unknown";

export interface HoursInput {
  used_man_hours: number | string | null | undefined;
  start_date: string | null | undefined;
  end_date: string | null | undefined;
}

/** 90 days: long enough that a maintenance contract with any activity would
 *  have logged something, short enough not to flag a genuinely new plan. Only
 *  1.4% of zero-used plans fall inside it. */
const SETTLING_DAYS = 90;

export function hoursTracking(plan: HoursInput, todayIso?: string): HoursTracking {
  const today = todayIso ?? new Date().toISOString().slice(0, 10);
  const used = Number(plan.used_man_hours ?? 0);
  if (used > 0) return "tracked";

  const start = plan.start_date ? String(plan.start_date).slice(0, 10) : null;
  const end = plan.end_date ? String(plan.end_date).slice(0, 10) : null;

  // Checked BEFORE the start-date branches: a contract that has ended is
  // conclusive whatever its start date, and 1,973 plans are in exactly that
  // state. Ordering the other way would file most of them as "unknown".
  if (end && end < today) return "ended_unlogged";

  if (!start) return "unknown";
  if (start > today) return "too_early";

  const days = (Date.parse(today) - Date.parse(start)) / 86_400_000;
  return days < SETTLING_DAYS ? "too_early" : "none_logged";
}

/**
 * What the answer should say instead of quoting a balance. Returned alongside
 * the number rather than replacing it — the figure is still the contracted
 * allowance and that is worth knowing; what changes is the claim made about it.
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
      return "The plan is new, so no hours logged yet is expected.";
    case "unknown":
      return "This plan has no start date, so whether zero logged hours is expected cannot be judged from our records.";
  }
}
