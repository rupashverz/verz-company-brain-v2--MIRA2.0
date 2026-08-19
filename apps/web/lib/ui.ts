import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/**
 * Merge class names, letting a caller's class win over a component's default.
 *
 * `twMerge` is the part that matters: without it `cn("px-3", "px-4")` emits
 * both and the winner is whichever Tailwind happened to order first in the
 * stylesheet, which is the bug where a one-off override works on one component
 * and silently does nothing on the next.
 */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Numbers, formatted the way this console reads them.
 *
 * Money keeps three decimals below a cent because the per-answer figure is
 * $0.005 and rounding it to $0.01 doubles it. Above a dollar, cents are enough.
 */
export function money(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return value < 1 ? `$${value.toFixed(3)}` : `$${value.toFixed(2)}`;
}

export function count(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return value.toLocaleString("en-SG");
}

/**
 * "DD-MM-YYYY" — the format Verz reads dates in. Rupash, 2026-08-19: "change
 * all the dates in the backend admin ... DD-MM-YYYY format to avoid any
 * confusion". MM-DD-YYYY and DD-MM-YYYY agree on every day above the 12th and
 * silently disagree below it, which is the failure mode that looks correct
 * until someone reads 03-04-2026 as March when it meant the 3rd of April.
 *
 * Takes the date part of an ISO string (or a bare date-typed column, which
 * Postgres already returns as YYYY-MM-DD with no time component) and
 * reassembles it. Never a Date object: parsing and re-formatting through one
 * applies the runtime's local timezone, and this repo has already paid once
 * for a date shifting by a day through exactly that door (0025).
 */
/**
 * SINGAPORE, ALWAYS — and only for values that are an INSTANT.
 *
 * Everyone reading this console is in Singapore, and every timestamp in the
 * database is stored UTC. The old version sliced the characters out of the ISO
 * string, so `2026-08-19T09:09Z` rendered as "09:09" when the person looking at
 * it had done the thing at 17:09. Eight hours wrong on every screen, and worst
 * where it matters most: an overnight run at 23:30 SGT displayed under the
 * PREVIOUS day's date.
 *
 * THE SPLIT BELOW IS THE WHOLE POINT, and getting it wrong is a documented
 * one-day error in this project's history (rule S1, migration 0025). A
 * timestamp is a moment and must be converted. A PLAIN DATE — a certificate's
 * expiry, a renewal date — is a calendar day with no time and no zone;
 * converting it moves it, so `2026-11-09` becomes the 8th or the 10th
 * depending on which way the arithmetic falls. Those columns are `date`, not
 * `timestamptz`, and they are already correct.
 *
 * So: a value carrying a time is converted, a bare `YYYY-MM-DD` is not.
 */
const SGT = "Asia/Singapore";

function isInstant(iso: string): boolean {
  // A bare calendar date is exactly ten characters and carries no time.
  return iso.length > 10 && (iso.includes("T") || iso.includes(" "));
}

function sgtParts(iso: string): Record<string, string> | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const parts: Record<string, string> = {};
  for (const p of new Intl.DateTimeFormat("en-GB", {
    timeZone: SGT,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(d)) {
    parts[p.type] = p.value;
  }
  return parts;
}

export function whenDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  if (isInstant(iso)) {
    const p = sgtParts(iso);
    return p ? `${p.day}-${p.month}-${p.year}` : "—";
  }
  const [y, m, d] = iso.slice(0, 10).split("-");
  if (!y || !m || !d || y.length !== 4 || m.length !== 2 || d.length !== 2) return "—";
  return `${d}-${m}-${y}`;
}

/**
 * An instant: "DD-MM-YYYY HH:MM", or "DD-MM-YYYY HH:MM:SS" with
 * { seconds: true } — kept for the audit log, where two rows written a second
 * apart by the same bulk action need telling apart.
 */
export function when(iso: string | null | undefined, opts: { seconds?: boolean } = {}): string {
  if (!iso) return "—";
  // A bare date has no time to show, and must not be given one.
  if (!isInstant(iso)) return whenDate(iso);
  const p = sgtParts(iso);
  if (!p) return "—";
  const time = opts.seconds ? `${p.hour}:${p.minute}:${p.second}` : `${p.hour}:${p.minute}`;
  return `${p.day}-${p.month}-${p.year} ${time}`;
}
