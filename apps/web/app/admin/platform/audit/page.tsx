import Link from "next/link";
import { supabaseService } from "@/lib/supabase";
import { AuditFilters } from "./audit-filters";
import { requireAdmin } from "@/lib/admin/guard";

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

  const cell: React.CSSProperties = { padding: "9px 12px", borderTop: "1px solid #eee", fontSize: 12, verticalAlign: "top" };
  const th: React.CSSProperties = { textAlign: "left", padding: "6px 12px", fontSize: 12, color: "#666", fontWeight: 500 };
  const total = count ?? 0;

  return (
    <>
      <h1 style={{ fontSize: 24, marginBottom: 4 }}>Audit log</h1>
      <p style={{ color: "#666", marginTop: 0, fontSize: 14, maxWidth: 780, lineHeight: 1.6 }}>
        Every write anything made — syncs, role changes, group approvals, prompt saves, model edits,
        knowledge edits. <strong>{total.toLocaleString()}</strong> entries.{" "}
        <Link href="/admin/platform">← back to Platform</Link>
      </p>

      <AuditFilters tables={tables} actors={actors} nameById={nameById} current={searchParams} />

      <table style={{ borderCollapse: "collapse", marginTop: 16, width: "100%" }}>
        <thead>
          <tr>{["When", "Who", "What", "Before → after"].map((h) => <th key={h} style={th}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {!rows?.length && (
            <tr>
              <td colSpan={4} style={{ padding: "24px 0", color: "#999", fontSize: 13 }}>
                Nothing matches those filters.
              </td>
            </tr>
          )}
          {(rows ?? []).map((r) => (
            <tr key={r.id}>
              <td style={{ ...cell, paddingLeft: 0, color: "#666", whiteSpace: "nowrap" }}>
                {r.created_at.slice(0, 19).replace("T", " ")}
              </td>
              <td style={{ ...cell, color: "#666" }}>
                {nameById[r.actor_id] ?? r.actor_id}
                <div style={{ color: "#aaa", fontSize: 11 }}>{r.actor_type}</div>
              </td>
              <td style={{ ...cell }}>
                <strong>{r.action}</strong> {r.entity_table}
                {r.entity_id && (
                  <div style={{ color: "#aaa", fontSize: 11, fontFamily: "ui-monospace, monospace" }}>
                    {String(r.entity_id).slice(0, 40)}
                  </div>
                )}
              </td>
              <td style={{ ...cell, color: "#777", fontFamily: "ui-monospace, monospace", maxWidth: 520, overflowWrap: "anywhere" }}>
                {r.before != null && (
                  <div style={{ color: "#b55" }}>− {JSON.stringify(r.before).slice(0, 400)}</div>
                )}
                {r.after != null && (
                  <div style={{ color: "#075" }}>+ {JSON.stringify(r.after).slice(0, 400)}</div>
                )}
                {r.before == null && r.after == null && r.metadata != null && (
                  <div>{JSON.stringify(r.metadata).slice(0, 400)}</div>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div style={{ display: "flex", gap: 12, marginTop: 18, fontSize: 13, alignItems: "center" }}>
        {page > 0 && (
          <Link href={{ pathname: "/admin/platform/audit", query: { ...searchParams, page: page - 1 } }}>
            ← newer
          </Link>
        )}
        <span style={{ color: "#888" }}>
          {total ? `${page * PAGE_SIZE + 1}–${Math.min((page + 1) * PAGE_SIZE, total)} of ${total}` : ""}
        </span>
        {(page + 1) * PAGE_SIZE < total && (
          <Link href={{ pathname: "/admin/platform/audit", query: { ...searchParams, page: page + 1 } }}>
            older →
          </Link>
        )}
      </div>
    </>
  );
}
