import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { supabaseService } from "@/lib/supabase";
import { requireAdmin } from "@/lib/admin/guard";
import { readListState, ListSearch, Pager } from "@/lib/admin/list-controls";
import { PageHeader } from "@/components/ui/section";
import { Panel } from "@/components/ui/panel";
import { Badge } from "@/components/ui/badge";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";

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
 * a generated `searchable_name` column (0057) built by `searchable_name()`, and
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

  // The same normalisation the generated column uses.
  const needle = state.q.toLowerCase().replace(/[^a-z0-9]/g, "");

  let matchedIds: string[] | null = null;
  if (needle) {
    // Two lookups rather than one `or` across an embedded table: PostgREST
    // cannot filter a parent by a child's column inside `or`, and pretending
    // otherwise returns everything while looking like it searched.
    const [{ data: byName }, { data: byDomain }] = await Promise.all([
      supabase.from("clients").select("id").ilike("searchable_name", `%${needle}%`).limit(500),
      supabase.from("websites").select("client_id").ilike("domain", `%${needle}%`).limit(500),
    ]);
    matchedIds = [
      ...new Set([
        ...(byName ?? []).map((r) => r.id as string),
        ...(byDomain ?? []).map((r) => r.client_id as string).filter(Boolean),
      ]),
    ];
  }

  let query = supabase
    .from("clients")
    .select("id, name, status, created_at, websites(domain)", { count: "exact" })
    .order("name");

  if (matchedIds) {
    // An empty match list must return nothing rather than everything, which is
    // what `.in()` with an empty array would do in some clients — so it is
    // short-circuited explicitly.
    if (matchedIds.length === 0) {
      return (
        <ClientsShell state={state} total={0} rows={[]} />
      );
    }
    query = query.in("id", matchedIds.slice(0, 1000));
  }

  const { data: rows, count } = await query.range(
    (state.page - 1) * state.perPage,
    state.page * state.perPage - 1
  );

  return <ClientsShell state={state} total={count ?? 0} rows={rows ?? []} />;
}

type Row = {
  id: string;
  name: string | null;
  status: string | null;
  created_at: string | null;
  websites: { domain: string | null }[] | null;
};

function ClientsShell({
  state,
  total,
  rows,
}: {
  state: ReturnType<typeof readListState>;
  total: number;
  rows: Row[];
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
        description="Search matches the normalised name and the domain, so CareCorner, Care Corner and carecorner.org.sg all find the same company."
        toolbar={
          <ListSearch
            basePath="/admin/clients"
            state={state}
            placeholder="Search a company or a domain…"
            total={total}
            shown={rows.length}
          />
        }
      >
        <TableWrap flush>
          <Table>
            <THead>
              <tr>
                {["Client", "Domains", "Status", "Added", ""].map((h, i) => (
                  <TH key={i}>{h}</TH>
                ))}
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
                    <TD>
                      {c.status ? (
                        <Badge tone={c.status === "active" ? "success" : "neutral"}>{c.status}</Badge>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TD>
                    <TD className="whitespace-nowrap text-xs text-muted-foreground tabular">
                      {c.created_at?.slice(0, 10) ?? "—"}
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

      <Pager basePath="/admin/clients" state={state} total={total} />
    </>
  );
}
