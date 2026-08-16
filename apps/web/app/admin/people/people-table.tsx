"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * Rows per page on the People screen.
 *
 * 126 people each rendering seven capability buttons is the heaviest screen in
 * the console. 25 keeps a page under a hundred interactive elements, which is
 * the difference between instant and noticeable on a laptop.
 */
const PER_PAGE = 25;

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
  /**
   * True when an admin set active/inactive by hand. The nightly Lark sync then
   * leaves this person alone (migration 0055) — without that, deactivating
   * someone at 10am would be silently undone at 2am.
   */
  active_locked: boolean;
  active_note: string | null;
  active_changed_at: string | null;
  created_at: string | null;
  updated_at: string | null;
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
  const [query, setQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkRole, setBulkRole] = useState("");
  const [sortField, setSortField] = useState("name");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [page, setPage] = useState(1);

  /**
   * A clickable column heading.
   *
   * Clicking the active column flips its direction; clicking a different one
   * starts ascending and returns to page 1 — page 3 of a different ordering is
   * a different set of people, and landing there looks like the filter broke.
   */
  const SortTh = ({ label, field }: { label: string; field: string }) => (
    <th style={{ padding: "8px 10px", fontWeight: 500 }}>
      <button
        onClick={() => {
          setSortDir(sortField === field && sortDir === "asc" ? "desc" : "asc");
          setSortField(field);
          setPage(1);
        }}
        style={{
          border: "none",
          background: "none",
          padding: 0,
          font: "inherit",
          cursor: "pointer",
          color: sortField === field ? "#111" : "#666",
        }}
      >
        {label}
        <span style={{ color: sortField === field ? "#06c" : "transparent", marginLeft: 3 }}>
          {sortField === field && sortDir === "desc" ? "↓" : "↑"}
        </span>
      </button>
    </th>
  );

  const adjustmentFor = (employeeId: string, capabilityKey: string) =>
    adjustments.find((a) => a.employee_id === employeeId && a.capability_key === capabilityKey);

  // Everything a person can be found by. Searching the ALIAS addresses too,
  // not just the primary — someone with two addresses is exactly the person
  // whose record is hard to find, and 0031 exists because they are common here.
  const haystack = (e: Employee) =>
    [e.full_name, e.email, ...emails.filter((m) => m.employee_id === e.id).map((m) => m.email)]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();

  const q = query.trim().toLowerCase();
  const matching = employees.filter((e) => {
    if (q && !haystack(e).includes(q)) return false;
    if (roleFilter && (e.role_key ?? "") !== roleFilter) return false;
    if (statusFilter === "active" && !e.active) return false;
    if (statusFilter === "inactive" && e.active) return false;
    if (statusFilter === "no_lark" && e.lark_open_id) return false;
    if (statusFilter === "no_email" && e.email) return false;
    return true;
  });

  // Sort, then page. 126 people each rendering seven capability buttons is the
  // slowest screen in the console, and it is the one Rupash named: "Pagination
  // on all listing page in the backend so that the page easily loads."
  const sortValue = (e: Employee): string | number | null => {
    switch (sortField) {
      case "role":
        return e.is_super_admin ? "Super Admin" : e.role_key ?? null;
      case "status":
        return e.active ? "active" : "inactive";
      case "used":
        return e.question_count;
      case "created":
        return e.created_at;
      default:
        return e.full_name;
    }
  };
  const sorted = [...matching].sort((a, b) => {
    const av = sortValue(a);
    const bv = sortValue(b);
    // Nulls last in both directions — "no role" belongs at the end of a
    // role sort whichever way it is pointing, not at the top of one of them.
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    const factor = sortDir === "desc" ? -1 : 1;
    if (typeof av === "number" && typeof bv === "number") return (av - bv) * factor;
    return String(av).localeCompare(String(bv), undefined, { sensitivity: "base" }) * factor;
  });

  const pages = Math.max(1, Math.ceil(sorted.length / PER_PAGE));
  const safePage = Math.min(page, pages);
  const visible = sorted.slice((safePage - 1) * PER_PAGE, safePage * PER_PAGE);

  // Selection is scoped to what is on screen. "Select all" after filtering to
  // one role must not quietly also hold the 90 people the filter removed —
  // that is how a bulk action goes somewhere nobody looked.
  const visibleIds = visible.map((e) => e.id);
  const selectedVisible = visibleIds.filter((id) => selected.has(id));
  const allVisibleSelected = visibleIds.length > 0 && selectedVisible.length === visibleIds.length;

  function toggleAll() {
    const next = new Set(selected);
    if (allVisibleSelected) visibleIds.forEach((id) => next.delete(id));
    else visibleIds.forEach((id) => next.add(id));
    setSelected(next);
  }

  function toggleOne(id: string) {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  }

  async function applyBulkRole() {
    if (!bulkRole || !selectedVisible.length) return;
    // Super admins are filtered out here as well as server-side. Doing it in
    // both places means the button never offers something the API will refuse.
    const ids = selectedVisible.filter((id) => !employees.find((e) => e.id === id)?.is_super_admin);
    if (!ids.length) return;
    await send({ action: "set_role_bulk", employeeIds: ids, roleKey: bulkRole }, "bulk");
    setSelected(new Set());
    setBulkRole("");
  }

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

      {/* ---- Toolbar ---- */}
      <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 20, flexWrap: "wrap" }}>
        <input
          value={query}
          onChange={(ev) => setQuery(ev.target.value)}
          placeholder="Search name or email…"
          style={{ fontSize: 13, padding: "6px 10px", border: "1px solid #ddd", borderRadius: 4, width: 240 }}
        />
        <select
          value={roleFilter}
          onChange={(ev) => setRoleFilter(ev.target.value)}
          style={{ fontSize: 13, padding: "6px" }}
        >
          <option value="">All roles</option>
          {roles.map((r) => (
            <option key={r.key} value={r.key}>
              {r.name} ({employees.filter((e) => e.role_key === r.key).length})
            </option>
          ))}
        </select>
        <select
          value={statusFilter}
          onChange={(ev) => setStatusFilter(ev.target.value)}
          style={{ fontSize: 13, padding: "6px" }}
        >
          <option value="">Any status</option>
          <option value="active">Active</option>
          <option value="inactive">Inactive</option>
          <option value="no_lark">Not linked to Lark</option>
          <option value="no_email">No email address</option>
        </select>
        <span style={{ fontSize: 12, color: "#888" }}>
          {matching.length} of {employees.length}
        </span>
        {(q || roleFilter || statusFilter) && (
          <button
            onClick={() => {
              setQuery("");
              setRoleFilter("");
              setStatusFilter("");
            }}
            style={{ border: "none", background: "none", color: "#06c", cursor: "pointer", fontSize: 12 }}
          >
            clear
          </button>
        )}
      </div>

      {/* ---- Bulk bar, only when something is selected ---- */}
      {selectedVisible.length > 0 && (
        <div
          style={{
            display: "flex",
            gap: 8,
            alignItems: "center",
            marginTop: 12,
            padding: "10px 14px",
            background: "#f4f8ff",
            border: "1px solid #d6e4ff",
            borderRadius: 6,
            fontSize: 13,
          }}
        >
          <strong>{selectedVisible.length} selected</strong>
          <span style={{ color: "#666" }}>· set role to</span>
          <select value={bulkRole} onChange={(ev) => setBulkRole(ev.target.value)} style={{ fontSize: 13, padding: "4px 6px" }}>
            <option value="">choose…</option>
            {roles.map((r) => (
              <option key={r.key} value={r.key}>
                {r.name}
              </option>
            ))}
          </select>
          <button
            disabled={!bulkRole || busy === "bulk"}
            onClick={applyBulkRole}
            style={{
              fontSize: 13,
              padding: "5px 14px",
              borderRadius: 4,
              border: "none",
              background: bulkRole ? "#111" : "#ccc",
              color: "#fff",
              cursor: bulkRole ? "pointer" : "default",
            }}
          >
            {busy === "bulk" ? "Applying…" : "Apply"}
          </button>
          <button
            onClick={() => setSelected(new Set())}
            style={{ border: "none", background: "none", color: "#888", cursor: "pointer", fontSize: 12 }}
          >
            cancel
          </button>
          <span style={{ color: "#888", fontSize: 12, marginLeft: "auto" }}>
            Super admins are skipped. Per-person grants and denies are left alone.
          </span>
        </div>
      )}

      <table style={{ borderCollapse: "collapse", marginTop: 16, width: "100%", fontSize: 13 }}>
        <thead>
          <tr style={{ textAlign: "left", color: "#666", fontSize: 12 }}>
            <th style={{ padding: "8px 8px 8px 0", width: 24 }}>
              <input
                type="checkbox"
                checked={allVisibleSelected}
                onChange={toggleAll}
                title="Select everyone currently shown"
              />
            </th>
            {/* Clickable headings. Kept as component state on this page rather
                than in the URL like the other lists, because everything else
                here — the search box, the role and status filters, the bulk
                selection — is already component state, and half a page reading
                from the URL while the other half does not is worse than either
                on its own. The trade is that a sorted view is not a link here.
                Worth revisiting if this page is ever rebuilt. */}
            <SortTh label="Person" field="name" />
            <SortTh label="Role" field="role" />
            <SortTh label="Status" field="status" />
            <th style={{ padding: "8px 10px" }}>Resolved capabilities</th>
            <SortTh label="Used" field="used" />
            <SortTh label="Added" field="created" />
          </tr>
        </thead>
        <tbody>
          {!visible.length && (
            <tr>
              <td colSpan={5} style={{ padding: "20px 0", color: "#999" }}>
                Nobody matches that.
              </td>
            </tr>
          )}
          {visible.map((e) => (
            <tr key={e.id} style={selected.has(e.id) ? { background: "#f8fbff" } : undefined}>
              <td style={{ ...cell, paddingLeft: 0 }}>
                <input
                  type="checkbox"
                  checked={selected.has(e.id)}
                  onChange={() => toggleOne(e.id)}
                  disabled={e.is_super_admin}
                  title={e.is_super_admin ? "A super admin's role cannot be changed in bulk" : ""}
                />
              </td>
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
                {/* A SUPER ADMIN HAS NO ROLE DROPDOWN AT ALL.
                    Rupash, 2026-08-16: "No need of role dropdown as it should be
                    non-editable." A disabled control still invites the click and
                    then refuses it; showing what is true instead is the honest
                    version. Also refused by the API and by a database trigger
                    (0055), because the control not being on screen is not a
                    security boundary. */}
                {e.is_super_admin ? (
                  <span
                    style={{ fontSize: 12, color: "#666" }}
                    title="A super admin holds every capability and their role cannot be changed. Remove the super-admin flag first, deliberately, if that is really what you mean."
                  >
                    Super Admin <span style={{ color: "#aaa" }}>· fixed</span>
                  </span>
                ) : (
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
                )}
              </td>

              {/* Active / inactive, with what it actually means spelled out.
                  "Inactive" and "Suspended" both refuse everything and are not
                  the same thing: inactive means not here (the resolver never
                  finds them, MIRA says "you're not on the staff list"),
                  suspended means here but not allowed. Saying so on the control
                  is cheaper than explaining it every time somebody asks. */}
              <td style={{ ...cell, whiteSpace: "nowrap" }}>
                <button
                  disabled={busy === e.id || e.is_super_admin}
                  onClick={() => {
                    const note = e.active
                      ? window.prompt(
                          `Deactivate ${e.full_name}?\n\nThey become invisible to MIRA — it will tell them they are not on the Verz staff list. To keep them visible but blocked, set the Suspended role instead.\n\nWhy? (optional, but it is the only thing that answers "why is this person off" later)`
                        )
                      : "";
                    if (e.active && note === null) return; // cancelled
                    send({ action: "set_active", employeeId: e.id, active: !e.active, note }, e.id);
                  }}
                  title={
                    e.is_super_admin
                      ? "A super admin cannot be deactivated — that is what stops everyone being locked out."
                      : e.active
                        ? "Deactivate. The nightly Lark sync will stop managing this person."
                        : "Activate."
                  }
                  style={{
                    fontSize: 11,
                    padding: "2px 10px",
                    borderRadius: 12,
                    cursor: e.is_super_admin ? "default" : "pointer",
                    border: "1px solid " + (e.active ? "#cbe9d8" : "#f0cfcf"),
                    background: e.active ? "#f2fbf6" : "#fdf2f2",
                    color: e.active ? "#065" : "#b00",
                  }}
                >
                  {e.active ? "Active" : "Inactive"}
                </button>
                {e.active_locked && (
                  <div style={{ fontSize: 10, color: "#c80", marginTop: 3 }} title={e.active_note ?? ""}>
                    set by hand
                    {" · "}
                    <button
                      onClick={() => send({ action: "unlock_active", employeeId: e.id }, e.id)}
                      style={{ border: "none", background: "none", color: "#06c", cursor: "pointer", fontSize: 10, padding: 0 }}
                      title="Hand this person back to the nightly Lark sync."
                    >
                      hand back to sync
                    </button>
                  </div>
                )}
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

              {/* When this person appeared, and when their record last changed.
                  Rupash: "all listing pages should have info like when added,
                  when modified." Most of these arrived in one afternoon from
                  the Lark sync, so "added" is mostly the same date — the useful
                  one is "changed", which is how you spot a record somebody
                  touched by hand. */}
              <td style={{ ...cell, whiteSpace: "nowrap", color: "#888", fontSize: 11 }}>
                <a
                  href={`/admin/platform/history?table=employees&id=${e.id}`}
                  style={{ color: "#06c", textDecoration: "none" }}
                  title="Everything that has ever happened to this record"
                >
                  {e.created_at?.slice(0, 10) ?? "history"}
                </a>
                {e.updated_at && e.updated_at.slice(0, 10) !== e.created_at?.slice(0, 10) && (
                  <div title={`Record last changed ${e.updated_at.slice(0, 16).replace("T", " ")}`}>
                    changed {e.updated_at.slice(0, 10)}
                  </div>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {pages > 1 && (
        <div style={{ display: "flex", gap: 12, alignItems: "center", marginTop: 14, fontSize: 13 }}>
          <button
            disabled={safePage <= 1}
            onClick={() => setPage(safePage - 1)}
            style={{ border: "none", background: "none", color: safePage <= 1 ? "#ccc" : "#06c", cursor: safePage <= 1 ? "default" : "pointer", fontSize: 13, padding: 0 }}
          >
            ← previous
          </button>
          <span style={{ color: "#666" }}>
            {(safePage - 1) * PER_PAGE + 1}–{Math.min(safePage * PER_PAGE, sorted.length)} of {sorted.length}
          </span>
          <button
            disabled={safePage >= pages}
            onClick={() => setPage(safePage + 1)}
            style={{ border: "none", background: "none", color: safePage >= pages ? "#ccc" : "#06c", cursor: safePage >= pages ? "default" : "pointer", fontSize: 13, padding: 0 }}
          >
            next →
          </button>
          <span style={{ color: "#bbb", fontSize: 12 }}>page {safePage} of {pages}</span>
        </div>
      )}

      <AddPerson roles={roles} busy={busy === "new"} onAdd={(p) => send({ action: "add_person", ...p }, "new")} />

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

/**
 * Add someone by hand.
 *
 * The Lark directory sync would normally fill this table, and it is blocked on
 * an org-level contact permission that is not ours to grant. Rather than hold
 * access control behind that indefinitely, twenty people can be typed once —
 * and this stays useful afterwards for contractors, and for anyone who is not
 * in Lark at all.
 *
 * The Lark id is optional and worth leaving blank if unknown: it is only
 * needed for MIRA in Lark, and it arrives by itself the first time that
 * person messages MIRA (recorded on lark_events.sender_id).
 */
function AddPerson({
  roles,
  busy,
  onAdd,
}: {
  roles: { key: string; name: string }[];
  busy: boolean;
  onAdd: (p: { fullName: string; email: string; larkOpenId: string; roleKey: string }) => void;
}) {
  const [open, setOpen] = useState(false);
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [larkOpenId, setLarkOpenId] = useState("");
  const [roleKey, setRoleKey] = useState("");

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        style={{
          marginTop: 18,
          border: "1px solid #ddd",
          background: "#fafafa",
          borderRadius: 6,
          padding: "6px 14px",
          fontSize: 13,
          cursor: "pointer",
        }}
      >
        + Add person
      </button>
    );
  }

  const field: React.CSSProperties = { fontSize: 13, padding: "5px 8px", border: "1px solid #ddd", borderRadius: 4 };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!fullName.trim()) return;
        onAdd({ fullName, email, larkOpenId, roleKey });
        setFullName("");
        setEmail("");
        setLarkOpenId("");
        setOpen(false);
      }}
      style={{
        marginTop: 18,
        padding: 14,
        border: "1px solid #e5e5e5",
        borderRadius: 6,
        display: "flex",
        gap: 8,
        flexWrap: "wrap",
        alignItems: "center",
        background: "#fcfcfc",
      }}
    >
      <input autoFocus value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="Full name" style={{ ...field, width: 170 }} />
      <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="email@verzdesign.com" style={{ ...field, width: 210 }} />
      <input
        value={larkOpenId}
        onChange={(e) => setLarkOpenId(e.target.value)}
        placeholder="Lark open_id (optional)"
        title="Only needed for MIRA in Lark, and it fills itself in the first time they message MIRA. Leave blank if you don't know it."
        style={{ ...field, width: 190 }}
      />
      <select value={roleKey} onChange={(e) => setRoleKey(e.target.value)} style={field}>
        <option value="">— default role —</option>
        {roles.map((r) => (
          <option key={r.key} value={r.key}>
            {r.name}
          </option>
        ))}
      </select>
      <button type="submit" disabled={busy || !fullName.trim()} style={{ ...field, cursor: "pointer", background: "#111", color: "#fff", border: "none", padding: "6px 14px" }}>
        Add
      </button>
      <button type="button" onClick={() => setOpen(false)} style={{ border: "none", background: "none", color: "#888", cursor: "pointer", fontSize: 13 }}>
        Cancel
      </button>
    </form>
  );
}
