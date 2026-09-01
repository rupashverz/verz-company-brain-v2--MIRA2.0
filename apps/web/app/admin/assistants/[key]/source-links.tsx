"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Unlink, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/table";

/**
 * 2.4.5.4 — link and unlink a data source.
 *
 * `assistant_sources` decides what this agent may read. It has been rendered
 * on this page since the console was built and changing it has meant a
 * migration — the same shape as escalation routes (0180): a table designed to
 * be data, editable only by an engineer.
 *
 * ── A HARD DELETE, AND THAT IS THE RIGHT SHAPE HERE ────────────────────────
 *
 * The table is nothing but its composite key, so linking is an INSERT and
 * unlinking a DELETE. There is no soft-delete column and adding one would be
 * inventing state the table does not have. Nothing is lost either way: the
 * connection keeps its rows, its run history and its credentials, and what
 * goes is one agent's permission to read it. Re-linking is the same control.
 *
 * ── IT CANNOT REMOVE THE LAST ONE ──────────────────────────────────────────
 *
 * The route refuses, and the button is disabled here as well — the same
 * doubled arrangement as the super-admin guard, where the UI is courtesy and
 * the server is the boundary. An agent with no sources still ANSWERS; it
 * answers from nothing, and `client_360` returning empty for every client
 * reads from the chat like a broken database rather than like a checkbox
 * somebody unticked.
 *
 * ── WHY THE PICKER LISTS ONLY WHAT IS NOT LINKED ───────────────────────────
 *
 * Offering an already-linked connection would make the obvious action a no-op,
 * and a control that does nothing when pressed is read as broken long before
 * it is read as idempotent.
 */
type Connection = { key: string; name: string };

export function SourceLinks({
  assistantKey,
  assistantName,
  linked,
  available,
}: {
  assistantKey: string;
  assistantName: string;
  linked: Connection[];
  available: Connection[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const unlinked = available.filter((c) => !linked.some((l) => l.key === c.key));
  const [picked, setPicked] = useState(unlinked[0]?.key ?? "");

  async function send(action: string, connectionKey: string) {
    setBusy(connectionKey);
    setError(null);
    try {
      const r = await fetch("/api/admin/assistants", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, assistantKey, connectionKey }),
      });
      const j = await r.json();
      if (!r.ok) {
        setError(j.error ?? `HTTP ${r.status}`);
        return;
      }
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mt-3 flex max-w-3xl flex-col gap-3">
      {error && <p className="text-sm text-destructive">{error}</p>}

      <div className="flex flex-wrap items-center gap-2">
        {linked.map((c) => (
          <Button
            key={c.key}
            size="sm"
            variant="ghost"
            disabled={busy === c.key || linked.length <= 1}
            onClick={() => send("unlink_source", c.key)}
            title={
              linked.length <= 1
                ? `${c.name} is the only source ${assistantName} has. Removing it would leave it answering from nothing, which reads like a broken model rather than a setting.`
                : `Stop ${assistantName} reading ${c.name}. Nothing is deleted — the connection keeps its rows, its history and its credentials.`
            }
          >
            <Unlink className="size-3.5" />
            {busy === c.key ? "…" : `Unlink ${c.name}`}
          </Button>
        ))}
      </div>

      {unlinked.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={picked}
            onChange={(e) => setPicked(e.target.value)}
            aria-label="Connection to link"
            className="max-w-xs"
          >
            {unlinked.map((c) => (
              <option key={c.key} value={c.key}>
                {c.name}
              </option>
            ))}
          </Select>
          <Button
            size="sm"
            variant="outline"
            disabled={!picked || busy === picked}
            onClick={() => send("link_source", picked)}
            title={`Let ${assistantName} read this connection's rows. Read-only, like every other source here.`}
          >
            <Plus className="size-3.5" />
            {busy === picked ? "…" : "Link"}
          </Button>
        </div>
      )}
    </div>
  );
}
