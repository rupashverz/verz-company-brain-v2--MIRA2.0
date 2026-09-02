"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Callout } from "@/components/ui/panel";

/**
 * Which roles may address this agent — the control 0109 promised and nobody built.
 *
 * ── THE GAP, FOUND BY RUPASH ASKING A DIRECT QUESTION ──────────────────────
 *
 * *"so how to give access of MIRA to those Roles?"* The honest answer was: you
 * cannot, from the console. `toggle_role` has existed in
 * `/api/admin/assistants` since role reach became enforcement, and **nothing
 * in the UI has ever called it.** The assistant page carried a read-only line
 * — *"Reachable by N roles · see Roles"* — and the Roles page has no control
 * either, so the two screens pointed at each other.
 *
 * That is the mirror of the defect this console keeps recording. `client.money`
 * was a control that looked configured and gated nothing; this is an
 * enforcement point with no control at all, which is worse in one specific way:
 * **0109 deliberately made a new role reach no agent** on the promise that
 * *"the refusal names its own fix: grant it at /admin/assistants/[key]"*. The
 * fix it named did not exist. Three roles created on 2026-09-02 were correct,
 * unusable, and had no path to being made usable without SQL.
 *
 * ── IT IS A TOGGLE PER ROLE, NOT A PICKER ─────────────────────────────────
 *
 * Reach is a set, and the question an administrator has is "can THIS role ask
 * MIRA" — one row, one answer, one click. A multi-select would make the same
 * decision harder to read and would submit every role on every save, which
 * turns one intended change into an audit row for each.
 *
 * ── A ROLE THAT HOLDS NO CAPABILITY IS SHOWN AND WARNED ABOUT ─────────────
 *
 * `suspended` is the case, and it is NOT hidden: hiding a row is how somebody
 * concludes the screen is incomplete. Granting it changes nothing real — the
 * capability gate refuses first, so a suspended person still cannot ask — but
 * it reads as though it does, and the one role that exists to refuse should
 * not appear to have been handed access.
 */
type Role = {
  key: string;
  name: string;
  is_system: boolean;
  granted: boolean;
  capabilityCount: number;
  people: number;
};

export function RoleAccess({
  assistantKey,
  assistantName,
  roles,
}: {
  assistantKey: string;
  assistantName: string;
  roles: Role[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function toggle(roleKey: string) {
    setBusy(roleKey);
    setError(null);
    try {
      const r = await fetch("/api/admin/assistants", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "toggle_role", assistantKey, roleKey }),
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

  // Roles holding people but no reach — the state that reads as broken and is
  // the reason this control exists. Surfaced above the list rather than left
  // for somebody to spot by scanning.
  const strandedWithPeople = roles.filter((r) => !r.granted && r.capabilityCount > 0 && r.people > 0);

  return (
    <div className="mt-3 max-w-3xl">
      {error && <p className="mb-2 text-sm text-destructive">{error}</p>}

      {strandedWithPeople.length > 0 && (
        <Callout tone="warning" className="mb-3">
          <span>
            <strong>
              {strandedWithPeople.map((r) => r.name).join(", ")} hold{" "}
              {strandedWithPeople.length === 1 ? "s" : ""} capabilities and cannot reach{" "}
              {assistantName}.
            </strong>{" "}
            {strandedWithPeople.reduce((n, r) => n + r.people, 0)} people are on{" "}
            {strandedWithPeople.length === 1 ? "it" : "them"}, and every question they ask is
            refused. Granting below is the fix.
          </span>
        </Callout>
      )}

      <ul className="divide-y rounded-lg border bg-card">
        {roles.map((r) => {
          const inert = r.capabilityCount === 0;
          return (
            <li key={r.key} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <div className="min-w-0">
                <span className="text-sm font-medium">{r.name}</span>
                <span className="ml-2 text-[11px] text-muted-foreground">
                  {r.people} {r.people === 1 ? "person" : "people"} · {r.capabilityCount}{" "}
                  {r.capabilityCount === 1 ? "capability" : "capabilities"}
                  {inert ? " · holds nothing, so granting changes nothing" : ""}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {r.granted ? (
                  <Badge tone="success">can ask {assistantName}</Badge>
                ) : (
                  <Badge tone={inert ? "neutral" : "warning"}>cannot ask</Badge>
                )}
                <Button
                  size="sm"
                  variant={r.granted ? "ghost" : "outline"}
                  disabled={busy === r.key}
                  onClick={() => toggle(r.key)}
                  title={
                    r.granted
                      ? `Stop ${r.name} reaching ${assistantName}. Their capabilities are unchanged.`
                      : inert
                        ? `${r.name} holds no capabilities, so its holders would still be refused at the capability gate. Granting reach here would not make them able to ask.`
                        : `Let ${r.name} address ${assistantName}.`
                  }
                >
                  {busy === r.key ? "…" : r.granted ? "Revoke" : "Grant"}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>

      <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
        Reach is the second of two gates. A person also needs the capability their question touches —
        so granting a role here does not widen what it can see, only which agent it may address.
        A new role deliberately reaches nothing until it is granted (migration 0109): auto-granting
        would silently hand every future role whatever was hardcoded.
      </p>
    </div>
  );
}
