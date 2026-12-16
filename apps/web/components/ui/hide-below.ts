/**
 * The breakpoints a table column can hide below, shared by `TH`/`TD`
 * (components/ui/table, browser-side) and `SortableTh`
 * (lib/admin/list-controls, rendered on the server).
 *
 * A plain module on purpose: a server file cannot read a value out of a
 * "use client" file. `npm run check:client-imports` guards it.
 */
export type HideBelow = "sm" | "md" | "lg";

// Exported since 2026-09-03 so `SortableTh` (lib/admin/list-controls) can hide
// a column at the same breakpoints `TH`/`TD` do. A second copy of these class
// strings would be the drift this repository keeps recording — and worse than
// usual here, because Tailwind's JIT scans for whole literals, so a copy that
// drifted would not fail, it would silently produce no class at all.
export const HIDE_BELOW: Record<HideBelow, string> = {
  sm: "hidden sm:table-cell",
  md: "hidden md:table-cell",
  lg: "hidden lg:table-cell",
};
