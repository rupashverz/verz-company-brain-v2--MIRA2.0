/**
 * Read a whole table or view out of PostgREST, in a STABLE order.
 *
 * TWO TRAPS, AND THE SECOND ONE BIT ON 2026-08-19.
 *
 * 1. A plain `.select()` caps at 1000 rows — no error, no warning, just
 *    silently short. That one has been known here since the first Laravel sync
 *    duplicated 961 clients because the "what already exists" read truncated.
 *    Every script in this repo paginates for that reason.
 *
 * 2. **`.range()` WITHOUT `.order()` IS NOT A STABLE WINDOW.** Postgres makes no
 *    promise about row order without ORDER BY, so two pages of the same query
 *    can overlap and skip. Counting a freshly-built view this way reported 230
 *    clients with no website where the true figure was 161 — rows returned
 *    twice, others never returned at all, and nothing to indicate either.
 *
 *    On a plain table doing a sequential scan it has held, which is exactly why
 *    it survived across twenty scripts: it is luck that looks like a guarantee.
 *    A view with joins, a table under concurrent write, or a planner that picks
 *    a different scan is enough to break it, and the failure is a wrong number
 *    that arrives looking exactly like a right one.
 *
 * ORDER KEY IS EXPLICIT because there is no column every table and view shares.
 * `id` is the default and covers the tables; the views built in 0070-0072 key on
 * `client_id` / `website_id`, and `client_aliases` on `alias`. Passing a column
 * that does not exist fails LOUDLY at PostgREST, which is the right direction:
 * an unstable read is silent, a bad column name is not.
 */

export async function fetchAllOrdered(supabase, table, columns, { orderBy = "id", pageSize = 1000 } = {}) {
  const out = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabase
      .from(table)
      .select(columns)
      .order(orderBy, { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw new Error(`reading ${table}: ${error.message}`);
    out.push(...(data ?? []));
    if (!data || data.length < pageSize) break;
  }
  return out;
}
