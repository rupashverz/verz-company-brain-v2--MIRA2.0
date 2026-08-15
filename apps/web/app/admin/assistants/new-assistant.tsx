"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * Creating an assistant.
 *
 * The `copyToolsFrom` option exists because the alternative is worse in both
 * directions. Starting from nothing means someone hand-picks six tools and
 * probably mismatches a permission; starting from a copy of MIRA means a new
 * assistant silently inherits access to client contracts. So the copy is
 * offered, off by default, and clearly described — the decision is made rather
 * than defaulted either way.
 */
export function NewAssistant({
  roles,
  existingKeys,
}: {
  roles: { key: string; name: string }[];
  existingKeys: string[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [copyTools, setCopyTools] = useState(false);
  const [roleKeys, setRoleKeys] = useState<string[]>([]);

  // Same derivation the API uses, shown live so nobody is surprised by the
  // identifier their name turned into.
  const key = name.toLowerCase().trim().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  const clash = key && existingKeys.includes(key);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/assistants", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create_assistant",
          assistantKey: key,
          name: name.trim(),
          description: description.trim(),
          copyToolsFrom: copyTools ? "mira" : null,
          roleKeys,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setOpen(false);
      setName("");
      setDescription("");
      setCopyTools(false);
      setRoleKeys([]);
      router.push(`/admin/assistants/${key}`);
    } catch (e2) {
      setError(e2 instanceof Error ? e2.message : String(e2));
    } finally {
      setBusy(false);
    }
  }

  const input: React.CSSProperties = { fontSize: 13, padding: "6px 10px", border: "1px solid #ddd", borderRadius: 4 };

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        style={{ marginTop: 20, border: "none", background: "#111", color: "#fff", borderRadius: 6, padding: "8px 18px", fontSize: 13, cursor: "pointer" }}
      >
        + New assistant
      </button>
    );
  }

  return (
    <form onSubmit={submit} style={{ marginTop: 20, padding: 18, border: "1px solid #ddd", borderRadius: 8, background: "#fafafa", maxWidth: 780 }}>
      {error && <div style={{ color: "#b00", fontSize: 13, marginBottom: 10 }}>{error}</div>}

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Name, e.g. TIRA" style={{ ...input, width: 180 }} />
        <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What is it for?" style={{ ...input, flex: 1, minWidth: 280 }} />
      </div>
      {key && (
        <div style={{ fontSize: 11, color: clash ? "#b00" : "#888", marginTop: 6, fontFamily: "ui-monospace, monospace" }}>
          key: {key}
          {clash && " — already taken"}
        </div>
      )}

      <label style={{ display: "block", marginTop: 14, fontSize: 13 }}>
        <input type="checkbox" checked={copyTools} onChange={(e) => setCopyTools(e.target.checked)} />{" "}
        Copy MIRA&apos;s tools
        <div style={{ color: "#888", fontSize: 12, marginLeft: 22, marginTop: 2, lineHeight: 1.5, maxWidth: 600 }}>
          Off by default. Copying gives the new assistant the same reach into client records,
          renewals and tickets — useful for a sister assistant, wrong for one that should only see
          its own ground.
        </div>
      </label>

      <div style={{ marginTop: 14, fontSize: 13 }}>
        Reachable by:
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 6 }}>
          {roles.map((r) => (
            <label key={r.key} style={{ fontSize: 12, color: "#555" }}>
              <input
                type="checkbox"
                checked={roleKeys.includes(r.key)}
                onChange={(e) =>
                  setRoleKeys(e.target.checked ? [...roleKeys, r.key] : roleKeys.filter((k) => k !== r.key))
                }
              />{" "}
              {r.name}
            </label>
          ))}
        </div>
        {!roleKeys.length && (
          <div style={{ color: "#c80", fontSize: 12, marginTop: 6 }}>
            With no roles, nobody can reach it. That is a valid way to create one and configure it
            before anyone can use it.
          </div>
        )}
      </div>

      <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
        <button type="submit" disabled={busy || !key || Boolean(clash)} style={{ fontSize: 13, padding: "6px 18px", borderRadius: 4, border: "none", background: key && !clash ? "#111" : "#ccc", color: "#fff", cursor: key && !clash ? "pointer" : "default" }}>
          {busy ? "Creating…" : "Create"}
        </button>
        <button type="button" onClick={() => setOpen(false)} style={{ border: "none", background: "none", color: "#888", cursor: "pointer", fontSize: 13 }}>
          Cancel
        </button>
      </div>
    </form>
  );
}
