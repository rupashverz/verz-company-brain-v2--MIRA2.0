import { supabaseService } from "@/lib/supabase";
import { Panel } from "@/components/ui/panel";
import { requireAdmin } from "@/lib/admin/guard";
import { readListState, ListSearch, Pager } from "@/lib/admin/list-controls";
import { PageHeader, EmptyState } from "@/components/ui/section";
import { Badge } from "@/components/ui/badge";
import { FindingsTable } from "./findings-table";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { when } from "@/lib/ui";

export const dynamic = "force-dynamic";

/**
 * Client sites that disagree with our records. Split out of Platform (§2.10.2).
 *
 * IT NEEDED ITS OWN PAGE BECAUSE THERE ARE 517 OF THEM. On the old screen this
 * was a hardcoded `.limit(25)` with no paging and no count, so 25 was both the
 * first page and, as far as anyone could tell, the whole list. Now it says how
 * many there are and lets you through them.
 *
 * READ THE FINDINGS IN ORDER OF HOW MUCH THEY MEAN, which is why they are
 * grouped rather than sorted by date:
 *
 *   domain does not resolve   solid. Nothing at our end changes whether a
 *                             domain has an A record.
 *   no response               weaker than it looks. A sample clustered heavily
 *                             on one hosting block that appears nowhere among
 *                             the sites that answered fine, which is far better
 *                             explained by that host dropping our probes than
 *                             by forty simultaneous outages.
 *   the rest                  records that drifted.
 */

export default async function SiteHealthPage({
  searchParams,
}: {
  searchParams: Record<string, string | string[] | undefined>;
}) {
  await requireAdmin();

  const supabase = supabaseService();
  const state = readListState(searchParams, { perPage: 50 });

  // Counted in the database, and paged there too. The old version read 25 rows
  // and showed all of them, so the page could never say what it was a sample of.
  let query = supabase
    .from("site_checks")
    .select(
      "domain, finding, reachable, http_status, cert_valid_to, cert_days_remaining, recorded_status, recorded_expiry, first_seen_down",
      { count: "exact" }
    )
    .neq("finding", "ok")
    .is("acknowledged_at", null);

  if (state.q) query = query.ilike("domain", `%${state.q}%`);

  const { data: findings, count } = await query
    .order("finding")
    .order("domain")
    .range((state.page - 1) * state.perPage, state.page * state.perPage - 1);

  const total = count ?? 0;

  return (
    <>
      <PageHeader
        title="Client site health"
        description="From the live reconciliation sweep. This is client infrastructure rather than anything wrong with the Brain, which is why it does not sit in the Overview's attention list — but MIRA volunteers it when anyone asks about one of these clients."
      />


      <Panel
        title="Findings"
        count={total}
        toolbar={
        <ListSearch
          basePath="/admin/platform/site-health"
          state={state}
          placeholder="Search a domain…"
          total={total}
          shown={findings?.length ?? 0}
        />
        }
      >
        {!findings?.length ? (
          <div className="p-3">
            <EmptyState
              tone="success"
              title={state.q ? "No domain matches that" : "Nothing outstanding"}
              description={
                state.q
                  ? "Clear the search to see the rest."
                  : "Either every site agrees with our records, or the sweep has not run. node scripts/check-live-vs-records.mjs is the sweep."
              }
            />
          </div>
        ) : (
        <FindingsTable findings={(findings ?? []) as never} />
        )}
      </Panel>

      <Pager basePath="/admin/platform/site-health" state={state} total={total} />

      <p className="mt-6 max-w-3xl text-xs leading-relaxed text-muted-foreground">
        <strong className="text-foreground">Acknowledging is not fixing.</strong> It records that
        somebody looked and decided this needs nothing, which is the true state of most of these: a
        hosting block that drops our probes, or a domain a client moved away from deliberately. The
        nightly sweep keeps checking them either way; what stops is the pretence that nobody has
        looked. Every acknowledgement is recorded against the person who made it.
      </p>
    </>
  );
}
