import Link from "next/link";
import { Panel } from "@/components/ui/panel";
import { supabaseService } from "@/lib/supabase";
import { AuditFilters } from "./audit-filters";
import { requireAdmin } from "@/lib/admin/guard";
import { PageHeader } from "@/components/ui/section";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { ListSearch } from "@/lib/admin/list-controls";
import { ExportView } from "@/components/admin/export-view";
import { collectExportIds, EXPORT_CEILING } from "@/lib/admin/export-ids";
import { when, whenDate } from "@/lib/ui";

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
  searchParams: {
    table?: string;
    actor?: string;
    action?: string;
    page?: string;
    /** 2.11.2.2 — free text over `entity_id`. See the query below for what it does and does not reach. */
    q?: string;
    /** 2.11.2.4 — a date range, read as Singapore days. */
    from?: string;
    to?: string;
  };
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

  // ── 2.11.2.2 — SEARCH, over `entity_id` and nothing else, deliberately ────
  //
  // The three questions this page's own header names are already served by the
  // table/actor/action filters. The one it could not answer is the shape an
  // investigation actually starts from: **"what happened to THIS record"** —
  // you have a client id, a role key or an assistant key, and you want its
  // history. That is `entity_id`, so that is what this searches.
  //
  // IT DOES NOT SEARCH `before`/`after`. Those are jsonb, and PostgREST cannot
  // cast a column inside a filter, so `before::text ilike …` is not expressible
  // here. Searching them would need a generated text column or an RPC, and
  // neither earns its place until somebody actually needs to grep the contents
  // of a change rather than find the record it happened to. **Said plainly in
  // the placeholder** rather than left for a user to discover by getting no
  // hits — a search box that silently covers less than it appears to is worse
  // than none, which is the same reason `summariseToolResult`'s fallback names
  // itself instead of printing a plausible count.
  const q = (searchParams.q ?? "").trim();
  if (q) query = query.ilike("entity_id", `%${q}%`);

  // ── 2.11.2.4 — a date range, in SINGAPORE days ────────────────────────────
  //
  // `created_at` is timestamptz and Supabase's session is UTC, so a bare date
  // compared against it means a UTC day — and for eight hours every evening
  // that is yesterday to the person reading the screen. Migration 0025 already
  // fixed exactly this for the expiry views by pinning them to
  // Asia/Singapore; the same reasoning applies to a filter a person types a
  // date into. `to` is made inclusive of its whole day rather than resolving to
  // midnight, because "to the 30th" that excludes the 30th is a bug report
  // waiting to happen.
  const from = (searchParams.from ?? "").trim();
  const to = (searchParams.to ?? "").trim();
  const DATE = /^\d{4}-\d{2}-\d{2}$/;
  if (DATE.test(from)) query = query.gte("created_at", `${from}T00:00:00+08:00`);
  if (DATE.test(to)) query = query.lte("created_at", `${to}T23:59:59.999+08:00`);

  // `error` DESTRUCTURED, and not because this query is suspect. PostgREST
  // answers a bad column name with an ERROR and a null `data`, which reads as
  // "no rows" to anyone who does not look — the trap CLAUDE.md records costing
  // four separate bugs in one day. An audit page that silently renders empty is
  // the worst place in the console for it: nothing happened and nobody can tell
  // it apart from nothing being recorded.
  const { data: rows, count, error } = await query;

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

  /**
   * ── 2.5.3.3 — THE RETENTION POLICY, WHICH IS "KEEP EVERYTHING" ───────────
   *
   * Stated on the screen rather than implemented as a job, because the only
   * way to implement it would be to undo the property that makes this log
   * worth reading. Migration 0060 revokes UPDATE and DELETE from the SERVICE
   * ROLE itself — verified live, both refused with `permission denied for
   * table audit_logs` — so a retention job would mean granting DELETE back,
   * and a log somebody can prune cannot prove anything.
   *
   * The number is rendered rather than asserted so the assumption stays
   * visible. At the measured rate a year is around 150,000 rows, which is
   * nothing on this database; the trigger to revisit is that figure, not the
   * calendar. Growth is computed from the OLDEST row rather than from a
   * hardcoded start date, so the sentence stays true as the log ages.
   */
  const [{ count: everCount }, { data: oldestRow }] = await Promise.all([
    supabase.from("audit_logs").select("id", { count: "exact", head: true }),
    supabase.from("audit_logs").select("created_at").order("created_at", { ascending: true }).limit(1),
  ]);
  const oldest = oldestRow?.[0]?.created_at ?? null;
  const perDay =
    everCount && oldest
      ? Math.round(everCount / Math.max(1, (Date.now() - new Date(oldest).getTime()) / 86_400_000))
      : null;

  // ── 2.11.2.8 — EXPORT THE CURRENT FILTERED VIEW ──────────────────────────
  //
  // The rows the filters match, not the page being looked at — that is what
  // "export the current view" has to mean, or the button quietly exports 60 of
  // 6,220 and nobody can tell from the file.
  //
  // PAGED, NOT `.range(0, 4999)` — and this comment used to claim the
  // opposite. Measured before shipping: a single `.range()` returned exactly
  // 1,000 ids against a real 6,323, because PostgREST enforces its own
  // server-side `max-rows` that a wider range does not lift. The export would
  // have shipped a thousand rows **looking complete**. See
  // `lib/admin/export-ids.ts` for the measurement and why it is one helper.
  //
  // The filters are rebuilt here rather than shared with the query above: a
  // second query that drifted would export a different set from the one on
  // screen, which is worse than offering no button at all.
  const { ids: matchedIds, hitCeiling } = await collectExportIds(supabase, "audit_logs", (base) => {
    let x = base;
    if (searchParams.table) x = x.eq("entity_table", searchParams.table);
    if (searchParams.action) x = x.eq("action", searchParams.action);
    if (searchParams.actor) x = x.ilike("actor_id", `%${searchParams.actor}%`);
    if (q) x = x.ilike("entity_id", `%${q}%`);
    if (DATE.test(from)) x = x.gte("created_at", `${from}T00:00:00+08:00`);
    if (DATE.test(to)) x = x.lte("created_at", `${to}T23:59:59.999+08:00`);
    return x;
  });

  return (
    <>
      <PageHeader
        title="Audit log"
        description={
          <>
            Every write anything made: syncs, role changes, group approvals, prompt saves, model
            edits, knowledge edits. <strong className="text-foreground">{total.toLocaleString()}</strong>{" "}
            entries, and none of them can be altered or removed — the table is append-only at the
            database (migration 0060).{" "}
            {perDay != null && oldest ? (
              <>
                <strong className="text-foreground">Nothing is ever deleted</strong>, and that is the
                retention policy rather than a gap in one: {everCount?.toLocaleString()} rows since{" "}
                {whenDate(oldest)} is about {perDay.toLocaleString()} a day, so a year is well inside
                what this database carries without noticing. Pruning would mean granting DELETE back
                to the service role, and a log somebody can prune cannot prove anything.
              </>
            ) : null}
          </>
        }
        actions={
          <div className="flex items-center gap-3">
            {/* Through the AUDITED endpoint, never a second path out of the
                database — which was 2.11.2.8's actual requirement. Bulk export
                is the clearest exfiltration signal this system has, so it stays
                rate-limited, alerted and recorded, and an export of the audit
                log is itself an audit row. */}
            <ExportView
              table="audit_logs"
              ids={matchedIds}
              label="Export this view"
              disabledReason={
                hitCeiling
                  ? `${total.toLocaleString()} rows match, and export stops at ${EXPORT_CEILING.toLocaleString()}. Narrow it with a date range or a table filter first.`
                  : undefined
              }
            />
            <Link href="/admin/platform" className="text-xs text-brand hover:underline">
              ← Platform
            </Link>
          </div>
        }
      />

      {/* THE SHARED `ListSearch`, not a second search box.
          `lib/admin/list-controls.tsx` says its sorting and paging are done in
          memory because every list is "hundreds of rows at most" — and names
          the moment to revisit that: "if a list ever passes a few thousand
          rows". **This one is 6,220.** So the page keeps its own server-side
          paging and reuses only the FORM, which is all ListSearch is: a GET
          with an input named `q` plus hidden inputs. It emits no `page` or
          `per`, so it cannot collide with this page's own 0-based `page`.
          `extra` carries the active filters, without which searching would
          silently clear them — the exact failure that prop was added for. */}
      <ListSearch
        basePath="/admin/platform/audit"
        state={{ q, sort: null, dir: "asc", page: 1, perPage: PAGE_SIZE }}
        placeholder="Search by record id or key…"
        total={total}
        shown={rows?.length ?? 0}
        extra={{
          table: searchParams.table ?? "",
          actor: searchParams.actor ?? "",
          action: searchParams.action ?? "",
          from,
          to,
        }}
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
            {/* AN ERROR AND AN EMPTY RESULT ARE DIFFERENT FACTS, and on this
                page the difference matters more than anywhere else in the
                console: "nothing happened" and "we could not read what
                happened" look identical in a table and mean opposite things.
                Same rule as `result_rows` on tool traces, and as unrated
                feedback never being folded into neutral. */}
            {error && (
              <tr>
                <TD colSpan={4} className="py-8 text-center text-sm text-destructive">
                  The audit log could not be read: {error.message}. This is <strong>not</strong> the
                  same as nothing having been recorded — do not read this screen as an empty log.
                </TD>
              </tr>
            )}
            {!error && !rows?.length && (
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
