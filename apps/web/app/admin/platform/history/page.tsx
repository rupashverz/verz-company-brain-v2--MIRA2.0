import Link from "next/link";
import { supabaseService } from "@/lib/supabase";
import { PageHeader, EmptyState } from "@/components/ui/section";
import { Badge } from "@/components/ui/badge";
import { TableWrap, Table, TBody, TR, TD } from "@/components/ui/table";
import { when } from "@/lib/ui";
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
      // The no-arguments branch is a real state somebody reaches by opening this
      // page from the nav rather than from a record, and it was the one header on
      // the console still hand-styled — 24px where every other page is xl/display.
      <>
        <PageHeader
          title="Record history"
          description="Open this from a record — it needs a table and an id."
        />
        <EmptyState
          title="No record chosen"
          description={
            <>
              This page shows one record’s history and needs <code>?table=…&amp;id=…</code>. Open it
              from a person, a role or a model. The whole log is at{" "}
              <Link href="/admin/platform/audit" className="text-brand hover:underline">
                Audit
              </Link>
              .
            </>
          }
        />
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

  return (
    <>
      <PageHeader
        title="History"
        description={
          <>
            <strong className="text-foreground">{subject}</strong> ·{" "}
            <code className="rounded bg-muted px-1 py-0.5 text-xs">{table}</code>
          </>
        }
        actions={
          <Link href="/admin/platform/audit" className="text-xs text-brand hover:underline">
            Whole audit log →
          </Link>
        }
      />

      {error && (
        <p className="rounded-lg border border-danger/30 bg-danger-muted px-3 py-2 text-[13px] text-danger">
          {error.message}
        </p>
      )}

      {!entries?.length ? (
        <EmptyState
          title="Nothing recorded against this record"
          description="That usually means it arrived with a sync and has not been touched by hand since. Syncs write one audit row per run rather than one per row, so a record nobody has edited has no history of its own."
        />
      ) : (
        <TableWrap className="max-w-5xl">
          <Table>
            <TBody>
              {entries.map((e) => {
                const changes = diff(e.before, e.after);
                return (
                  <TR key={e.id}>
                    <TD className="whitespace-nowrap text-xs text-muted-foreground tabular">
                      {when(e.created_at)}
                    </TD>
                    <TD className="whitespace-nowrap">
                      {actorName[e.actor_id ?? ""] ?? e.actor_id ?? "—"}
                      <div className="text-[11px] text-muted-foreground">{e.actor_type}</div>
                    </TD>
                    <TD className="whitespace-nowrap">
                      {e.action === "delete" ? (
                        <Badge tone="danger">delete</Badge>
                      ) : (
                        <Badge dot={false}>{e.action}</Badge>
                      )}
                    </TD>
                    <TD>
                      {changes.length === 0 ? (
                        <span className="text-muted-foreground">no field-level detail recorded</span>
                      ) : (
                        changes.map((c) => (
                          <div key={c.field} className="mb-0.5">
                            <code className="text-xs text-muted-foreground">{c.field}</code>{" "}
                            <span className="text-danger">{show(c.from)}</span>
                            {" → "}
                            <span className="text-success">{show(c.to)}</span>
                          </div>
                        ))
                      )}
                    </TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        </TableWrap>
      )}
    </>
  );
}
