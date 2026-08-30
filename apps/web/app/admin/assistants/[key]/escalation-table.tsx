"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { TableWrap, Table, THead, TBody, TR, TH, TD, Select } from "@/components/ui/table";

/**
 * ROADMAP 2.10.4.5 — the escalation routes editor.
 *
 * Migration 0054 encoded Rupash's real routing — maintenance to the three
 * Freshdesk agents, plan renewals to Jen, domain/hosting/SSL/email renewals to
 * Janice, Elly as supervisor for risk — into a table *specifically* so a person
 * changing roles would not need a deploy. Nothing could write that table for
 * two months, so it needed one anyway. This is the screen that closes it.
 *
 * ── WHY THIS SCREEN IS WORTH BUILDING BEFORE MOST OTHER EDITORS ────────────
 *
 * It is the only place in the console where the data is a PERSON'S NAME said
 * out loud to a colleague. Everything else here is configuration; this is
 * MIRA telling somebody "ask Janice". When it is wrong, it is wrong in front
 * of a real person, and the failure — being sent to someone who left, or who
 * never owned that topic — costs their time and MIRA's credibility at once.
 */

export interface RouteRow {
  id: string;
  topic: string;
  employee_id: string;
  priority: number;
  note: string | null;
  active: boolean;
}

export function EscalationTable({
  assistantKey,
  assistantName,
  routes,
  people,
}: {
  assistantKey: string;
  assistantName: string;
  routes: RouteRow[];
  /** Active employees, for the picker. A route may only ever name somebody in the directory — 0054's FK already enforces it; this stops the UI offering an impossible choice. */
  people: Array<{ id: string; full_name: string }>;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ topic: "", employeeId: "", note: "", priority: 100 });

  const nameById = Object.fromEntries(people.map((p) => [p.id, p.full_name]));

  async function send(payload: Record<string, unknown>, key: string) {
    setBusy(key);
    setError(null);
    try {
      const res = await fetch("/api/admin/escalation-routes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as { error?: string };
      // THE ERROR IS SHOWN, NOT SWALLOWED. The route refuses an edit that would
      // leave a topic with nobody on it, and that refusal is the most useful
      // thing this screen can say — a silent no-op would read as the button
      // being broken.
      if (!res.ok) setError(json.error ?? `Failed (${res.status})`);
      else router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  // Grouped by topic, because that is the question being answered: "who does
  // MIRA name for a renewal?" — not "what is on row four". Within a topic,
  // priority order, which is the order MIRA names them in.
  const topics = [...new Set(routes.map((r) => r.topic))].sort();

  return (
    <>
      {error && (
        <p className="mb-3 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}

      <TableWrap className="max-w-4xl">
        <Table>
          <THead>
            <tr>
              {["Topic", "Who MIRA names", "Order", "Why", ""].map((h, i) => (
                <TH key={i}>{h}</TH>
              ))}
            </tr>
          </THead>
          <TBody>
            {!routes.length && (
              <TR>
                <TD colSpan={5} className="py-8 text-center text-muted-foreground">
                  No routes. {assistantName} would have nobody to name when she cannot answer.
                </TD>
              </TR>
            )}
            {topics.flatMap((topic) =>
              routes
                .filter((r) => r.topic === topic)
                .sort((a, b) => a.priority - b.priority)
                .map((r, i) => (
                  <TR key={r.id}>
                    <TD>
                      {/* The topic is shown once per group. Repeating it on
                          every row makes three people on one topic read as
                          three separate routings. */}
                      {i === 0 ? <span className="font-medium">{topic}</span> : ""}
                    </TD>
                    <TD>
                      <div className="flex items-center gap-2">
                        <Select
                          value={r.employee_id}
                          disabled={busy === r.id}
                          aria-label={`Who handles ${topic}`}
                          onChange={(e) =>
                            send({ action: "update", id: r.id, employeeId: e.target.value }, r.id)
                          }
                        >
                          {people.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.full_name}
                            </option>
                          ))}
                        </Select>
                        {!r.active && <Badge tone="neutral">off</Badge>}
                      </div>
                    </TD>
                    <TD className="tabular text-xs text-muted-foreground">{r.priority}</TD>
                    <TD className="text-xs text-muted-foreground">{r.note ?? "—"}</TD>
                    <TD>
                      <div className="flex items-center justify-end gap-1.5">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy === r.id}
                          onClick={() => send({ action: "update", id: r.id, active: !r.active }, r.id)}
                          title={
                            r.active
                              ? `Stand this route down. ${assistantName} stops naming them for ${topic}.`
                              : `Put this route back in service.`
                          }
                        >
                          {busy === r.id ? "…" : r.active ? "Stand down" : "Restore"}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-muted-foreground"
                          disabled={busy === r.id}
                          onClick={() => send({ action: "delete", id: r.id }, r.id)}
                          title="Remove the route entirely. Standing it down is usually better — it keeps the history."
                        >
                          Remove
                        </Button>
                      </div>
                    </TD>
                  </TR>
                ))
            )}
          </TBody>
        </Table>
      </TableWrap>

      {adding ? (
        <div className="mt-3 flex max-w-4xl flex-wrap items-center gap-2 rounded-md border border-input bg-card p-3">
          <input
            value={draft.topic}
            onChange={(e) => setDraft({ ...draft, topic: e.target.value })}
            placeholder="Topic, e.g. renewal_service"
            aria-label="Topic"
            className="h-8 w-52 rounded-md border border-input bg-background px-2.5 text-[13px]"
          />
          <Select
            value={draft.employeeId}
            aria-label="Who to name"
            onChange={(e) => setDraft({ ...draft, employeeId: e.target.value })}
          >
            <option value="">Who…</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.full_name}
              </option>
            ))}
          </Select>
          <input
            value={draft.note}
            onChange={(e) => setDraft({ ...draft, note: e.target.value })}
            placeholder="Why — shown to the asker, in MIRA's words"
            aria-label="Why"
            className="h-8 w-72 rounded-md border border-input bg-background px-2.5 text-[13px]"
          />
          <Button
            size="sm"
            disabled={!draft.topic.trim() || !draft.employeeId || busy === "new"}
            onClick={() =>
              send(
                {
                  action: "create",
                  assistantKey,
                  topic: draft.topic.trim(),
                  employeeId: draft.employeeId,
                  note: draft.note.trim() || null,
                  priority: draft.priority,
                },
                "new"
              ).then(() => {
                setAdding(false);
                setDraft({ topic: "", employeeId: "", note: "", priority: 100 });
              })
            }
          >
            {busy === "new" ? "…" : "Add"}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>
            Cancel
          </Button>
        </div>
      ) : (
        <Button size="sm" variant="outline" className="mt-3" onClick={() => setAdding(true)}>
          Add a route
        </Button>
      )}

      <p className="mt-3 max-w-3xl text-xs leading-relaxed text-muted-foreground">
        <strong className="text-foreground">Topic is what the question is about, not why it is
        escalating.</strong> A <code>risk</code> question goes to the supervisor even when{" "}
        {assistantName} is confident, while merely being unsure about anything else goes to whoever
        holds that topic. Conflating the two sends the supervisor everything, which is the same as
        sending them nothing. Several people can share a topic — the lower <em>Order</em> is named
        first.
      </p>
    </>
  );
}
