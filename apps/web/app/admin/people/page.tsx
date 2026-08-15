import { supabaseService } from "@/lib/supabase";
import { PeopleTable } from "./people-table";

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
export default async function PeoplePage() {
  const supabase = supabaseService();

  const [{ data: employees }, { data: roles }, { data: capabilities }, { data: adjustments }, { data: emails }] =
    await Promise.all([
      supabase
        .from("employees")
        .select("id, full_name, email, role_key, is_super_admin, active, lark_open_id, last_seen_at, question_count")
        .order("full_name"),
      supabase.from("roles").select("key, name").order("key"),
      supabase.from("capabilities").select("key, label").order("sort_order"),
      supabase.from("employee_adjustments").select("employee_id, capability_key, effect, channel_key"),
      supabase.from("employee_emails").select("employee_id, email, is_primary, source").order("is_primary", { ascending: false }),
    ]);

  // Resolve each person through the SAME database function the API uses, so
  // this screen cannot show something different from what MIRA enforces.
  const resolved: Record<string, string[]> = {};
  for (const e of employees ?? []) {
    const { data } = await supabase.rpc("employee_capabilities", {
      p_employee_id: e.id,
      p_channel_key: null,
    });
    resolved[e.id] = ((data ?? []) as { capability_key: string }[]).map((r) => r.capability_key);
  }

  return (
    <>
      <h1 style={{ fontSize: 24, marginBottom: 4 }}>People</h1>
      <p style={{ color: "#666", marginTop: 0, fontSize: 14, maxWidth: 760, lineHeight: 1.6 }}>
        Everyone who may use the Brain. <strong>Resolved</strong> is what the person actually gets —
        their role, plus any per-person grants, minus any denies. Deny always wins, so a role change
        never quietly hands back something you took away.
      </p>

      {(employees ?? []).length <= 2 && (
        <div
          style={{
            border: "1px solid #e0a800",
            background: "#fff9e6",
            borderRadius: 6,
            padding: "12px 16px",
            margin: "18px 0",
            fontSize: 13,
            lineHeight: 1.6,
          }}
        >
          The directory is nearly empty — only the seeded rows are here. The Lark user sync
          (Phase B) fills it. <strong>Do not switch on whitelist mode until it has run</strong>, or
          everyone except the super admin loses access.
        </div>
      )}

      <PeopleTable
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
