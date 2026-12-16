import Link from "next/link";
import { cn } from "@/lib/ui";
import { HIDE_BELOW, type HideBelow } from "@/components/ui/hide-below";
import { ChevronsUpDown, ArrowUp, ArrowDown } from "lucide-react";

/**
 * Shared list behaviour for the admin console — search, sortable columns and
 * pagination, all driven by the URL.
 *
 * Rupash asked for all three on every listing page (2026-08-16). They live here
 * rather than in each page because six near-identical copies is how five of
 * them quietly stop matching the sixth.
 *
 * URL-DRIVEN, NOT COMPONENT STATE. The same decision already taken for the
 * audit log, and for the same reason: a filtered view has to be a link.
 * "Sort by last used, page 3, searching 'renewal'" is then something you send
 * someone, rather than a screenshot plus instructions for reproducing it. It
 * also survives a refresh, a back button, and the `router.refresh()` that
 * follows every edit — component state does not, so a filtered page would reset
 * itself every time you changed anything on it.
 *
 * SORTING AND PAGING ARE DONE IN MEMORY by the caller, deliberately. Every list
 * in this console is hundreds of rows at most (126 people, 16 documents, 9
 * roles); pushing them into PostgREST would mean a second count query per page
 * and a per-column allowlist to keep `order` from becoming an injection point,
 * to save milliseconds nobody can perceive. If a list ever passes a few
 * thousand rows this is the thing to revisit, and the page is already reading
 * its state from the URL so the change stays local.
 */

export interface ListState {
  q: string;
  sort: string | null;
  dir: "asc" | "desc";
  page: number;
  perPage: number;
}

export function readListState(
  searchParams: Record<string, string | string[] | undefined>,
  defaults: { sort?: string; dir?: "asc" | "desc"; perPage?: number } = {}
): ListState {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const page = Number(one(searchParams.page)) || 1;
  const perPage = Number(one(searchParams.per)) || defaults.perPage || 25;
  return {
    q: one(searchParams.q).trim(),
    sort: one(searchParams.sort) || defaults.sort || null,
    dir: one(searchParams.dir) === "asc" ? "asc" : one(searchParams.dir) === "desc" ? "desc" : defaults.dir ?? "asc",
    page: page < 1 ? 1 : page,
    perPage: perPage < 1 || perPage > 200 ? 25 : perPage,
  };
}

/**
 * Build a URL that keeps the current state and changes only what is passed.
 *
 * `extra` carries a page's own filter params (status, lifecycle, website…),
 * which are NOT part of ListState. Without it every control built on this
 * silently drops them: paging to 2 or clicking a column heading would clear the
 * filter and return the full list, which looks like the filter broke rather
 * than like a lost parameter. Added when ListFilters arrived and immediately
 * needed by Pager, SortableTh and ListSearch — the three that already existed.
 */
