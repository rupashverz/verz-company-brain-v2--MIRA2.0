"use client";

import * as React from "react";
import { ArrowUp, ArrowDown, ChevronsUpDown } from "lucide-react";
import { cn } from "@/lib/ui";

/**
 * Table primitives. Roadmap §2.10.5.2.
 *
 * PRESENTATIONAL ONLY, and that is a decision rather than an omission. A
 * generic DataTable that owns sorting, filtering and paging has to guess what
 * "a row" means, and this console's rows are not uniform: People has a bulk
 * checkbox and seven capability toggles, Knowledge has none of that. So these
 * supply the chrome (which is what was inconsistent across thirteen files) and
 * each screen keeps its own data logic (which was already correct).
 *
 * THE HEADER IS STICKY inside a scroll container rather than the page, so a
 * long list keeps its column names without the shell moving.
 */

export function TableWrap({
  className,
  flush,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & {
  /** Inside a Panel, which already supplies the surface and its edge. */
  flush?: boolean;
}) {
  return (
    <div
      className={cn(
        "relative overflow-x-auto",
        !flush && "rounded-lg border bg-card",
        className
      )}
      {...props}
    />
  );
}

export function Table({ className, ...props }: React.TableHTMLAttributes<HTMLTableElement>) {
  return <table className={cn("w-full caption-bottom text-sm", className)} {...props} />;
}

export function THead({ className, ...props }: React.HTMLAttributes<HTMLTableSectionElement>) {
  return (
    <thead
      className={cn("sticky top-0 z-10 bg-muted/60 backdrop-blur-sm [&_th]:h-9", className)}
      {...props}
    />
  );
}

export function TBody({ className, ...props }: React.HTMLAttributes<HTMLTableSectionElement>) {
  return <tbody className={cn("[&_tr:last-child]:border-0", className)} {...props} />;
}

export function TR({
  className,
  selected,
  ...props
}: React.HTMLAttributes<HTMLTableRowElement> & { selected?: boolean }) {
  return (
    <tr
      data-selected={selected || undefined}
      className={cn(
        "border-t transition-colors hover:bg-muted/40 data-[selected]:bg-brand-muted/50",
        className
      )}
      {...props}
    />
  );
}


/**
 * ── COLUMN PRIORITY, WHICH IS WHAT MAKES THESE TABLES USABLE ON A PHONE ────
 *
 * Roadmap 2.1.6 / 2.10.5.8. The console shell went responsive first — the
 * sidebar is off canvas below 375px with a hamburger — and the tables did not,
 * so People's seven columns still ran off the side of the screen.
 *
 * THE FIX IS NOT HORIZONTAL SCROLL, which `TableWrap` already provides and
 * which is exactly the experience being complained about: a table you have to
 * drag sideways to read hides the columns rather than the other way round, and
 * nothing tells you they are there.
 *
 * NOR IS IT A CARD LAYOUT. Restacking each row as a labelled list doubles the
 * markup, throws away the alignment that makes a table scannable, and would
 * have to be done thirteen times. The point of these primitives is that the
 * chrome is written once.
 *
 * So: each column declares the width BELOW WHICH IT IS NOT WORTH SHOWING, and
 * disappears there. The judgement is per screen and belongs to the screen —
 * this only supplies the vocabulary. Two rules for using it:
 *
 *   - **Never hide the column that identifies the row.** A People table with
 *     no name is a list of statuses.
 *   - **Never hide the only column carrying a warning.** If a row is inactive,
 *     locked, or failing, that has to survive to the narrowest breakpoint, or
 *     the phone view is quietly more reassuring than the desktop one.
 *
 * Tailwind cannot see a class name built at runtime, so these are whole
 * literals in a lookup rather than an interpolated string — the JIT scan is
 * textual, and `hidden ${bp}:table-cell` compiles to nothing at all.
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

export function TH({
  className,
  hideBelow,
  ...props
}: React.ThHTMLAttributes<HTMLTableCellElement> & { hideBelow?: HideBelow }) {
  return (
    <th
      className={cn(
        "px-3 text-left align-middle text-xs font-medium text-muted-foreground",
        hideBelow && HIDE_BELOW[hideBelow],
        className
      )}
      {...props}
    />
  );
}

/**
 * DENSITY IS A FEATURE OF A DATA TABLE, not a detail of it.
 *
 * Measured on production before changing this: a People row was **111px tall**,
 * so twenty-five of them made a 3,200px page and you could see nine at a time.
 * The cells were not padded wrongly — they were stacking three or four lines of
 * secondary detail each. `align-middle` and tighter padding are half the fix;
 * the other half is each screen putting its secondary detail on one line and
 * letting it truncate.
 *
 * The target is 44–56px a row, which is where a table stops being a list of
 * paragraphs and starts being something you can scan.
 */
export function TD({
  className,
  hideBelow,
  ...props
}: React.TdHTMLAttributes<HTMLTableCellElement> & { hideBelow?: HideBelow }) {
  return (
    <td
      className={cn("px-3 py-2 align-middle text-[13px]", hideBelow && HIDE_BELOW[hideBelow], className)}
      {...props}
    />
  );
}

/**
 * A sortable column heading.
 *
 * It is a real `<button>` carrying its state in `aria-sort` on the `<th>`,
 * because the old version was a bare arrow glyph — a control with no accessible
 * name, which a screen reader announces as "button" and nothing else.
 */
export function SortTH({
  label,
  field,
  active,
  direction,
  onSort,
  className,
  hideBelow,
}: {
  label: string;
  field: string;
  active: boolean;
  direction: "asc" | "desc";
  onSort: (field: string) => void;
  className?: string;
  /** Forwarded to TH — otherwise a SORTABLE column could never be hidden, and
   *  a table's header and body would disagree about which columns exist. */
  hideBelow?: HideBelow;
}) {
  const Icon = !active ? ChevronsUpDown : direction === "asc" ? ArrowUp : ArrowDown;
  return (
    <TH
      aria-sort={active ? (direction === "asc" ? "ascending" : "descending") : "none"}
      className={className}
      hideBelow={hideBelow}
    >
      <button
        type="button"
        onClick={() => onSort(field)}
        className={cn(
          "-mx-1 inline-flex items-center gap-1 rounded px-1 py-1 hover:text-foreground",
          active && "text-foreground"
        )}
      >
        {label}
        <Icon className={cn("size-3", active ? "text-brand" : "text-muted-foreground/50")} />
        <span className="sr-only">
          {active
            ? `sorted ${direction === "asc" ? "ascending" : "descending"}, click to reverse`
            : "click to sort"}
        </span>
      </button>
    </TH>
  );
}

/**
 * Paging, stated as a range rather than only as page numbers.
 *
 * "26–50 of 126" answers where you are; "page 2 of 6" alone does not, and the
 * two together are what somebody reads out when they are describing what they
 * are looking at.
 */
export function Pager({
  page,
  pages,
  total,
  perPage,
  onPage,
}: {
  page: number;
  pages: number;
  total: number;
  perPage: number;
  onPage: (page: number) => void;
}) {
  if (pages <= 1) return null;
  const from = (page - 1) * perPage + 1;
  const to = Math.min(page * perPage, total);
  return (
    <nav className="mt-3 flex items-center gap-3 text-xs" aria-label="Pagination">
      <button
        type="button"
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
        className="rounded-md border px-2 py-1 enabled:hover:bg-muted disabled:opacity-40"
      >
        ← Previous
      </button>
      <span className="text-muted-foreground tabular">
        {from}–{to} of {total}
      </span>
      <button
        type="button"
        disabled={page >= pages}
        onClick={() => onPage(page + 1)}
        className="rounded-md border px-2 py-1 enabled:hover:bg-muted disabled:opacity-40"
      >
        Next →
      </button>
      <span className="ml-auto text-muted-foreground/70 tabular">
        page {page} of {pages}
      </span>
    </nav>
  );
}

/** A row of filters above a table. One row, wrapping, never a second bar. */
export function Toolbar({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("flex flex-wrap items-center gap-2", className)} {...props} />;
}

export function Input({ className, ...props }: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        "h-8 rounded-md border border-input bg-card px-2.5 text-[13px] placeholder:text-muted-foreground/70",
        className
      )}
      {...props}
    />
  );
}

export function Select({ className, ...props }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn(
        "h-8 rounded-md border border-input bg-card px-2 text-[13px] disabled:opacity-50",
        className
      )}
      {...props}
    />
  );
}
