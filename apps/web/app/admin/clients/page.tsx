import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { supabaseService } from "@/lib/supabase";
import { requireAdmin } from "@/lib/admin/guard";
import { matchClientIds } from "@/lib/admin/search";
import { ExportView } from "@/components/admin/export-view";
import { SavedViews } from "@/components/admin/saved-views";
import { readListState, ListSearch, ListFilters, SortableTh, Pager } from "@/lib/admin/list-controls";
import { PageHeader } from "@/components/ui/section";
import { Panel } from "@/components/ui/panel";
import { Badge } from "@/components/ui/badge";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { whenDate } from "@/lib/ui";

export const dynamic = "force-dynamic";

/**
 * Clients — the record this entire system is about, and until now the only one
 * with no screen. Roadmap §2.11.3.2.
 *
 * The console could list assistants, models, roles, documents, questions,
 * refusals and audit rows, and could not open a client. Everything here
 * measured the machine; the subject of the database was reachable only by
 * asking MIRA about it.
 *
 * SEARCH GOES THROUGH THE SAME NORMALISATION AS EVERYTHING ELSE. `clients` has
 * a generated `name_searchable` column (0057) built by the `searchable_name()`
 * FUNCTION — the two names are crossed, and crossing them is what broke this
 * screen's search until 2026-08-21 — and
 * the query runs the needle through the same shape — lower-cased with spaces
 * and punctuation removed — so "CareCorner", "Care Corner" and "care-corner"
 * all find the same client. Matching the raw name instead is exactly the bug
 * 0057 exists to fix, and rebuilding it here would mean the console and MIRA
 * disagreeing about whether a client exists.
 *
 * Domains are searched too, because a company name is frequently its domain
 * with the spaces taken out, and staff look clients up by the site far more
 * often than by the registered name.
 */
export default async function ClientsPage({
  searchParams,
}: {
  searchParams: Record<string, string | string[] | undefined>;
}) {
  await requireAdmin();

  const supabase = supabaseService();
  const state = readListState(searchParams, { perPage: 50 });

  // THE SEARCH ITSELF LIVES IN lib/admin/search.ts, and this screen calls it
  // rather than owning it. It was inline here, and the ⌘K palette was given a
  // copy that had been "extracted" — which meant two implementations for a day,
  // exactly the failure the extraction was supposed to prevent. Both call this
  // now, so a fix to how a client is found reaches the search box and the
  // palette in the same edit.
  const matchedIds = await matchClientIds(state.q);

  const lifecycle = typeof searchParams.lifecycle === "string" ? searchParams.lifecycle : "";
  const website = typeof searchParams.website === "string" ? searchParams.website : "";
  const group = typeof searchParams.group === "string" ? searchParams.group : "";

  /**
   * FILTERING HAPPENS ON `v_client_rollup` (0071), THE LIST IS HYDRATED AFTER.
   *
   * "Has a live contract" and "has no website" are not expressible against
   * `clients`: the first needs the same date arithmetic v_website_status
   * already owns, and computing it here would be a second definition of live
   * that agrees with the first only until one is edited. The second is a NOT
   * EXISTS over a to-many, which a PostgREST embed cannot say at all — the page
   * would have to pull every website id and pass thousands back in an `.in()`.
   *
   * So the view decides WHICH clients and in what order, and only the visible
   * page (50 rows) is then read back from `clients` for its domains. One extra
   * round trip, bounded by page size rather than by table size.
   */
  let idQuery = supabase
    .from("v_client_rollup")
    .select("client_id, lifecycle, next_expiry, days_until_expiry", { count: "exact" })
    ;

  // Allowlisted, and applied in the DATABASE rather than by sortRows in memory:
  // this list pages server-side over 3,493 rows, so an in-memory sort would
  // reorder the visible 50 and present that as the sorted list.
  const SORTABLE: Record<string, string> = {
    name: "name",
    lifecycle: "lifecycle_rank",
    days_until_expiry: "days_until_expiry",
    websites: "websites",
  };
  const sortCol = state.sort ? SORTABLE[state.sort] : null;
  if (sortCol) {
    idQuery = idQuery.order(sortCol, { ascending: state.dir === "asc", nullsFirst: false });
  } else {
    // "Order them those who has active services": live contract, then live
    // infrastructure, then nothing-dated, then wholly lapsed — and within a
    // band, whatever needs attention soonest.
    idQuery = idQuery
      .order("lifecycle_rank", { ascending: true })
      .order("days_until_expiry", { ascending: true, nullsFirst: false })
      .order("name", { ascending: true });
  }
  if (lifecycle) idQuery = idQuery.eq("lifecycle", lifecycle);
  if (website === "with") idQuery = idQuery.gt("websites", 0);
  if (website === "without") idQuery = idQuery.eq("websites", 0);
  if (group === "in") idQuery = idQuery.eq("in_group", true);

  if (matchedIds) {
    // An empty match list must return nothing rather than everything, which is
    // what `.in()` with an empty array would do in some clients — so it is
    // short-circuited explicitly.
    if (matchedIds.length === 0) {
      return <ClientsShell state={state} total={0} rows={[]} exportIds={[]} filters={{ lifecycle, website, group }} />;
    }
    idQuery = idQuery.in("client_id", matchedIds.slice(0, 1000));
  }

  const { data: pageIds, count, error: idError } = await idQuery.range(
    (state.page - 1) * state.perPage,
    state.page * state.perPage - 1
  );
  if (idError) throw new Error(idError.message);

  const orderedIds = (pageIds ?? []).map((r) => r.client_id);
  const { data: hydrated } = orderedIds.length
    ? await supabase.from("clients").select("id, name, status, created_at, websites(domain)").in("id", orderedIds)
    : { data: [] };
  // `.in()` does not preserve the order it was given, and the view's ordering
  // is the whole point of asking it first.
  const byId = new Map((hydrated ?? []).map((c) => [c.id, c]));
  // The rollup's own lifecycle travels with each row, so the Status column
  // shows what is derived rather than the stored value that never updates.
  const rollupById = new Map((pageIds ?? []).map((r) => [r.client_id, r]));
  const rows = orderedIds
    .map((id) => {
      const base = byId.get(id);
      if (!base) return null;
      const roll = rollupById.get(id);
      return { ...base, lifecycle: roll?.lifecycle ?? null, days_until_expiry: roll?.days_until_expiry ?? null };
    })
    .filter(Boolean) as Row[];

  // The ids the SEARCH matched, passed straight through. The export sends
  // these rather than re-running the filter server-side, so the file cannot
  // disagree with the list — see components/admin/export-view.tsx.
  return (
    <ClientsShell
      state={state}
      total={count ?? 0}
      rows={rows ?? []}
      exportIds={matchedIds}
      filters={{ lifecycle, website, group }}
    />
  );
}

