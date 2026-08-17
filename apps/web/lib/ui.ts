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

/** "2026-08-17 14:32" — an instant, short, sortable, no locale surprises. */
export function when(iso: string | null | undefined): string {
  if (!iso) return "—";
  return iso.slice(0, 16).replace("T", " ");
}
