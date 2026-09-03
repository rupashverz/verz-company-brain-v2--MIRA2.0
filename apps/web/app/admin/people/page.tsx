import { AlertTriangle } from "lucide-react";
import { supabaseService } from "@/lib/supabase";
import { PeopleTable } from "./people-table";
import { requireAdmin } from "@/lib/admin/guard";
import { PageHeader } from "@/components/ui/section";
import { readListState } from "@/lib/admin/list-controls";

export const dynamic = "force-dynamic";

/**
 * People — the directory, each person's role, and what that actually resolves
 * to for them.
 *
 * The resolved column matters more than the role column. A role is what you
 * assigned; capabilities are what the person actually gets once their
 * adjustments are applied. Showing only the role is how someone ends up
 * surprised that a deny they set months ago is still in force.
 */
export default async function PeoplePage({
  searchParams,
}: {
  searchParams: Record<string, string | string[] | undefined>;
}) {
  // Guarded here as well as in the layout: a shared layout is not
  // re-rendered on client-side navigation, so a check that lives only
  // there stops running after the first load (§2.10.1.3).
  await requireAdmin();

  // ── R37: SEARCH, FILTERS, SORT AND PAGE LIVE IN THE URL ─────────────────
  //
  // People was the last of the seven list screens still holding these in React
  // state. That is why saved views (§2.12.20) deliberately skipped it: a saved
  // view of People would have opened the UNFILTERED list, which reads as the
  // saved view being broken rather than as a parameter that was never in the
  // link to begin with.
  //
  // `readListState` is the same reader the other six use, so the URL contract
  // is identical rather than merely similar — one definition of what `q`,
  // `sort`, `dir`, `page` and `per` mean, not a seventh that drifts.
  //
  // `role` and `status` are this page's OWN params and travel as `extra`
  // through every control. Without that, paging or sorting would silently drop
  // the active filter and return the full list — the failure `listHref`'s own
  // comment records from when `ListFilters` first shipped.
  const state = readListState(searchParams, { sort: "name" });
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const roleFilter = one(searchParams.role);
  const statusFilter = one(searchParams.status);

  const supabase = supabaseService();

  const [{ data: employees }, { data: roles }, { data: capabilities }, { data: adjustments }, { data: emails }] =
    await Promise.all([
      supabase
        .from("employees")
        .select("id, full_name, email, role_key, is_super_admin, active, lark_open_id, last_seen_at, question_count, active_locked, active_note, active_changed_at, created_at, updated_at")
        .order("full_name"),
      supabase.from("roles").select("key, name").order("key"),
      supabase.from("capabilities").select("key, label").order("sort_order"),
      supabase.from("employee_adjustments").select("employee_id, capability_key, effect, channel_key"),
      supabase.from("employee_emails").select("employee_id, email, is_primary, source").order("is_primary", { ascending: false }),
    ]);

  // Resolve everyone through the SAME database function the API enforces with,
  // so this screen cannot reassure somebody about access they do not have.
  //
  // ONE call, not one per person. This was a loop awaiting an RPC per employee,
  // which was invisible at 1 row and 126 sequential round trips at 126 —
  // see migration 0037 for why the fix belongs in SQL rather than Promise.all.
  const { data: allCaps } = await supabase.rpc("all_employee_capabilities", {
    p_channel_key: null,
  });
  const resolved: Record<string, string[]> = {};
  for (const row of (allCaps ?? []) as { employee_id: string; capability_key: string }[]) {
    (resolved[row.employee_id] ??= []).push(row.capability_key);
  }

  return (
    <>
      <PageHeader
        title="People"
        description={
          <>
            Everyone who may use the Brain. <strong className="text-foreground">Resolved</strong> is
            what the person actually gets: their role, plus any per-person grants, minus any denies.
            Deny always wins, so a role change never quietly hands back something you took away.
          </>
        }
      />

      {(employees ?? []).length <= 2 && (
        <div className="mb-4 flex items-start gap-2 rounded-lg border border-warning/40 bg-warning-muted px-3 py-2.5 text-[13px] leading-relaxed">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning-foreground" />
          <span>
            The directory is nearly empty — only the seeded rows are here. The Lark user sync (Phase
            B) fills it. <strong>Do not switch on whitelist mode until it has run</strong>, or
            everyone except the super admin loses access.
          </span>
        </div>
      )}

      <PeopleTable
        state={state}
        roleFilter={roleFilter}
        statusFilter={statusFilter}
        employees={employees ?? []}
        roles={roles ?? []}
        capabilities={capabilities ?? []}
        adjustments={adjustments ?? []}
        emails={emails ?? []}
        resolved={resolved}
      />
    </>
  );
}
