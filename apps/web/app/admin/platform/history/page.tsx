import Link from "next/link";
import { supabaseService } from "@/lib/supabase";
import { requireAdmin } from "@/lib/admin/guard";

export const dynamic = "force-dynamic";

/**
 * Everything that has ever happened to one record.
 *
 * Rupash, 2026-08-16: "when go inside can see what he has done etc etc."
 *
 * `audit_logs` has recorded this since the beginning — every sync, every role
 * change, every group approval, every prompt save, with who and when and the
 * before/after. Until now the only way to read it was the full log, filtered by
 * hand, which answers "what happened across the system" and not "what happened
 * to THIS person".
 *
 * Reached as /admin/platform/history?table=employees&id=<uuid>. Deliberately
 * one generic page rather than a history tab on each screen: the audit rows are
 * identical whatever they describe, and six copies of this would drift.
 *
 * IT SHOWS THE DIFF, NOT JUST THE EVENT. "Rupash updated this person" is nearly
 * useless six months later; "role_key: staff -> maintenance" is the thing
 * somebody actually needs. Only the fields that CHANGED are listed, because an
 * update that rewrites twelve columns and alters one should read as one change.
 */
export default async function RecordHistoryPage({
  searchParams,
}: {
  searchParams: Record<string, string | string[] | undefined>;
}) {
  // Guarded here as well as in the layout: a shared layout is not
  // re-rendered on client-side navigation, so a check that lives only
  // there stops running after the first load (§2.10.1.3).
  await requireAdmin();

  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const table = one(searchParams.table);
  const id = one(searchParams.id);

  if (!table || !id) {
    return (
      <>
        <h1 style={{ fontSize: 24, marginBottom: 4 }}>Record history</h1>
        <p style={{ color: "#666", fontSize: 14 }}>
          Open this from a record — it needs <code>?table=…&amp;id=…</code>. The whole log is at{" "}
          <Link href="/admin/platform/audit">Audit</Link>.
        </p>
      </>
    );
  }

  const supabase = supabaseService();
  const { data: entries, error } = await supabase
    .from("audit_logs")
    .select("id, actor_type, actor_id, action, before, after, metadata, created_at")
    .eq("entity_table", table)
    .eq("entity_id", id)
    .order("created_at", { ascending: false })
    .limit(200);

  // Name the record itself, so the page says who it is about rather than
  // showing a uuid. Only for the tables this is actually opened from.
  let subject = id;
  if (table === "employees") {
    const { data } = await supabase.from("employees").select("full_name, email").eq("id", id).maybeSingle();
    if (data) subject = `${data.full_name}${data.email ? ` · ${data.email}` : ""}`;
  } else if (table === "clients") {
    const { data } = await supabase.from("clients").select("name").eq("id", id).maybeSingle();
    if (data) subject = data.name;
  }

  // Resolve actor names in one query. An audit trail that says
  // "a1b2c3d4-… changed this" is a trail nobody can read.
  const actorIds = [...new Set((entries ?? []).map((e) => e.actor_id).filter((a) => a && a.includes("-")))];
  const { data: actors } = actorIds.length
    ? await supabase.from("employees").select("id, full_name").in("id", actorIds)
    : { data: [] };
  const actorName = Object.fromEntries((actors ?? []).map((a) => [a.id, a.full_name]));

  /** Only what actually changed between before and after. */
  function diff(before: unknown, after: unknown) {
    const b = (before ?? {}) as Record<string, unknown>;
    const a = (after ?? {}) as Record<string, unknown>;
    const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])];
    return keys
      .filter((k) => JSON.stringify(b[k]) !== JSON.stringify(a[k]))
      .map((k) => ({
        field: k,
        from: b[k] === undefined ? null : b[k],
        to: a[k] === undefined ? null : a[k],
      }));
  }

  const show = (v: unknown) =>
    v === null || v === undefined
      ? "—"
      : typeof v === "string"
        ? v.length > 80
          ? `${v.slice(0, 80)}…`
          : v || "(empty)"
        : JSON.stringify(v).slice(0, 80);

  const cell: React.CSSProperties = { padding: "10px 12px", borderTop: "1px solid #eee", fontSize: 13, verticalAlign: "top" };

  return (
    <>
      <h1 style={{ fontSize: 24, marginBottom: 4 }}>History</h1>
      <p style={{ color: "#666", marginTop: 0, fontSize: 14, maxWidth: 760, lineHeight: 1.6 }}>
        <strong>{subject}</strong> · <code>{table}</code>
      </p>

      {error && <p style={{ color: "#b00", fontSize: 13 }}>{error.message}</p>}

      {!entries?.length ? (
        <p style={{ fontSize: 13, color: "#666", marginTop: 20, maxWidth: 700, lineHeight: 1.7 }}>
          Nothing recorded against this record. That usually means it arrived with a sync and has not
          been touched by hand since — syncs write one audit row per run rather than one per row, so
          a record nobody has edited has no history of its own.
        </p>
      ) : (
        <table style={{ borderCollapse: "collapse", marginTop: 18, maxWidth: 960 }}>
          <tbody>
            {entries.map((e) => {
              const changes = diff(e.before, e.after);
              return (
                <tr key={e.id}>
                  <td style={{ ...cell, paddingLeft: 0, whiteSpace: "nowrap", color: "#888" }}>
                    {e.created_at.slice(0, 16).replace("T", " ")}
                  </td>
                  <td style={{ ...cell, whiteSpace: "nowrap" }}>
                    {actorName[e.actor_id ?? ""] ?? e.actor_id ?? "—"}
                    <div style={{ fontSize: 11, color: "#aaa" }}>{e.actor_type}</div>
                  </td>
                  <td style={{ ...cell, whiteSpace: "nowrap", color: e.action === "delete" ? "#b00" : "#111" }}>
                    {e.action}
                  </td>
                  <td style={cell}>
                    {changes.length === 0 ? (
                      <span style={{ color: "#aaa" }}>no field-level detail recorded</span>
                    ) : (
                      changes.map((c) => (
                        <div key={c.field} style={{ marginBottom: 3 }}>
                          <code style={{ color: "#666" }}>{c.field}</code>{" "}
                          <span style={{ color: "#b00" }}>{show(c.from)}</span>
                          {" → "}
                          <span style={{ color: "#0a7" }}>{show(c.to)}</span>
                        </div>
                      ))
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      <p style={{ marginTop: 30, fontSize: 12, color: "#888" }}>
        <Link href="/admin/platform/audit">The whole audit log</Link> · every write anything made,
        filterable by table, person and action.
      </p>
    </>
  );
}
