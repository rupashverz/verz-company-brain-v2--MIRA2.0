import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { supabaseService } from "@/lib/supabase";
import { requireAdmin } from "@/lib/admin/guard";
import { readListState, ListSearch, ListFilters, SortableTh, Pager } from "@/lib/admin/list-controls";
import { PageHeader } from "@/components/ui/section";
import { Panel } from "@/components/ui/panel";
import { Badge } from "@/components/ui/badge";
import { Stat } from "@/components/ui/stat";
import { SavedViews } from "@/components/admin/saved-views";
import { whenDate } from "@/lib/ui";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";

export const dynamic = "force-dynamic";

/**
 * Websites — the entity all three source systems actually attach their records
 * to, and the one with no screen until now. Roadmap §14.
 *
 * Laravel hangs maintenance off `project_url`, Lark hangs hosting and SSL off
 * the domain line, Freshdesk tickets are about a domain. The console could open
 * a client and show six flat lists; it could not open a SITE. For a support
 * agent holding a ticket about one domain, the client page is the wrong
 * altitude — it shows every domain that client owns and leaves the reader to
 * work out which records apply.
 *
 * STATUS IS PER SITE, NOT PER CLIENT. `clients.status` is one value, but 71
 * clients have sites in genuinely different states — Yamato Singapore is
 * maintained on its main site and infrastructure-only on three subdomains.
 * `v_website_status` (0070) derives it per site on read, because every input is
 * a date compared against today and a stored copy would be wrong by morning.
 */

const STATUS_TONE = {
  maintained: "success",
  infrastructure: "brand",
  lapsed: "warning",
  no_dated_records: "neutral",
} as const;

const STATUS_LABEL = {
  maintained: "Maintained",
  infrastructure: "Infrastructure only",
  lapsed: "Lapsed",
  no_dated_records: "No dated records",
} as const;

type SiteStatus = keyof typeof STATUS_TONE;

