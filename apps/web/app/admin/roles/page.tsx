import { supabaseService } from "@/lib/supabase";

export const dynamic = "force-dynamic";

/**
 * Roles — the matrix, so "who can see what" is one glance rather than seven
 * lookups.
 *
 * Read-only in Phase A. Editing lands with the People screen's write path in
 * the same phase; showing the shape first is worth more than a half-wired
 * form, because the shape is what has to be agreed.
 */
export default async function RolesPage() {
  const supabase = supabaseService();

  const [{ data: capabilities }, { data: roles }, { data: rc }, { data: ra }, { data: counts }] =
    await Promise.all([
      supabase.from("capabilities").select("key, label, description").order("sort_order"),
      supabase.from("roles").select("key, name, description, is_system, is_default").order("key"),
      supabase.from("role_capabilities").select("role_key, capability_key"),
      supabase.from("role_assistants").select("role_key, assistant_key"),
      supabase.from("employees").select("role_key"),
    ]);

  const has = new Set((rc ?? []).map((r) => `${r.role_key}|${r.capability_key}`));
  const assistantsByRole = new Map<string, string[]>();
  for (const r of ra ?? []) {
    assistantsByRole.set(r.role_key, [...(assistantsByRole.get(r.role_key) ?? []), r.assistant_key]);
  }
  const peopleByRole = new Map<string, number>();
  for (const e of counts ?? []) {
    if (e.role_key) peopleByRole.set(e.role_key, (peopleByRole.get(e.role_key) ?? 0) + 1);
  }

  const cell: React.CSSProperties = { padding: "8px 10px", borderTop: "1px solid #eee", fontSize: 13 };

  return (
    <>
      <h1 style={{ fontSize: 24, marginBottom: 4 }}>Roles</h1>
      <p style={{ color: "#666", marginTop: 0, fontSize: 14, maxWidth: 720, lineHeight: 1.6 }}>
        A role is a set of <strong>capabilities</strong> and the assistants they apply to. There
        are seven capabilities on purpose — few enough to hold in your head. When a new tool is
        added it joins an existing capability, so every role that already has it picks the tool up
        and nothing here needs revisiting.
      </p>

      <table style={{ borderCollapse: "collapse", marginTop: 24, fontSize: 13 }}>
        <thead>
          <tr>
            <th style={{ textAlign: "left", padding: "8px 14px 8px 0", fontSize: 12, color: "#666" }}>
              Role
            </th>
            {(capabilities ?? []).map((c) => (
              <th
                key={c.key}
                title={c.description ?? ""}
                style={{ padding: "8px 10px", fontSize: 12, color: "#666", fontWeight: 500 }}
              >
                {c.label}
              </th>
            ))}
            <th style={{ padding: "8px 10px", fontSize: 12, color: "#666" }}>Assistants</th>
            <th style={{ padding: "8px 10px", fontSize: 12, color: "#666" }}>People</th>
          </tr>
        </thead>
        <tbody>
          {(roles ?? []).map((role) => (
            <tr key={role.key}>
              <td style={{ ...cell, paddingLeft: 0, whiteSpace: "nowrap" }}>
                <strong>{role.name}</strong>
                {role.is_default && (
                  <span style={{ marginLeft: 6, fontSize: 11, color: "#0a7" }} title="New people get this automatically">
                    default
                  </span>
                )}
                {role.is_system && (
                  <span style={{ marginLeft: 6, fontSize: 11, color: "#999" }} title="Cannot be deleted">
                    system
                  </span>
                )}
                <div style={{ color: "#888", fontSize: 11, fontWeight: 400, maxWidth: 200 }}>
                  {role.description}
                </div>
              </td>
              {(capabilities ?? []).map((c) => (
                <td key={c.key} style={{ ...cell, textAlign: "center" }}>
                  {has.has(`${role.key}|${c.key}`) ? (
                    <span style={{ color: "#0a7" }}>✓</span>
                  ) : (
                    <span style={{ color: "#ddd" }}>·</span>
                  )}
                </td>
              ))}
              <td style={{ ...cell, textAlign: "center", color: "#666" }}>
                {(assistantsByRole.get(role.key) ?? []).join(", ") || "—"}
              </td>
              <td style={{ ...cell, textAlign: "center" }}>{peopleByRole.get(role.key) ?? 0}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <p style={{ marginTop: 24, fontSize: 12, color: "#888", maxWidth: 720, lineHeight: 1.6 }}>
        <strong>Suspended</strong> holds no capabilities — that is how someone is banned, using the
        same mechanism as everything else rather than a separate flag to remember.
      </p>
    </>
  );
}
