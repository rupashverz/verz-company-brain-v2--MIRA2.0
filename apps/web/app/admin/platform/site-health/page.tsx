import { supabaseService } from "@/lib/supabase";
import { Suggested, type Candidate } from "./suggested";
import { Panel } from "@/components/ui/panel";
import { requireAdmin } from "@/lib/admin/guard";
import { readListState, ListSearch, Pager } from "@/lib/admin/list-controls";
import { PageHeader, EmptyState } from "@/components/ui/section";
import { Badge } from "@/components/ui/badge";
import { FindingsTable } from "./findings-table";
import { Watchlist, WatchlistPending, type WatchedSite } from "./watchlist";
import { SavedViews } from "@/components/admin/saved-views";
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

  // ---- The watchlist (0068) ----------------------------------------------
  //
  // Read separately and tolerantly: until the migration is applied this table
  // does not exist, and PostgREST answers that with an ERROR and a null body —
  // which reads exactly like "no rows" if nobody checks. The screen says which
  // it is rather than showing an empty list that means two different things.
  const watchlistResult = await supabase
    .from("site_watchlist")
    .select("domain, label, active, forms, created_at, clients(name)")
    .order("domain");
  const watchlistMissing = Boolean(watchlistResult.error);

  // 16.0.6. Sites worth ADDING, ranked, from v_watchlist_candidates. Top 15
  // only: the list is 1,401 long and a suggestion list nobody finishes is a
  // suggestion list nobody starts. The view already excludes anything watched.
  const { data: candidateRows, count: candidateTotal } = await supabase
    .from("v_watchlist_candidates")
    .select(
      "website_id, domain, client_name, service_lines, next_expiry, contract_value, down_alerts, down_alerts_90d, last_down_at, rank_reason, rank_tier",
      { count: "exact" }
    )
    .order("rank_tier")
    .order("down_alerts_90d", { ascending: false })
    .order("contract_value", { ascending: false, nullsFirst: false })
    .order("next_expiry", { ascending: true, nullsFirst: false })
    .limit(15);

  // Read once here so the forms editor can say what will actually happen on
  // save, rather than a generic reminder that these two settings exist.
  const { data: submitSettings } = await supabase
    .from("settings")
    .select("key, value")
    .in("key", ["SITE_CHECK_SUBMIT_FORMS", "SITE_CHECK_TEST_EMAIL"]);
  const settingMap = new Map((submitSettings ?? []).map((s) => [s.key as string, (s.value ?? "").trim()]));
  // WHICH SITES HAVE THEIR OWN KEY (0081) — domains only, never the secrets.
  // This is read on the server and handed to a CLIENT component, so anything
  // included here ends up in the browser bundle; the values are exactly what
  // open a client site's CAPTCHA and never leave the server.
  const { data: keyRows } = await supabase.from("site_monitor_keys").select("domain");
  const keyedDomains = (keyRows ?? []).map((r) => r.domain as string);

  const submitTesting = {
    on: settingMap.get("SITE_CHECK_SUBMIT_FORMS") === "on",
    email: settingMap.get("SITE_CHECK_TEST_EMAIL") || null,
    // The legacy shared secret, kept only so a site set up before per-site
    // keys still reports accurately until it is rotated.
    hasSecret: Boolean((process.env.SITE_CHECK_FORM_SECRET || "").trim()),
    keyedDomains,
  };

  // The latest check for each watched site, so the list can say what happened
  // rather than only what is being watched.
  const watchedDomains = (watchlistResult.data ?? []).map((w) => w.domain as string);
  const { data: latest } = watchedDomains.length
    ? await supabase
        .from("site_checks")
        .select("domain, finding, last_checked_at, mx_ok, ns_ok, forms_ok")
        .in("domain", watchedDomains)
    : { data: [] };
  const latestBy = new Map((latest ?? []).map((r) => [r.domain as string, r]));

  const watched: WatchedSite[] = (watchlistResult.data ?? []).map((w) => {
    const l = latestBy.get(w.domain as string);
    const client = w.clients as { name?: string } | { name?: string }[] | null;
    return {
      domain: w.domain as string,
      label: (w.label as string) ?? null,
      active: w.active as boolean,
      forms: (w.forms as WatchedSite["forms"]) ?? null,
      created_at: w.created_at as string,
      client_name: Array.isArray(client) ? client[0]?.name ?? null : client?.name ?? null,
      last_finding: (l?.finding as string) ?? null,
      last_checked_at: (l?.last_checked_at as string) ?? null,
      mx_ok: (l?.mx_ok as boolean | null) ?? null,
      ns_ok: (l?.ns_ok as boolean | null) ?? null,
      forms_ok: (l?.forms_ok as boolean | null) ?? null,
    };
  });

  return (
    <>
      <PageHeader
        title="Client site health"
        description="The sites we watch, checked properly: nameservers, A record, mail, certificate and forms. This is client infrastructure rather than anything wrong with the Brain, which is why it does not sit in the Overview's attention list — but MIRA volunteers it when anyone asks about one of these clients."
      />

      {watchlistMissing ? <WatchlistPending /> : <Watchlist sites={watched} submitTesting={submitTesting} />}

      <Suggested candidates={(candidateRows ?? []) as Candidate[]} totalCandidates={candidateTotal ?? 0} />


      <Panel
        className="mt-4"
        title="Outstanding findings"
        count={total}
        description="Everything unacknowledged, including the 520 the old whole-database sweep left behind. Those rows are kept rather than deleted: 'we stopped looking at 2,179 sites' should be visible, not achieved by quietly dropping the evidence."
        actions={<SavedViews screen="site-health" />}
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
