"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/table";
import { Panel } from "@/components/ui/panel";

/**
 * 2.4.1.1 — what this agent is called, what it is for, and whether it answers.
 *
 * A separate component from `AgentSettings` and `ConfigEditor`, matching this
 * page's existing pattern of one component per category of setting:
 * `ConfigEditor` owns what the agent SAYS and CAN DO, `AgentSettings` owns
 * which MODEL and REASONER answer for it, and this owns who it IS.
 *
 * ── `key` IS NOT HERE, AND THAT IS STRUCTURAL ──────────────────────────────
 *
 * Migration 0191 asserts `assistants.key` can never become writable through
 * the audited path, and 0154 made the argument: a row's own identity must not
 * be settable by something that matches on a WHERE and applies a SET, or one
 * row can be renamed onto another's identity and every foreign key pointing at
 * the old value follows or breaks. Renaming the KEY is a migration; renaming
 * the agent is this box.
 *
 * ── PAUSE IS ALWAYS OFFERED. RETIRING THE LAST AGENT IS REFUSED ────────────
 *
 * The asymmetry is deliberate and matches the channel toggle's reasoning from
 * the other side. "Stop answering, now" is an emergency instruction with a
 * real use, so pause is never blocked. **"Retire the last agent" has no
 * emergency reading** — retirement is decommissioning, the seven specialists
 * were retired in 16.F.27 and stayed retired — so doing it to the only
 * remaining agent leaves every door refusing every question with nothing on
 * screen to say why. The route refuses that one and names the alternative.
 */
const STATUSES = [
  { value: "active", label: "Active — answering" },
  { value: "paused", label: "Paused — refuses, reversibly" },
  { value: "retired", label: "Retired — decommissioned" },
] as const;

export function IdentitySettings({
  assistantKey,
  name: initialName,
  description: initialDescription,
  status: initialStatus,
}: {
  assistantKey: string;
  name: string;
  description: string | null;
  status: string;
}) {
  const router = useRouter();
  const [name, setName] = useState(initialName);
  const [description, setDescription] = useState(initialDescription ?? "");
  const [status, setStatus] = useState(initialStatus);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const dirty =
    name !== initialName || description !== (initialDescription ?? "") || status !== initialStatus;

  async function save() {
    // The consequence, named, for the two changes that stop the agent
    // answering. Not a bare "are you sure?" — that is a speed bump, and the
    // person clicking already knows they clicked.
    if (status !== initialStatus && status !== "active") {
      const what =
        status === "paused"
          ? `Pause ${initialName}?\n\nEvery door refuses every question until it is set back to Active. Existing Lark threads stop getting replies.`
          : `Retire ${initialName}?\n\nThis is decommissioning, not a pause. Its history and grants are kept, but it stops answering everywhere and nothing points at it.`;
      if (!window.confirm(what)) return;
    }

    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const r = await fetch("/api/admin/assistants", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "save_identity", assistantKey, name, description, status }),
      });
      const j = await r.json();
      if (!r.ok) {
        setError(j.error ?? `HTTP ${r.status}`);
        return;
      }
      setSaved(true);
      // The page header renders this name and status, so the server component
      // has to re-render or the heading disagrees with the box that just
      // changed it.
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel
      title="Identity"
      description="What this agent is called, what it is for, and whether it is answering. The key it is addressed by is fixed — renaming that is a migration, not a setting."
    >
      <div className="flex flex-col gap-3 p-3">
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted-foreground">Name</span>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="max-w-md"
            aria-label="Agent name"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted-foreground">Description</span>
          <Input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What this agent is for"
            className="max-w-2xl"
            aria-label="Agent description"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted-foreground">Status</span>
          <Select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="max-w-md"
            aria-label="Agent status"
          >
            {STATUSES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </Select>
        </label>

        <div className="flex items-center gap-3">
          <Button size="sm" onClick={save} disabled={busy || !dirty || !name.trim()}>
            {busy ? "Saving…" : "Save"}
          </Button>
          {saved && !dirty && (
            <span className="flex items-center gap-1 text-xs text-success">
              <CheckCircle2 className="size-3.5" /> Saved
            </span>
          )}
          {error && (
            <span className="flex items-start gap-1 text-xs text-destructive">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" /> {error}
            </span>
          )}
        </div>
      </div>
    </Panel>
  );
}
