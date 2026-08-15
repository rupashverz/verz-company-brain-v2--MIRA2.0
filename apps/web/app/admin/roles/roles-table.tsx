"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * The Roles matrix, editable.
 *
 * Roles down, the seven capabilities across, so "who can see what" is one
 * glance. Click a cell to grant or remove; click "default" to change what a
 * new joiner gets. Nothing here needs a deploy, which is the point — the
 * seeded roles are a starting position and somebody has to be able to move
 * off it.
 */
export function RolesTable({
  roles,
  capabilities,
  roleCapabilities,
  assistantsByRole,
  peopleByRole,
}: {
  roles: { key: string; name: string; description: string | null; is_system: boolean; is_default: boolean }[];
  capabilities: { key: string; label: string; description: string | null }[];
  roleCapabilities: { role_key: string; capability_key: string }[];
  assistantsByRole: Record<string, string[]>;
  peopleByRole: Record<string, number>;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");

  const has = new Set(roleCapabilities.map((r) => `${r.role_key}|${r.capability_key}`));

  async function send(body: unknown) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/roles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const cell: React.CSSProperties = { padding: "8px 10px", borderTop: "1px solid #eee", fontSize: 13 };

  return (
    <>
      {error && <div style={{ color: "#b00", fontSize: 13, margin: "12px 0" }}>{error}</div>}

      <table style={{ borderCollapse: "collapse", marginTop: 24, fontSize: 13 }}>
        <thead>
          <tr>
            <th style={{ textAlign: "left", padding: "8px 14px 8px 0", fontSize: 12, color: "#666" }}>Role</th>
            {capabilities.map((c) => (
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
          {roles.map((role) => (
            <tr key={role.key}>
              <td style={{ ...cell, paddingLeft: 0, whiteSpace: "nowrap" }}>
                <strong>{role.name}</strong>
                {role.is_default ? (
                  <span style={{ marginLeft: 6, fontSize: 11, color: "#0a7" }} title="New people get this automatically">
                    default
                  </span>
                ) : (
                  role.key !== "suspended" && (
                    <button
                      disabled={busy}
                      onClick={() => send({ action: "set_default", roleKey: role.key })}
                      title="Make this what a new joiner gets"
                      style={{ marginLeft: 6, border: "none", background: "none", color: "#aaa", cursor: "pointer", fontSize: 11 }}
                    >
                      set default
                    </button>
                  )
                )}
                {role.is_system && (
                  <span style={{ marginLeft: 6, fontSize: 11, color: "#999" }} title="Cannot be deleted">
                    system
                  </span>
                )}
                <div style={{ color: "#888", fontSize: 11, fontWeight: 400, maxWidth: 210 }}>{role.description}</div>
                {!role.is_system && (
                  <div style={{ marginTop: 4, display: "flex", gap: 8 }}>
                    <button
                      disabled={busy}
                      onClick={() => {
                        const next = prompt(`Rename "${role.name}" to:`, role.name);
                        if (next && next.trim() && next.trim() !== role.name) {
                          send({ action: "rename_role", roleKey: role.key, name: next.trim() });
                        }
                      }}
                      title="Changes the display name only. The underlying key stays, because employees and assistants reference it."
                      style={{ border: "none", background: "none", color: "#aaa", cursor: "pointer", fontSize: 11, padding: 0 }}
                    >
                      rename
                    </button>
                    <button
                      disabled={busy}
                      onClick={() => {
                        const n = peopleByRole[role.key] ?? 0;
                        if (n > 0) {
                          setError(
                            `${n} ${n === 1 ? "person is" : "people are"} on "${role.name}". Move them to another role first — deleting it would leave them with no capabilities at all.`
                          );
                          return;
                        }
                        if (confirm(`Delete the role "${role.name}"?`)) {
                          send({ action: "delete_role", roleKey: role.key });
                        }
                      }}
                      style={{ border: "none", background: "none", color: "#c88", cursor: "pointer", fontSize: 11, padding: 0 }}
                    >
                      delete
                    </button>
                  </div>
                )}
              </td>

              {capabilities.map((c) => {
                const on = has.has(`${role.key}|${c.key}`);
                const locked = role.key === "super_admin";
                return (
                  <td key={c.key} style={{ ...cell, textAlign: "center" }}>
                    <button
                      disabled={busy || locked}
                      onClick={() => send({ action: "toggle_capability", roleKey: role.key, capabilityKey: c.key })}
                      title={
                        locked
                          ? "Super Admin always holds everything — that is what keeps the console reachable."
                          : on
                            ? `Remove ${c.label} from ${role.name}`
                            : `Give ${c.label} to ${role.name}`
                      }
                      style={{
                        border: "none",
                        background: "none",
                        cursor: locked ? "default" : "pointer",
                        color: on ? "#0a7" : "#ddd",
                        fontSize: 15,
                        padding: "0 6px",
                      }}
                    >
                      {on ? "✓" : "·"}
                    </button>
                  </td>
                );
              })}

              <td style={{ ...cell, textAlign: "center", color: "#666" }}>
                {(assistantsByRole[role.key] ?? []).join(", ") || "—"}
              </td>
              <td style={{ ...cell, textAlign: "center" }}>{peopleByRole[role.key] ?? 0}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {creating ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (newName.trim()) send({ action: "create_role", name: newName.trim() });
            setNewName("");
            setCreating(false);
          }}
          style={{ marginTop: 18, display: "flex", gap: 8, alignItems: "center" }}
        >
          <input
            autoFocus
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Role name, e.g. Renewals Team"
            style={{ fontSize: 13, padding: "5px 8px", border: "1px solid #ddd", borderRadius: 4, width: 200 }}
          />
          <button type="submit" disabled={busy} style={{ fontSize: 13, padding: "5px 14px", borderRadius: 4, border: "none", background: "#111", color: "#fff", cursor: "pointer" }}>
            Create
          </button>
          <button type="button" onClick={() => setCreating(false)} style={{ border: "none", background: "none", color: "#888", cursor: "pointer", fontSize: 13 }}>
            Cancel
          </button>
        </form>
      ) : (
        <button
          onClick={() => setCreating(true)}
          style={{ marginTop: 18, border: "1px solid #ddd", background: "#fafafa", borderRadius: 6, padding: "6px 14px", fontSize: 13, cursor: "pointer" }}
        >
          + New role
        </button>
      )}
    </>
  );
}
