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
export function whenDate(iso: string | null | undefined): string {
  if (!iso) return "—";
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
  const datePart = whenDate(iso);
  if (datePart === "—" || !iso) return "—";
  const timePart = iso.slice(11, opts.seconds ? 19 : 16);
  return timePart ? `${datePart} ${timePart}` : datePart;
}
