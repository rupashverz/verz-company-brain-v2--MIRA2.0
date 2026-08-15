"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

interface Employee {
  id: string;
  full_name: string;
  email: string | null;
  role_key: string | null;
  is_super_admin: boolean;
  active: boolean;
  lark_open_id: string | null;
  last_seen_at: string | null;
  question_count: number;
}

/**
 * The editable half of the People screen.
 *
 * A client component only because changing a role needs a select and a POST;
 * everything read stays server-rendered. Kept deliberately plain — a role
 * dropdown and a capability toggle are the two things that get used, and
 * anything else on this row would be in the way of them.
 */
export function PeopleTable({
  employees,
  roles,
  capabilities,
  adjustments,
  emails,
  resolved,
}: {
  employees: Employee[];
  roles: { key: string; name: string }[];
  capabilities: { key: string; label: string }[];
  adjustments: { employee_id: string; capability_key: string; effect: string; channel_key: string | null }[];
  emails: { employee_id: string; email: string; is_primary: boolean; source: string }[];
  resolved: Record<string, string[]>;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const adjustmentFor = (employeeId: string, capabilityKey: string) =>
    adjustments.find((a) => a.employee_id === employeeId && a.capability_key === capabilityKey);

  async function send(body: unknown, key: string) {
    setBusy(key);
    setError(null);
    try {
      const res = await fetch("/api/admin/people", {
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
      setBusy(null);
    }
  }

  const cell: React.CSSProperties = { padding: "10px 10px", borderTop: "1px solid #eee", fontSize: 13, verticalAlign: "top" };

  return (
    <>
      {error && (
        <div style={{ color: "#b00", fontSize: 13, margin: "12px 0" }}>{error}</div>
      )}
      <table style={{ borderCollapse: "collapse", marginTop: 20, width: "100%", fontSize: 13 }}>
        <thead>
          <tr style={{ textAlign: "left", color: "#666", fontSize: 12 }}>
            <th style={{ padding: "8px 10px 8px 0" }}>Person</th>
            <th style={{ padding: "8px 10px" }}>Role</th>
            <th style={{ padding: "8px 10px" }}>Resolved capabilities</th>
            <th style={{ padding: "8px 10px" }}>Used</th>
          </tr>
        </thead>
        <tbody>
          {employees.map((e) => (
            <tr key={e.id}>
              <td style={{ ...cell, paddingLeft: 0 }}>
                <strong>{e.full_name}</strong>
                {e.is_super_admin && (
                  <span style={{ marginLeft: 6, fontSize: 11, color: "#0a7" }}>super admin</span>
                )}
                {!e.active && <span style={{ marginLeft: 6, fontSize: 11, color: "#b00" }}>inactive</span>}
                <EmailList
                  employeeId={e.id}
                  emails={emails.filter((m) => m.employee_id === e.id)}
                  busy={busy === e.id}
                  onChange={(action, email) => send({ action, employeeId: e.id, email }, e.id)}
                />
                {!e.lark_open_id && (
                  <div style={{ color: "#c80", fontSize: 11 }} title="MIRA identifies people by open_id; without one this person cannot be recognised in Lark">
                    not linked to Lark
                  </div>
                )}
              </td>

              <td style={cell}>
                <select
                  value={e.role_key ?? ""}
                  disabled={busy === e.id}
                  onChange={(ev) => send({ action: "set_role", employeeId: e.id, roleKey: ev.target.value }, e.id)}
                  style={{ fontSize: 13, padding: "3px 6px" }}
                >
                  <option value="">— none —</option>
                  {roles.map((r) => (
                    <option key={r.key} value={r.key}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </td>

              <td style={cell}>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {capabilities.map((c) => {
                    const on = (resolved[e.id] ?? []).includes(c.key);
                    const adj = adjustmentFor(e.id, c.key);
                    return (
                      <button
                        key={c.key}
                        disabled={busy === e.id || e.is_super_admin}
                        title={
                          e.is_super_admin
                            ? "A super admin always holds everything — that is what stops the console being locked."
                            : adj
                              ? `Per-person ${adj.effect} — click to clear and fall back to the role`
                              : on
                                ? "From the role — click to deny for this person only"
                                : "Not in the role — click to grant for this person only"
                        }
                        onClick={() =>
                          send(
                            {
                              action: adj ? "clear_adjustment" : on ? "deny" : "grant",
                              employeeId: e.id,
                              capabilityKey: c.key,
                            },
                            e.id
                          )
                        }
                        style={{
                          fontSize: 11,
                          padding: "2px 8px",
                          borderRadius: 12,
                          cursor: e.is_super_admin ? "default" : "pointer",
                          border: adj ? "1px solid #c80" : "1px solid #ddd",
                          background: on ? "#e9f7f1" : "#fafafa",
                          color: on ? "#065" : "#999",
                        }}
                      >
                        {c.label}
                        {adj && <span style={{ color: "#c80" }}> ·{adj.effect === "deny" ? "−" : "+"}</span>}
                      </button>
                    );
                  })}
                </div>
              </td>

              <td style={{ ...cell, whiteSpace: "nowrap", color: "#666" }}>
                {e.question_count > 0 ? (
                  <>
                    {e.question_count}
                    <div style={{ fontSize: 11, color: "#999" }}>
                      {e.last_seen_at?.slice(0, 10) ?? ""}
                    </div>
                  </>
                ) : (
                  <span style={{ color: "#bbb" }}>never</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <p style={{ marginTop: 18, fontSize: 12, color: "#888", maxWidth: 760, lineHeight: 1.6 }}>
        Click a capability to override it for one person. An orange outline means an override is in
        force — click again to clear it and fall back to whatever the role says.
      </p>
    </>
  );
}

/**
 * A person's email addresses, and the controls to change them.
 *
 * Every address here resolves to the same person on MIRA-Web. That is the
 * whole point: Lark carries one address, someone signs in with another, and
 * without an alias they resolve to nobody — which under whitelist mode is a
 * member of staff locked out for no visible reason, since Lark keeps working
 * (it matches on open_id, not email).
 *
 * Addresses the Lark sync wrote are marked, because a sync will re-add one it
 * still sees and will never re-add one added by hand.
 */
function EmailList({
  employeeId,
  emails,
  busy,
  onChange,
}: {
  employeeId: string;
  emails: { email: string; is_primary: boolean; source: string }[];
  busy: boolean;
  onChange: (action: "add_email" | "remove_email", email: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [value, setValue] = useState("");

  return (
    <div style={{ fontSize: 11, color: "#888", marginTop: 2 }}>
      {emails.length === 0 && <div style={{ color: "#c80" }}>no email</div>}
      {emails.map((m) => (
        <div key={m.email} style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <span style={{ color: m.is_primary ? "#555" : "#999" }}>{m.email}</span>
          {m.source === "lark" && (
            <span style={{ color: "#bbb" }} title="From the Lark directory — a sync will keep it">
              ·lark
            </span>
          )}
          {emails.length > 1 && (
            <button
              disabled={busy}
              onClick={() => onChange("remove_email", m.email)}
              title="Remove this address"
              style={{ border: "none", background: "none", color: "#c88", cursor: "pointer", padding: 0, fontSize: 11 }}
            >
              ×
            </button>
          )}
        </div>
      ))}

      {adding ? (
        <form
          onSubmit={(ev) => {
            ev.preventDefault();
            if (value.trim()) onChange("add_email", value.trim());
            setValue("");
            setAdding(false);
          }}
          style={{ marginTop: 3 }}
        >
          <input
            autoFocus
            value={value}
            onChange={(ev) => setValue(ev.target.value)}
            onBlur={() => !value && setAdding(false)}
            placeholder="another@verzdesign.com"
            style={{ fontSize: 11, padding: "2px 4px", width: 175 }}
          />
        </form>
      ) : (
        <button
          disabled={busy}
          onClick={() => setAdding(true)}
          title={`Add another address for this person — any of them will sign in as ${employeeId ? "them" : "them"}`}
          style={{ border: "none", background: "none", color: "#48a", cursor: "pointer", padding: 0, fontSize: 11, marginTop: 2 }}
        >
          + email
        </button>
      )}
    </div>
  );
}
