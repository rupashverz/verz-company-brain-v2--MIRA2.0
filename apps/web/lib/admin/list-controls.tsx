import Link from "next/link";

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

/** Build a URL that keeps the current state and changes only what is passed. */
export function listHref(
  basePath: string,
  state: ListState,
  changes: Partial<ListState> & { page?: number }
): string {
  const next = { ...state, ...changes };
  const params = new URLSearchParams();
  if (next.q) params.set("q", next.q);
  if (next.sort) params.set("sort", next.sort);
  if (next.dir !== "asc") params.set("dir", next.dir);
  if (next.page > 1) params.set("page", String(next.page));
  if (next.perPage !== 25) params.set("per", String(next.perPage));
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
}: {
  label: string;
  field: string;
  basePath: string;
  state: ListState;
  style?: React.CSSProperties;
}) {
  const active = state.sort === field;
  // Clicking the active column flips it; clicking a new one starts ascending.
  // Paging resets, because page 3 of a different ordering is a different set of
  // rows and landing there looks like the filter broke.
  const nextDir = active && state.dir === "asc" ? "desc" : "asc";
  return (
    <th style={{ padding: "8px 10px", textAlign: "left", fontWeight: 500, ...style }}>
      <Link
        href={listHref(basePath, state, { sort: field, dir: nextDir, page: 1 })}
        style={{ color: active ? "#111" : "#888", textDecoration: "none" }}
      >
        {label}
        <span style={{ color: active ? "#06c" : "transparent", marginLeft: 4 }}>
          {active && state.dir === "desc" ? "↓" : "↑"}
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
}: {
  basePath: string;
  state: ListState;
  placeholder: string;
  total: number;
  shown: number;
}) {
  return (
    <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 16, flexWrap: "wrap" }}>
      <form method="get" action={basePath} style={{ display: "flex", gap: 6 }}>
        <input
          name="q"
          defaultValue={state.q}
          placeholder={placeholder}
          style={{ fontSize: 13, padding: "6px 10px", border: "1px solid #ddd", borderRadius: 4, width: 260 }}
        />
        {/* Sort survives a search; the page does not, for the same reason as
            above — searching lands you on page 1 of the new result, not page 3
            of it. */}
        {state.sort && <input type="hidden" name="sort" value={state.sort} />}
        {state.dir !== "asc" && <input type="hidden" name="dir" value={state.dir} />}
        <button type="submit" style={{ fontSize: 13, padding: "6px 14px", border: "1px solid #ddd", background: "#fff", borderRadius: 4, cursor: "pointer" }}>
          Search
        </button>
      </form>
      <span style={{ fontSize: 12, color: "#888" }}>
        {shown === total ? `${total}` : `${shown} of ${total}`}
      </span>
      {(state.q || state.sort) && (
        <Link href={basePath} style={{ fontSize: 12, color: "#06c" }}>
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
}: {
  basePath: string;
  state: ListState;
  total: number;
}) {
  const pages = Math.ceil(total / state.perPage);
  if (pages <= 1) return null;
  const from = (state.page - 1) * state.perPage + 1;
  const to = Math.min(state.page * state.perPage, total);

  return (
    <div style={{ display: "flex", gap: 12, alignItems: "center", marginTop: 14, fontSize: 13 }}>
      {state.page > 1 ? (
        <Link href={listHref(basePath, state, { page: state.page - 1 })} style={{ color: "#06c" }}>
          ← previous
        </Link>
      ) : (
        <span style={{ color: "#ccc" }}>← previous</span>
      )}
      <span style={{ color: "#666" }}>
        {from}–{to} of {total}
      </span>
      {state.page < pages ? (
        <Link href={listHref(basePath, state, { page: state.page + 1 })} style={{ color: "#06c" }}>
          next →
        </Link>
      ) : (
        <span style={{ color: "#ccc" }}>next →</span>
      )}
      <span style={{ color: "#bbb", fontSize: 12 }}>
        page {state.page} of {pages}
      </span>
    </div>
  );
}