const LIFECYCLE_LABEL: Record<string, string> = {
  maintained: "Maintained",
  infrastructure: "Infrastructure only",
  lapsed: "Lapsed",
  no_dated_records: "No dated records",
};
const LIFECYCLE_TONE: Record<string, "success" | "brand" | "warning" | "neutral"> = {
  maintained: "success",
  infrastructure: "brand",
  lapsed: "warning",
  no_dated_records: "neutral",
};

type Row = {
  id: string;
  name: string | null;
  /**
   * The stored column, kept on the type because the export and other callers
   * still read it. NOT shown on this screen: it says 'active' for a client
   * whose last contract lapsed years ago, because the syncs set it once at
   * creation and nothing revisits it. `lifecycle` below is the honest answer.
   */
  status: string | null;
  created_at: string | null;
  websites: { domain: string | null }[] | null;
  /** From v_client_rollup, derived on read — cannot go stale. */
  lifecycle?: string | null;
  days_until_expiry?: number | null;
};

function ClientsShell({
  state,
  total,
  rows,
  exportIds,
  filters,
}: {
  state: ReturnType<typeof readListState>;
  total: number;
  rows: Row[];
  /**
   * Every client the current search matched — not the visible page. Null when
   * nothing is being searched for, which is when "export what I am looking at"
   * means the whole table and the paginated whole-table export on Platform is
   * the right tool.
   */
  exportIds: string[] | null;
  filters: { lifecycle: string; website: string; group: string };
}) {
  return (
    <>
      <PageHeader
        title="Clients"
        description="Every company the Brain knows about, from Laravel, Lark and Freshdesk combined. Read-only for now: these records are owned by the source systems and nothing here writes back to them."
      />

      <Panel
        title="Clients"
        count={total.toLocaleString()}
        description="Search matches the normalised name, the website domain and contacts' mail domain, so CareCorner, carecorner.org.sg and snm.org.sg all find the right company."
        actions={
          <div className="flex items-center gap-2">
            <SavedViews screen="clients" />
            {exportIds && exportIds.length > 0 && <ExportView table="clients" ids={exportIds} />}
          </div>
        }
        toolbar={
          <div className="space-y-3">
            <ListSearch
              basePath="/admin/clients"
              state={state}
              placeholder="Search a company or a domain…"
              total={total}
              shown={rows.length}
              extra={filters}
            />
            <ListFilters
              basePath="/admin/clients"
              state={state}
              extra={filters}
              groups={[
                {
                  // Same four words as the Websites screen, from the same view
                  // family, so a client and its sites are never described in two
                  // different vocabularies.
                  key: "lifecycle",
                  label: "Lifecycle",
                  options: [
                    { value: "maintained", label: "Maintained" },
                    { value: "infrastructure", label: "Infrastructure only" },
                    { value: "lapsed", label: "Lapsed" },
                    { value: "no_dated_records", label: "No dated records" },
                  ],
                },
                {
                  key: "website",
                  label: "Website",
                  options: [
                    { value: "with", label: "Has one" },
                    { value: "without", label: "None" },
                  ],
                },
                {
                  // Sister companies and departments held as separate rows on
                  // purpose (ESR, NUS, Kumon, Terumo, Verz). Worth a filter
                  // because "why are there four ESRs" is otherwise a puzzle
                  // rather than a documented decision.
                  key: "group",
                  label: "Group",
                  options: [{ value: "in", label: "Part of a group" }],
                },
              ]}
            />
          </div>
        }
      >
        <TableWrap flush>
          <Table>
            <THead>
              <tr>
                <SortableTh label="Client" field="name" basePath="/admin/clients" state={state} extra={filters} />
                <SortableTh label="Domains" field="websites" basePath="/admin/clients" state={state} extra={filters} />
                <SortableTh label="Lifecycle" field="lifecycle" basePath="/admin/clients" state={state} extra={filters} />
                <TH>Added</TH>
                <TH />
              </tr>
            </THead>
            <TBody>
              {!rows.length && (
                <tr>
                  <TD colSpan={5} className="py-8 text-center text-muted-foreground">
                    Nothing matches that.
                  </TD>
                </tr>
              )}
              {rows.map((c) => {
                const domains = (c.websites ?? []).map((w) => w.domain).filter(Boolean) as string[];
                return (
                  <TR key={c.id}>
                    <TD>
                      <Link
                        href={`/admin/clients/${c.id}`}
                        className="font-medium text-brand hover:underline"
                      >
                        {c.name ?? "(unnamed)"}
                      </Link>
                    </TD>
                    <TD className="text-xs text-muted-foreground">
                      {domains.length ? (
                        <>
                          {domains.slice(0, 2).join(", ")}
                          {domains.length > 2 && (
                            <span className="text-muted-foreground/70"> +{domains.length - 2}</span>
                          )}
                        </>
                      ) : (
                        <span className="text-muted-foreground/60">none</span>
                      )}
                    </TD>
                    {/*
                      THE DERIVED LIFECYCLE, NOT `clients.status`.
                      Rupash, 2026-08-18: "even though your system says ACTIVE
                      but are not having active services/maintenance plan or
                      domain hosting etc... the status in your backend shouldn't
                      be active for those as they are not active anymore."
                      He is right, and the column was meaningless: the syncs
                      write 'active' once at creation and nothing ever revisits
                      it, so it says active for a client whose last contract
                      lapsed in 2019. This reads v_client_rollup instead, which
                      derives the answer from live plans and service lines on
                      every read and therefore cannot go stale.
                    */}
                    <TD>
                      <Badge tone={LIFECYCLE_TONE[c.lifecycle ?? "no_dated_records"] ?? "neutral"}>
                        {LIFECYCLE_LABEL[c.lifecycle ?? "no_dated_records"] ?? c.lifecycle}
                      </Badge>
                      {c.days_until_expiry !== null && c.days_until_expiry !== undefined ? (
                        <div className="mt-0.5 text-xs text-muted-foreground">
                          {c.days_until_expiry === 0
                            ? "renews today"
                            : `${c.days_until_expiry}d to next renewal`}
                        </div>
                      ) : null}
                    </TD>
                    <TD className="whitespace-nowrap text-xs text-muted-foreground tabular">
                      {whenDate(c.created_at)}
                    </TD>
                    <TD>
                      <Link
                        href={`/admin/clients/${c.id}`}
                        className="inline-flex items-center gap-1 whitespace-nowrap text-xs text-brand hover:underline"
                      >
                        Open <ArrowRight className="size-3" />
                      </Link>
                    </TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        </TableWrap>
      </Panel>

      <Pager basePath="/admin/clients" state={state} total={total} extra={filters} />
    </>
  );
}
