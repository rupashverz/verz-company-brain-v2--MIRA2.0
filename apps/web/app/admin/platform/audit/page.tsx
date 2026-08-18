import Link from "next/link";
import { Panel } from "@/components/ui/panel";
import { supabaseService } from "@/lib/supabase";
import { AuditFilters } from "./audit-filters";
import { requireAdmin } from "@/lib/admin/guard";
import { PageHeader } from "@/components/ui/section";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { when } from "@/lib/ui";

export const dynamic = "force-dynamic";

/**
 * The audit log, filterable.
 *
 * Platform shows the last twenty rows, which was right when there were
 * eighty-five. Every sync, role change, prompt save, model edit, group
 * approval and knowledge edit now writes here, so a preview stopped being able
 * to answer the questions the log exists for:
 *
 *   who changed this person's role, and when
 *   what did that SOP say before somebody edited it
 *   what has this sync actually been doing
 *
 * FILTERING IS SERVER-SIDE, via searchParams rather than in the browser.
 * Loading every row to filter it client-side works at a few hundred and stops
 * working exactly when the log becomes worth reading.
 *
 * `before` and `after` are rendered in full. They are frequently the only
 * surviving copy of what something used to be — knowledge edits keep the whole
 * previous document there, because there is no version table for SOPs yet.
 */
export default async function AuditPage({
  searchParams,
}: {
  searchParams: { table?: string; actor?: string; action?: string; page?: string };
}) {
  // Guarded here as well as in the layout: a shared layout is not
  // re-rendered on client-side navigation, so a check that lives only
  // there stops running after the first load (§2.10.1.3).
  await requireAdmin();

  const supabase = supabaseService();
  const PAGE_SIZE = 60;
  const page = Math.max(0, Number(searchParams.page ?? 0) || 0);

  let query = supabase
    .from("audit_logs")
    .select("id, actor_type, actor_id, entity_table, entity_id, action, before, after, metadata, created_at", {
      count: "exact",
    })
    .order("created_at", { ascending: false })
    .range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1);

  if (searchParams.table) query = query.eq("entity_table", searchParams.table);
  if (searchParams.action) query = query.eq("action", searchParams.action);
  if (searchParams.actor) query = query.ilike("actor_id", `%${searchParams.actor}%`);

  const { data: rows, count } = await query;

  // Distinct tables for the filter, from a wide-but-bounded sample. A DISTINCT
  // over the whole log would grow with it for a dropdown that never has more
  // than a dozen entries.
  const { data: sample } = await supabase
    .from("audit_logs")
    .select("entity_table, actor_id")
    .order("created_at", { ascending: false })
    .limit(2000);
  const tables = [...new Set((sample ?? []).map((r) => r.entity_table).filter(Boolean))].sort();
  const actors = [...new Set((sample ?? []).map((r) => r.actor_id).filter(Boolean))].sort();

  // Resolve employee actors to names. Machine actors are already the script
  // filename, which is more readable than any id would be.
  const employeeIds = actors.filter((a) => /^[0-9a-f-]{36}$/.test(a));
  const { data: people } = employeeIds.length
    ? await supabase.from("employees").select("id, full_name").in("id", employeeIds)
    : { data: [] };
  const nameById = Object.fromEntries((people ?? []).map((p) => [p.id, p.full_name]));

  const total = count ?? 0;

  return (
    <>
      <PageHeader
        title="Audit log"
        description={
          <>
            Every write anything made: syncs, role changes, group approvals, prompt saves, model
            edits, knowledge edits. <strong className="text-foreground">{total.toLocaleString()}</strong>{" "}
            entries, and none of them can be altered or removed — the table is append-only at the
            database (migration 0060).
          </>
        }
        actions={
          <Link href="/admin/platform" className="text-xs text-brand hover:underline">
            ← Platform
          </Link>
        }
      />

      <Panel
        title="Entries"
        count={total.toLocaleString()}
        description="Append-only since migration 0060: these rows cannot be edited or removed, by the database rather than by convention."
        toolbar={
          <AuditFilters tables={tables} actors={actors} nameById={nameById} current={searchParams} />
        }
      >
        <TableWrap flush>
        <Table>
          <THead>
            <tr>
              {["When", "Who", "What", "Before → after"].map((h) => (
                <TH key={h}>{h}</TH>
              ))}
            </tr>
          </THead>
          <TBody>
            {!rows?.length && (
              <tr>
                <TD colSpan={4} className="py-8 text-center text-muted-foreground">
                  Nothing matches those filters.
                </TD>
              </tr>
            )}
            {(rows ?? []).map((r) => (
              <TR key={r.id}>
                <TD className="whitespace-nowrap text-xs text-muted-foreground tabular">
                  {when(r.created_at, { seconds: true })}
                </TD>
                <TD className="text-xs">
                  {nameById[r.actor_id] ?? r.actor_id}
                  <div className="text-[11px] text-muted-foreground">{r.actor_type}</div>
                </TD>
                <TD className="text-xs">
                  <span className="font-medium">{r.action}</span> {r.entity_table}
                  {r.entity_id && (
                    <div className="font-mono text-[11px] text-muted-foreground/70">
                      {String(r.entity_id).slice(0, 40)}
                    </div>
                  )}
                </TD>
                {/* The diff keeps its red/green, and here that is not
                    colour-alone: the − and + carry the same information, which
                    is the convention every diff in the world already uses. */}
                <TD className="max-w-[520px] break-words font-mono text-[11px]">
                  {r.before != null && (
                    <div className="text-danger">− {JSON.stringify(r.before).slice(0, 400)}</div>
                  )}
                  {r.after != null && (
                    <div className="text-success">+ {JSON.stringify(r.after).slice(0, 400)}</div>
                  )}
                  {r.before == null && r.after == null && r.metadata != null && (
                    <div className="text-muted-foreground">
                      {JSON.stringify(r.metadata).slice(0, 400)}
                    </div>
                  )}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
        </TableWrap>
      </Panel>

      <nav className="mt-3 flex items-center gap-3 text-xs" aria-label="Pagination">
        {page > 0 ? (
          <Link
            href={{ pathname: "/admin/platform/audit", query: { ...searchParams, page: page - 1 } }}
            className="rounded-md border px-2 py-1 hover:bg-muted"
          >
            ← Newer
          </Link>
        ) : (
          <span className="rounded-md border px-2 py-1 opacity-40">← Newer</span>
        )}
        <span className="text-muted-foreground tabular">
          {total ? `${page * PAGE_SIZE + 1}–${Math.min((page + 1) * PAGE_SIZE, total)} of ${total}` : ""}
        </span>
        {(page + 1) * PAGE_SIZE < total ? (
          <Link
            href={{ pathname: "/admin/platform/audit", query: { ...searchParams, page: page + 1 } }}
            className="rounded-md border px-2 py-1 hover:bg-muted"
          >
            Older →
          </Link>
        ) : (
          <span className="rounded-md border px-2 py-1 opacity-40">Older →</span>
        )}
      </nav>
    </>
  );
}
