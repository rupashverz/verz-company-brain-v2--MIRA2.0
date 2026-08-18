import { supabaseService } from "@/lib/supabase";
import { Panel } from "@/components/ui/panel";
import { requireAdmin } from "@/lib/admin/guard";
import { readListState, ListSearch, Pager } from "@/lib/admin/list-controls";
import { PageHeader, EmptyState } from "@/components/ui/section";
import { Badge } from "@/components/ui/badge";
import { Acknowledge } from "./acknowledge";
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
const LABELS: Record<string, { text: string; tone: "danger" | "warning" }> = {
  no_dns_but_active: { text: "domain does not resolve", tone: "danger" },
  down_but_active: { text: "no response (may be blocking us)", tone: "warning" },
  cert_expired: { text: "certificate expired", tone: "danger" },
  live_but_expired: { text: "live, recorded expired", tone: "warning" },
};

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
        <TableWrap flush>
          <Table>
            <THead>
              <tr>
                {["Domain", "Finding", "Live", "Our record", "Since", ""].map((h) => (
                  <TH key={h}>{h}</TH>
                ))}
              </tr>
            </THead>
            <TBody>
              {findings.map((s) => {
                const label = LABELS[s.finding] ?? { text: "certificate expiring", tone: "warning" as const };
                return (
                  <TR key={s.domain}>
                    <TD className="font-medium">{s.domain}</TD>
                    <TD className="whitespace-nowrap">
                      <Badge tone={label.tone}>{label.text}</Badge>
                    </TD>
                    <TD className="text-xs text-muted-foreground">
                      {s.reachable ? `HTTP ${s.http_status}` : "no response"}
                      {s.cert_valid_to && (
                        <div className="text-muted-foreground/70">
                          cert to {s.cert_valid_to}
                          {s.cert_days_remaining != null && ` (${s.cert_days_remaining}d)`}
                        </div>
                      )}
                    </TD>
                    <TD className="text-xs text-muted-foreground">
                      {s.recorded_status ?? "—"}
                      {s.recorded_expiry && (
                        <div className="text-muted-foreground/70">to {s.recorded_expiry}</div>
                      )}
                    </TD>
                    <TD className="whitespace-nowrap text-xs text-muted-foreground tabular">
                      {s.first_seen_down ? when(s.first_seen_down) : "—"}
                    </TD>
                    <TD>
                      <Acknowledge domain={s.domain} finding={label.text} />
                    </TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        </TableWrap>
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
