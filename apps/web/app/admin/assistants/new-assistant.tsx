"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/table";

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
  departments,
  existingKeys,
}: {
  roles: { key: string; name: string }[];
  departments: { key: string; name: string }[];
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
  // Pre-selected to the only real department today (16.F.18) -- a real
  // control from day one, not a decoration, so 16.F.5 (a second department)
  // is a data change to this list rather than a UI change to this form.
  const [departmentKey, setDepartmentKey] = useState(departments[0]?.key ?? "");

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
          departmentKey,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setOpen(false);
      setName("");
      setDescription("");
      setCopyTools(false);
      setRoleKeys([]);
      setDepartmentKey(departments[0]?.key ?? "");
      router.push(`/admin/assistants/${key}`);
    } catch (e2) {
      setError(e2 instanceof Error ? e2.message : String(e2));
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <Button size="sm" className="mt-4" onClick={() => setOpen(true)}>
        <Plus className="size-4" /> New assistant
      </Button>
    );
  }

  return (
    <form onSubmit={submit} className="mt-4 max-w-3xl rounded-lg border bg-card p-4">
      {error && (
        <div
          role="alert"
          className="mb-3 flex items-start gap-2 rounded-lg border border-danger/30 bg-danger-muted px-3 py-2 text-[13px] text-danger"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <Input
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Name, e.g. TIRA"
          aria-label="Assistant name"
          className="w-44"
        />
        <Input
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="What is it for?"
          aria-label="Description"
          className="min-w-[280px] flex-1"
        />
      </div>
      {key && (
        <div
          className={`mt-1.5 font-mono text-[11px] ${clash ? "text-danger" : "text-muted-foreground"}`}
        >
          key: {key}
          {clash && " — already taken"}
        </div>
      )}

      <label className="mt-4 block text-[13px]">
        Department
        <Select
          required
          value={departmentKey}
          onChange={(e) => setDepartmentKey(e.target.value)}
          aria-label="Department"
          className="ml-2 w-48"
        >
          {departments.map((d) => (
            <option key={d.key} value={d.key}>
              {d.name}
            </option>
          ))}
        </Select>
      </label>

      <label className="mt-4 block text-[13px]">
        <input
          type="checkbox"
          checked={copyTools}
          onChange={(e) => setCopyTools(e.target.checked)}
          className="align-middle"
        />{" "}
        Copy MIRA&apos;s tools
        <span className="ml-5 mt-1 block max-w-2xl text-xs leading-relaxed text-muted-foreground">
          Off by default. Copying gives the new assistant the same reach into client records,
          renewals and tickets — useful for a sister assistant, wrong for one that should only see
          its own ground.
        </span>
      </label>

      <div className="mt-4 text-[13px]">
        Reachable by:
        <div className="mt-1.5 flex flex-wrap gap-3">
          {roles.map((r) => (
            <label key={r.key} className="text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={roleKeys.includes(r.key)}
                onChange={(e) =>
                  setRoleKeys(e.target.checked ? [...roleKeys, r.key] : roleKeys.filter((k) => k !== r.key))
                }
                className="align-middle"
              />{" "}
              {r.name}
            </label>
          ))}
        </div>
        {!roleKeys.length && (
          <p className="mt-1.5 text-xs text-warning-foreground">
            With no roles, nobody can reach it. That is a valid way to create one and configure it
            before anyone can use it.
          </p>
        )}
      </div>

      <div className="mt-4 flex gap-2">
        <Button size="sm" type="submit" disabled={busy || !key || Boolean(clash)}>
          {busy ? "Creating…" : "Create"}
        </Button>
        <Button size="sm" type="button" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
