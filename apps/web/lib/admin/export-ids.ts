import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Every id matching a filtered list, up to the export ceiling.
 *
 * ── WHY THIS EXISTS, AND IT IS NOT THE REASON I FIRST WROTE ────────────────
 *
 * 2.11.2.8 wants "export the CURRENT FILTERED VIEW", which means the rows the
 * filters match rather than the page on screen — otherwise the button quietly
 * exports 60 of 6,323 and the file gives no hint.
 *
 * The first version did `.select("id").range(0, 4999)` inline on each page and
 * **it was wrong**. Measured against the live database before shipping:
 *
 *   audit, no filter        ids=1000  total=6323
 *   questions, no filter    ids=1000  total=1896
 *
 * `.range()` does NOT lift PostgREST's row cap — the server enforces its own
 * `max-rows` (1,000 here) and silently returns that many. So the export would
 * have shipped 1,000 rows of 6,323 **while looking complete**, which is the
 * exact failure the comment above it claimed to be avoiding. CLAUDE.md records
 * the 1,000-row cap costing real duplicated data in a sync; this is the same
 * trap wearing the disguise of the fix for it.
 *
 * Caught only because the check compared the id count against the real
 * `count: "exact"` rather than eyeballing a number that looked large.
 *
 * ── ONE IMPLEMENTATION, TWO CALLERS ────────────────────────────────────────
 *
 * Audit and Questions both need this and both would have written it, so it
 * lives here — the `readFixtureDates()` rule. A second copy is how one page
 * gets the fix and the other keeps exporting a thousand rows.
 */

/** The export endpoint's own ceiling. Fetching more ids would be work done only to be refused. */
export const EXPORT_CEILING = 5000;

/** PostgREST's server-side `max-rows`. Pages are requested at this size because a larger `.range()` is silently truncated to it. */
const PAGE = 1000;

export async function collectExportIds(
  supabase: SupabaseClient,
  table: string,
  /**
   * Applies this list's filters to a query. Called once per page, so it must
   * be pure — it is handed a fresh builder each time and must not close over
   * one.
   */
  applyFilters: (q: any) => any,
  opts: { orderBy?: string; ceiling?: number } = {}
): Promise<{ ids: string[]; hitCeiling: boolean }> {
  const orderBy = opts.orderBy ?? "created_at";
  const ceiling = opts.ceiling ?? EXPORT_CEILING;
  const ids: string[] = [];

  for (let from = 0; from < ceiling; from += PAGE) {
    const to = Math.min(from + PAGE, ceiling) - 1;
    const base = supabase.from(table).select("id").order(orderBy, { ascending: false });
    // `error` destructured, as everywhere: a bad column name here returns an
    // error and a null `data`, which would read as "the filter matched
    // nothing" and export an empty file rather than failing.
    const { data, error } = await applyFilters(base).range(from, to);
    if (error) throw new Error(`collectExportIds(${table}): ${error.message}`);
    const page = data ?? [];
    for (const row of page) if (row?.id) ids.push(String(row.id));
    // A short page means the filter is exhausted. Checked against the page
    // SIZE rather than against a total, so it needs no second count query and
    // cannot disagree with one.
    if (page.length < to - from + 1) break;
  }

  return { ids, hitCeiling: ids.length >= ceiling };
}