export default async function WebsitesPage({
  searchParams,
}: {
  searchParams: Record<string, string | string[] | undefined>;
}) {
  await requireAdmin();
  const supabase = supabaseService();
  const state = readListState(searchParams, { perPage: 50 });
  const status = typeof searchParams.status === "string" ? searchParams.status : "";
  const contract = typeof searchParams.contract === "string" ? searchParams.contract : "";

  // Counts come from a separate unfiltered read, so the facet numbers keep
  // saying how many exist rather than how many survived the current filter.
  // A facet that renumbers itself as you click it cannot be used to navigate.
  //
  // COUNTED SERVER-SIDE, ONE HEAD REQUEST PER STATUS. The obvious version —
  // select every row and tally them in JS — is what shipped here, and it was
  // wrong from the day this view passed 1,000 rows. PostgREST clamps a
  // response to its `max-rows` and says nothing: no error, no truncation flag.
  // `.limit(10000)` was already on this query trying to defeat that, and does
  // not; neither does `.range(0, 9999)`. All three were measured returning
  // exactly 1,000 of 3,607 rows.
  //
  // The visible symptom was two numbers disagreeing on one screen: the facets
  // summed to 1,000 while the header beside them said 3,607, because the
  // header uses `count: "exact"` and was the only honest figure on the page.
  // "Maintained" read 145 when the true figure is 505.
  //
  // `head: true` transfers no rows at all, so the correct version is also
  // cheaper than the broken one it replaces.
  const statusKeys = Object.keys(STATUS_LABEL) as SiteStatus[];
  const [facetCounts, totalCount] = await Promise.all([
    Promise.all(
      statusKeys.map(async (s) => {
        const { count, error } = await supabase
          .from("v_website_status")
          .select("website_id", { count: "exact", head: true })
          .eq("site_status", s);
        if (error) throw new Error(error.message);
        return [s, count ?? 0] as const;
      }),
    ),
    (async () => {
      const { count, error } = await supabase
        .from("v_website_status")
        .select("website_id", { count: "exact", head: true });
      if (error) throw new Error(error.message);
      return count ?? 0;
    })(),
  ]);
  const counts = Object.fromEntries(facetCounts) as Record<string, number>;

  // The facets have to account for every site. `site_status` is a CASE with an
  // ELSE, so it cannot produce a fifth value today — but an edit to the view
  // could, and that value would disappear from this screen silently rather
  // than break anything, which is exactly how the bug above survived. Showing
  // the remainder means the numbers on screen always sum to the total.
  const unaccounted = totalCount - facetCounts.reduce((a, [, n]) => a + n, 0);

  let query = supabase
    .from("v_website_status")
    .select("website_id, domain, site_status, maintenance_plans, hosting_lines, ssl_lines, next_expiry, days_until_expiry, expiry_rank, client_id", {
      count: "exact",
    })
    ;

  /**
   * SORTING IS DONE IN THE DATABASE HERE, not by `sortRows` in memory.
   *
   * That helper is right for the lists it was written for — 126 people, 16
   * documents — where the page holds every row. This one pages server-side over
   * 3,607 rows, so an in-memory sort would reorder the visible 50 and call it
   * sorted: page 1 of "sort by domain" would be the 50 soonest-expiring rows in
   * alphabetical order, which is not the same list and gives no hint that it
   * is not.
   *
   * ALLOWLISTED, exactly as list-controls warns: `order` takes a column name
   * from the URL, and passing that through unchecked is the injection point
   * that comment is about.
   */
  const SORTABLE: Record<string, string> = {
    domain: "domain",
    site_status: "site_status",
    maintenance_plans: "maintenance_plans",
    days_until_expiry: "days_until_expiry",
  };
  const sortCol = state.sort ? SORTABLE[state.sort] : null;
  if (sortCol) {
    query = query.order(sortCol, { ascending: state.dir === "asc", nullsFirst: false });
  } else {
    // The default: expiring soonest first, already-expired last. `expiry_rank`
    // buckets them (0 = live and dated, 1 = undated, 2 = expired) so a thing
    // that lapsed 400 days ago cannot outrank a thing lapsing tomorrow on a
    // signed day count.
    query = query
      .order("expiry_rank", { ascending: true })
      .order("days_until_expiry", { ascending: true, nullsFirst: false })
      .order("domain", { ascending: true });
  }

  if (status) query = query.eq("site_status", status);
  // Derived from the view's own plan count, so "no maintenance" means exactly
  // what the Contracts column shows rather than a second definition of it.
  if (contract === "with") query = query.gt("maintenance_plans", 0);
  if (contract === "without") query = query.eq("maintenance_plans", 0);
  // `domain` is the canonical generated column, so a search here matches the
  // same value the syncs key on rather than the raw primary_url, which holds
  // every format at once (protocol, www, trailing slash, markdown).
  if (state.q) query = query.ilike("domain", `%${state.q.trim().toLowerCase()}%`);

  const from = (state.page - 1) * state.perPage;
  const { data: rows, count, error } = await query.range(from, from + state.perPage - 1);
  if (error) throw new Error(error.message);

  const clientIds = [...new Set((rows ?? []).map((r) => r.client_id).filter(Boolean))];
  const { data: clients } = clientIds.length
    ? await supabase.from("clients").select("id, name").in("id", clientIds)
    : { data: [] };
  const clientName = new Map((clients ?? []).map((c) => [c.id, c.name]));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Websites"
        description="Every domain Verz holds a record for, and what is live on each one."
      />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {(Object.keys(STATUS_LABEL) as SiteStatus[]).map((s) => (
          <Link key={s} href={`/admin/websites?status=${s}`} className="block">
            <Stat
              value={counts[s] ?? 0}
              label={STATUS_LABEL[s]}
              tone={s === "lapsed" ? "warning" : s === "maintained" ? "success" : "neutral"}
              note={
                s === "infrastructure"
                  ? "Domain, hosting or SSL live, no maintenance contract"
                  : s === "no_dated_records"
                    ? "Nothing with a date attached"
                    : undefined
              }
            />
          </Link>
        ))}
        {unaccounted > 0 && (
          <Stat
            value={unaccounted}
            label="Unaccounted"
            tone="warning"
            note="A site_status the view produces that this screen has no label for — add it to STATUS_LABEL"
          />
        )}
      </div>

      <Panel
        title={status ? STATUS_LABEL[status as SiteStatus] ?? "Websites" : "All websites"}
        count={count ?? 0}
        description="Status is derived per site from its own plans and service lines, not inherited from the client — a client can hold one live domain and one lapsed."
        actions={<SavedViews screen="websites" />}
        toolbar={
          <div className="space-y-3">
            <ListSearch
              basePath="/admin/websites"
              state={state}
              placeholder="Search domain…"
              total={count ?? 0}
              shown={(rows ?? []).length}
              extra={{ status, contract }}
            />
            <ListFilters
              basePath="/admin/websites"
              state={state}
              extra={{ status, contract }}
              groups={[
                {
                  key: "status",
                  label: "Status",
                  options: (Object.keys(STATUS_LABEL) as SiteStatus[]).map((s) => ({
                    value: s,
                    label: STATUS_LABEL[s],
                    count: counts[s] ?? 0,
                  })),
                },
                {
                  // The commercially interesting cut, and the reason it is its
                  // own filter rather than a column you scan: 1,083 sites are
                  // live on domain/hosting/SSL with no maintenance contract.
                  // That is the largest live segment and it is a sales list.
                  key: "contract",
                  label: "Contract",
                  options: [
                    { value: "with", label: "Has maintenance" },
                    { value: "without", label: "No maintenance" },
                  ],
                },
              ]}
            />
          </div>
        }
      >
        <TableWrap>
          <Table>
            <THead>
              <TR>
                <SortableTh label="Domain" field="domain" basePath="/admin/websites" state={state} extra={{ status, contract }} />
                <TH>Client</TH>
                <SortableTh label="Status" field="site_status" basePath="/admin/websites" state={state} extra={{ status, contract }} />
                <SortableTh label="Contracts" field="maintenance_plans" basePath="/admin/websites" state={state} extra={{ status, contract }} />
                <TH>Infrastructure</TH>
                <SortableTh label="Expires next" field="days_until_expiry" basePath="/admin/websites" state={state} extra={{ status, contract }} />
                <TH />
              </TR>
            </THead>
            <TBody>
              {(rows ?? []).map((r) => {
                const tone = STATUS_TONE[r.site_status as SiteStatus] ?? "neutral";
                // The view already computed the soonest FUTURE date across both
                // contracts and service lines. The old version picked the
                // LATEST of the two, which on a site with hosting to 2027 and
                // an SSL lapsing on Friday reported 2027 and hid the urgent one.
                const days = r.days_until_expiry as number | null;
                return (
                  <TR key={r.website_id}>
                    <TD className="font-medium">{r.domain ?? <span className="text-muted-foreground">no domain</span>}</TD>
                    <TD>
                      {r.client_id ? (
                        <Link href={`/admin/clients/${r.client_id}`} className="hover:underline">
                          {clientName.get(r.client_id) ?? "—"}
                        </Link>
                      ) : (
                        <span className="text-muted-foreground">unassigned</span>
                      )}
                    </TD>
                    <TD>
                      <Badge tone={tone}>{STATUS_LABEL[r.site_status as SiteStatus] ?? r.site_status}</Badge>
                    </TD>
                    <TD>{r.maintenance_plans || <span className="text-muted-foreground">—</span>}</TD>
                    <TD className="text-muted-foreground">
                      {[
                        r.hosting_lines ? `${r.hosting_lines} hosting` : null,
                        r.ssl_lines ? `${r.ssl_lines} SSL` : null,
                      ]
                        .filter(Boolean)
                        .join(", ") || "—"}
                    </TD>
                    <TD>
                      {r.next_expiry ? (
                        <span className="whitespace-nowrap">
                          <span className={days !== null && days <= 30 ? "font-medium text-warning" : "text-muted-foreground"}>
                            {days === 0 ? "today" : days === 1 ? "1 day" : `${days} days`}
                          </span>
                          <span className="ml-1.5 text-xs text-muted-foreground">{whenDate(r.next_expiry)}</span>
                        </span>
                      ) : (
                        <span className="text-muted-foreground">
                          {r.expiry_rank === 2 ? "expired" : "—"}
                        </span>
                      )}
                    </TD>
                    <TD>
                      <Link
                        href={`/admin/websites/${r.website_id}`}
                        className="inline-flex items-center gap-1 text-sm text-brand hover:underline"
                      >
                        Open <ArrowRight className="h-3.5 w-3.5" />
                      </Link>
                    </TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        </TableWrap>
        <Pager basePath="/admin/websites" state={state} total={count ?? 0} extra={{ status, contract }} />
      </Panel>
    </div>
  );
}