export function listHref(
  basePath: string,
  state: ListState,
  changes: Partial<ListState> & { page?: number },
  extra?: Record<string, string>
): string {
  const next = { ...state, ...changes };
  const params = new URLSearchParams();
  if (next.q) params.set("q", next.q);
  if (next.sort) params.set("sort", next.sort);
  if (next.dir !== "asc") params.set("dir", next.dir);
  if (next.page > 1) params.set("page", String(next.page));
  if (next.perPage !== 25) params.set("per", String(next.perPage));
  for (const [k, v] of Object.entries(extra ?? {})) if (v) params.set(k, v);
  const qs = params.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

/**
 * Sort a list by one of its own fields.
 *
 * NULLS ALWAYS SORT LAST, in both directions. The intuitive alternative —
 * treating null as the smallest value — puts every row that has never been used
 * at the top of "sort by last used", which is the opposite of what someone
 * clicking that column wants in either direction. "Nothing here" is not a
 * value; it is the absence of one, and it belongs at the end.
 */
export function sortRows<T>(rows: T[], state: ListState, accessors: Record<string, (row: T) => unknown>): T[] {
  const get = state.sort ? accessors[state.sort] : null;
  if (!get) return rows;
  const factor = state.dir === "desc" ? -1 : 1;
  return [...rows].sort((a, b) => {
    const av = get(a);
    const bv = get(b);
    const aNull = av == null || av === "";
    const bNull = bv == null || bv === "";
    if (aNull && bNull) return 0;
    if (aNull) return 1;
    if (bNull) return -1;
    if (typeof av === "number" && typeof bv === "number") return (av - bv) * factor;
    return String(av).localeCompare(String(bv), undefined, { numeric: true, sensitivity: "base" }) * factor;
  });
}

/** A clickable column heading. Shows which way it is sorted, and by how. */
export function SortableTh({
  label,
  field,
  basePath,
  state,
  style,
  extra,
  hideBelow,
}: {
  label: string;
  field: string;
  basePath: string;
  state: ListState;
  style?: React.CSSProperties;
  /** The page's own filter params, so sorting does not clear the filter. */
  extra?: Record<string, string>;
  /** Hide this column below a breakpoint, matching `TH`/`TD`. Added when
   *  People moved to URL state (R37): its Role, Used and Added columns were
   *  already hidden on small screens by `SortTH`, and converting without this
   *  would have silently un-hidden three columns on a phone — a regression
   *  nothing would have failed on, because more content is never an error. */
  hideBelow?: HideBelow;
}) {
  const active = state.sort === field;
  // Clicking the active column flips it; clicking a new one starts ascending.
  // Paging resets, because page 3 of a different ordering is a different set of
  // rows and landing there looks like the filter broke.
  const nextDir = active && state.dir === "asc" ? "desc" : "asc";
  return (
    <th
      aria-sort={active ? (state.dir === "asc" ? "ascending" : "descending") : "none"}
      className={cn(
        "px-3 text-left align-middle text-xs font-medium text-muted-foreground",
        hideBelow && HIDE_BELOW[hideBelow]
      )}
      style={style}
    >
      {/*
        THE AFFORDANCE HAS TO BE VISIBLE OR THE COLUMN IS NOT SORTABLE IN
        PRACTICE. Rupash, 2026-08-18, on freshly-shipped sorting: "I can't see
        it." He was right — this rendered a text ↕ at `text-muted-foreground/40`,
        which is 40% opacity of an already-muted colour sitting on a muted
        header background, and `TH` and `SortableTh` otherwise carry IDENTICAL
        classes. A sortable column was pixel-for-pixel a plain one.

        Now: a real icon at full muted contrast, the label in the foreground
        colour so a sortable heading reads differently from a static one, and a
        hover background so the whole cell announces itself as a control.
      */}
      <Link
        href={listHref(basePath, state, { sort: field, dir: nextDir, page: 1 }, extra)}
        className={`-mx-1 inline-flex items-center gap-1 rounded px-1.5 py-1 font-medium hover:bg-background hover:text-foreground ${
          active ? "bg-background text-brand" : "text-foreground/80"
        }`}
      >
        {label}
        <span className={active ? "text-brand" : "text-muted-foreground"} aria-hidden>
          {!active ? (
            <ChevronsUpDown className="size-3.5" />
          ) : state.dir === "desc" ? (
            <ArrowDown className="size-3.5" />
          ) : (
            <ArrowUp className="size-3.5" />
          )}
        </span>
        {/* The arrow alone is not an accessible name, which is what this
            control had. `aria-sort` states the current order; this states what
            the click does. */}
        <span className="sr-only">
          {active
            ? `sorted ${state.dir === "asc" ? "ascending" : "descending"}, click to reverse`
            : "click to sort"}
        </span>
      </Link>
    </th>
  );
}

/** The search box. A plain GET form, so it works without JavaScript. */
export function ListSearch({
  basePath,
  state,
  placeholder,
  total,
  shown,
  extra,
}: {
  basePath: string;
  state: ListState;
  placeholder: string;
  total: number;
  shown: number;
  /** The page's own filter params. A GET form only submits its own fields, so
   *  without hidden inputs a search would silently clear the active filter. */
  extra?: Record<string, string>;
}) {
  return (
    <div className="mt-4 flex flex-wrap items-center gap-2">
      <form method="get" action={basePath} className="flex gap-1.5">
        <input
          name="q"
          defaultValue={state.q}
          placeholder={placeholder}
          aria-label={placeholder}
          className="h-8 w-64 rounded-md border border-input bg-card px-2.5 text-[13px] placeholder:text-muted-foreground/70"
        />
        {/* Sort survives a search; the page does not, for the same reason as
            above — searching lands you on page 1 of the new result, not page 3
            of it. */}
        {state.sort && <input type="hidden" name="sort" value={state.sort} />}
        {state.dir !== "asc" && <input type="hidden" name="dir" value={state.dir} />}
        {Object.entries(extra ?? {}).map(([k, v]) =>
          v ? <input key={k} type="hidden" name={k} value={v} /> : null
        )}
        <button
          type="submit"
          className="h-8 rounded-md border border-input bg-card px-3 text-[13px] hover:bg-muted"
        >
          Search
        </button>
      </form>
      <span className="text-xs text-muted-foreground tabular">
        {shown === total ? `${total}` : `${shown} of ${total}`}
      </span>
      {(state.q || state.sort) && (
        <Link href={basePath} className="text-xs text-brand hover:underline">
          clear
        </Link>
      )}
    </div>
  );
}

/** Page controls. Renders nothing at all when everything fits on one page. */
export function Pager({
  basePath,
  state,
  total,
  extra,
}: {
  basePath: string;
  state: ListState;
  total: number;
  /** The page's own filter params, so page 2 is page 2 OF THE FILTER. */
  extra?: Record<string, string>;
}) {
  const pages = Math.ceil(total / state.perPage);
  if (pages <= 1) return null;
  const from = (state.page - 1) * state.perPage + 1;
  const to = Math.min(state.page * state.perPage, total);

  return (
    <nav className="mt-3 flex items-center gap-3 text-xs" aria-label="Pagination">
      {state.page > 1 ? (
        <Link
          href={listHref(basePath, state, { page: state.page - 1 }, extra)}
          className="rounded-md border px-2 py-1 hover:bg-muted"
        >
          ← Previous
        </Link>
      ) : (
        <span className="rounded-md border px-2 py-1 opacity-40">← Previous</span>
      )}
      <span className="text-muted-foreground tabular">
        {from}–{to} of {total}
      </span>
      {state.page < pages ? (
        <Link
          href={listHref(basePath, state, { page: state.page + 1 }, extra)}
          className="rounded-md border px-2 py-1 hover:bg-muted"
        >
          Next →
        </Link>
      ) : (
        <span className="rounded-md border px-2 py-1 opacity-40">Next →</span>
      )}
      <span className="ml-auto text-muted-foreground/70 tabular">
        page {state.page} of {pages}
      </span>
    </nav>
  );
}

/**
 * Facet filters as pills, driven by the URL like everything else here.
 *
 * Rupash, 2026-08-18: *"we should have the top tools and filters on the listing
 * page which is missing in both Client and website page"*. Both had a search box
 * and nothing else, so "show me the lapsed ones" or "show me clients with no
 * website" meant reading 3,493 rows.
 *
 * IT LIVES BESIDE `ListSearch` AND `Pager` FOR THE REASON THIS FILE ALREADY
 * GIVES: six near-identical copies is how five of them quietly stop matching the
 * sixth. Two pages need it today and the client screen is owned by another
 * branch, so the odds of a second implementation appearing were high.
 *
 * FILTER KEYS ARE NOT PART OF ListState, and that is deliberate — each page has
 * its own (status, website, group), and widening the shared type for every
 * page's private vocabulary would make the common case carry everyone's
 * specifics. They travel as an opaque `extra` map instead, preserved across
 * search, sort and paging so the three compose rather than clearing each other.
 *
 * SELECTING THE ACTIVE PILL CLEARS IT. A filter you can turn on and not off is
 * a trap, and "All" alone does not read as an undo when the pill beside it is
 * highlighted.
 *
 * PAGE RESETS TO 1 ON EVERY CHANGE. Filtering to 40 rows while on page 7 shows
 * an empty table, which reads as "no results" rather than "wrong page" — the
 * kind of wrong answer that looks exactly like a right one.
 */
export function ListFilters({
  basePath,
  state,
  extra,
  groups,
}: {
  basePath: string;
  state: ListState;
  /** Current values of this page's own filter params, e.g. { status: "lapsed" }. */
  extra: Record<string, string>;
  groups: Array<{
    key: string;
    label: string;
    options: Array<{ value: string; label: string; count?: number }>;
  }>;
}) {
  const href = (key: string, value: string) => {
    const params = new URLSearchParams();
    if (state.q) params.set("q", state.q);
    if (state.sort) params.set("sort", state.sort);
    if (state.dir !== "asc") params.set("dir", state.dir);
    if (state.perPage !== 25) params.set("per", String(state.perPage));
    for (const [k, v] of Object.entries(extra)) {
      if (k !== key && v) params.set(k, v);
    }
    // Same value again = clear it.
    if (value && extra[key] !== value) params.set(key, value);
    const qs = params.toString();
    return qs ? `${basePath}?${qs}` : basePath;
  };

  const anyActive = groups.some((g) => extra[g.key]);

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      {groups.map((g) => (
        <div key={g.key} className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{g.label}</span>
          {g.options.map((o) => {
            const active = extra[g.key] === o.value;
            return (
              <Link
                key={o.value}
                href={href(g.key, o.value)}
                aria-pressed={active}
                className={
                  "rounded-full border px-2.5 py-1 text-xs transition-colors " +
                  (active
                    ? "border-brand bg-brand-muted font-medium text-brand"
                    : "border-border text-muted-foreground hover:bg-muted hover:text-foreground")
                }
              >
                {o.label}
                {typeof o.count === "number" ? (
                  <span className={active ? "ml-1 opacity-70" : "ml-1 opacity-60"}>{o.count}</span>
                ) : null}
              </Link>
            );
          })}
        </div>
      ))}
      {anyActive ? (
        <Link href={basePath} className="text-xs text-muted-foreground underline hover:text-foreground">
          Clear all
        </Link>
      ) : null}
    </div>
  );
}
