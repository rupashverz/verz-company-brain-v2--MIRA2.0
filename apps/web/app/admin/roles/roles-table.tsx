"use client";

import { useState } from "react";
import { Panel } from "@/components/ui/panel";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm";
import { Check, Minus, AlertTriangle, Plus } from "lucide-react";
import { cn } from "@/lib/ui";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { TableWrap, Table, THead, TBody, TR, TH, TD, Input } from "@/components/ui/table";

/**
 * The Roles matrix, editable.
 *
 * Roles down, the seven capabilities across, so "who can see what" is one
 * glance. Click a cell to grant or remove; click "default" to change what a
 * new joiner gets. Nothing here needs a deploy, which is the point — the
 * seeded roles are a starting position and somebody has to be able to move
 * off it.
 *
 * THE CELL IS A CHECK OR A DASH, not a tick in green and a dot in grey. A
 * matrix read at a glance is exactly where colour-only state fails: nine rows
 * by seven columns of `#0a7` against `#ddd` is unreadable to anyone who cannot
 * separate those two, and unreadable to everyone in a greyscale screenshot,
 * which is how this table gets shared (§2.10.5.7). Each cell also carries its
 * own `aria-pressed` and a sentence naming the role and the capability, because
 * "button" repeated 63 times is what a screen reader had before.
 *
 * NOT PAGINATED, deliberately: nine rows. Paginating this would be ceremony.
 */
export function RolesTable({
  roles,
  capabilities,
  roleCapabilities,
  assistantsByRole,
  assistants,
  peopleByRole,
}: {
  roles: { key: string; name: string; description: string | null; is_system: boolean; is_default: boolean }[];
  capabilities: { key: string; label: string; description: string | null }[];
  roleCapabilities: { role_key: string; capability_key: string }[];
  assistantsByRole: Record<string, string[]>;
  /** Identity and status for every agent, so a RETIRED one is never shown as reach. */
  assistants: { key: string; name: string; status: string }[];
  peopleByRole: Record<string, number>;
}) {
  const router = useRouter();
  const toast = useToast();
  const confirmAction = useConfirm();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");

  const has = new Set(roleCapabilities.map((r) => `${r.role_key}|${r.capability_key}`));

  async function send(body: unknown, done?: string) {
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
      if (done) toast.success(done);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {error && (
        <div
          role="alert"
          className="mt-4 flex items-start gap-2 rounded-lg border border-danger/30 bg-danger-muted px-3 py-2 text-[13px] text-danger"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <Panel
        className="mt-5"
        title="Roles"
        count={roles.length}
        description="A tick is granted, a dash is not. Super Admin is locked because it always holds everything, which is what keeps the console reachable."
      >
        <TableWrap flush>
        <Table>
          <THead>
            <tr>
              <TH className="min-w-[190px]">Role</TH>
              {capabilities.map((c) => (
                <TH key={c.key} title={c.description ?? ""} className="text-center">
                  {c.label}
                </TH>
              ))}
              <TH className="text-center">Assistants</TH>
              <TH className="text-center">People</TH>
            </tr>
          </THead>
          <TBody>
            {roles.map((role) => (
              <TR key={role.key}>
                <TD className="align-top">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium">{role.name}</span>
                    {role.is_default ? (
                      <Badge tone="success" dot={false} title="New people get this automatically">
                        default
                      </Badge>
                    ) : (
                      role.key !== "suspended" && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            send(
                              { action: "set_default", roleKey: role.key },
                              `New joiners now get ${role.name}`
                            )
                          }
                          title="Make this what a new joiner gets"
                          className="text-[11px] text-muted-foreground hover:text-brand hover:underline"
                        >
                          set default
                        </button>
                      )
                    )}
                    {role.is_system && (
                      <Badge dot={false} title="Cannot be deleted">
                        system
                      </Badge>
                    )}
                  </div>
                  {role.description && (
                    <p className="mt-1 max-w-[220px] text-[11px] leading-relaxed text-muted-foreground">
                      {role.description}
                    </p>
                  )}
                  {!role.is_system && (
                    <div className="mt-1.5 flex gap-3 text-[11px]">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          const result = await confirmAction({
                            title: `Rename "${role.name}"`,
                            body: "The display name changes. The underlying key stays, because employees and assistants reference it, so nobody's access changes.",
                            confirmLabel: "Rename",
                            prompt: { label: "New name", placeholder: role.name, required: true },
                          });
                          const next = result?.value.trim();
                          if (next && next !== role.name) {
                            send(
                              { action: "rename_role", roleKey: role.key, name: next },
                              `Renamed to ${next}`
                            );
                          }
                        }}
                        title="Changes the display name only. The underlying key stays, because employees and assistants reference it."
                        className="text-muted-foreground hover:text-foreground hover:underline"
                      >
                        rename
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          // THE BLAST RADIUS IS STATED BEFORE THE DECISION, not
                          // reported after it. `role_key` is ON DELETE SET NULL,
                          // so deleting a role somebody holds SUCCEEDS and
                          // silently strips every capability from all of them —
                          // which is exactly why this refuses rather than warns.
                          const n = peopleByRole[role.key] ?? 0;
                          if (n > 0) {
                            const message = `${n} ${n === 1 ? "person is" : "people are"} on "${role.name}". Move them to another role first — deleting it would leave them with no capabilities at all.`;
                            setError(message);
                            toast.error(message);
                            return;
                          }
                          const result = await confirmAction({
                            title: `Delete the role "${role.name}"?`,
                            destructive: true,
                            confirmLabel: "Delete role",
                            consequences: [
                              "The role and its capability grants are removed permanently.",
                              "Nobody is on it, so no capabilities change today.",
                              "Any assistant reachable through this role loses that route.",
                            ],
                            typeToConfirm: role.name,
                          });
                          if (result) {
                            send({ action: "delete_role", roleKey: role.key }, `${role.name} deleted`);
                          }
                        }}
                        className="text-danger/80 hover:text-danger hover:underline"
                      >
                        delete
                      </button>
                    </div>
                  )}
                </TD>

                {capabilities.map((c) => {
                  const on = has.has(`${role.key}|${c.key}`);
                  const locked = role.key === "super_admin";
                  return (
                    <TD key={c.key} className="text-center">
                      <button
                        type="button"
                        disabled={busy || locked}
                        aria-pressed={on}
                        onClick={() =>
                          send(
                            { action: "toggle_capability", roleKey: role.key, capabilityKey: c.key },
                            on
                              ? `${c.label} removed from ${role.name}`
                              : `${c.label} given to ${role.name}`
                          )
                        }
                        title={
                          locked
                            ? "Super Admin always holds everything — that is what keeps the console reachable."
                            : on
                              ? `Remove ${c.label} from ${role.name}`
                              : `Give ${c.label} to ${role.name}`
                        }
                        className={cn(
                          "inline-flex size-6 items-center justify-center rounded-md",
                          on ? "bg-success-muted text-success" : "text-muted-foreground/40",
                          locked ? "cursor-default" : "hover:bg-muted"
                        )}
                      >
                        {on ? <Check className="size-4" /> : <Minus className="size-3.5" />}
                        <span className="sr-only">
                          {role.name} {on ? "has" : "does not have"} {c.label}
                        </span>
                      </button>
                    </TD>
                  );
                })}

                <TD className="text-center text-muted-foreground">
                  {(() => {
                    /**
                     * ── A RETIRED AGENT IS NOT REACH (2026-09-02) ────────────
                     *
                     * This cell joined the raw keys, so every role read "mira,
                     * records, tickets, renewals, hosting, domains, ssl,
                     * troubleshooting" — one live agent and SEVEN retired since
                     * 16.F.27. The page was called outdated and the page was
                     * the thing at fault: those rows are deliberately kept as
                     * the rollback record, and rendering them as current reach
                     * is what made them look stale.
                     *
                     * Live agents are named, retired ones are COUNTED and said
                     * out loud. Hiding them entirely would make the rollback
                     * record invisible, which is the opposite mistake.
                     */
                    const keys = assistantsByRole[role.key] ?? [];
                    const meta = new Map(assistants.map((a) => [a.key, a]));
                    const live = keys.filter((k) => meta.get(k)?.status === "active");
                    const gone = keys.length - live.length;
                    const retiredNote =
                      gone > 0 ? `${gone} retired link${gone === 1 ? "" : "s"} kept for rollback` : "";

                    /**
                     * NO AGENT IS A REAL STATE WITH A REAL FIX, not a dash.
                     * 0109 made this deliberate: a new role reaches nothing
                     * until somebody grants it, precisely so an auto-grant
                     * cannot silently hand every role whatever the create
                     * function hardcoded. Its own words — "the refusal names
                     * its own fix". A bare em dash turned that decision into
                     * what looks like a gap, which is exactly how the three
                     * roles created this morning read as broken.
                     */
                    if (!live.length) {
                      /**
                       * ── AND A ROLE THAT HOLDS NOTHING REACHES NOTHING ON
                       *    PURPOSE — caught before shipping ────────────────
                       *
                       * `suspended` is the case: a system role with zero
                       * capabilities, whose entire job is that its holders can
                       * do nothing. Telling an administrator to "grant it an
                       * agent" would be advice to break the one role that
                       * exists to refuse — and CLAUDE.md records five people
                       * parked there deliberately, the outside agencies the
                       * sync rule keeps off the whitelist.
                       *
                       * Decided on the DATA (holds no capability) rather than
                       * on the key `suspended`, so a second inert role added
                       * later is described correctly without editing this.
                       */
                      const holdsNothing = !capabilities.some((c) =>
                        has.has(`${role.key}|${c.key}`)
                      );
                      if (holdsNothing) {
                        return (
                          <span className="text-muted-foreground">
                            reaches no agent, by design — this role holds no capabilities
                          </span>
                        );
                      }
                      return (
                        <span className="text-warning-foreground">
                          reaches no agent — grant it on the agent&rsquo;s own page
                          {retiredNote ? ` (${retiredNote})` : ""}
                        </span>
                      );
                    }
                    return (
                      <>
                        {live.map((k) => meta.get(k)?.name ?? k).join(", ")}
                        {retiredNote ? (
                          <span className="text-muted-foreground"> · {retiredNote}</span>
                        ) : null}
                      </>
                    );
                  })()}
                </TD>
                <TD className="text-center tabular">{peopleByRole[role.key] ?? 0}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
        </TableWrap>
      </Panel>

      {creating ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (newName.trim()) send({ action: "create_role", name: newName.trim() }, `${newName.trim()} created`);
            setNewName("");
            setCreating(false);
          }}
          className="mt-4 flex flex-wrap items-center gap-2"
        >
          <Input
            autoFocus
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Role name, e.g. Renewals Team"
            aria-label="New role name"
            className="w-52"
          />
          <Button size="sm" type="submit" disabled={busy || !newName.trim()}>
            Create
          </Button>
          <Button size="sm" type="button" variant="ghost" onClick={() => setCreating(false)}>
            Cancel
          </Button>
        </form>
      ) : (
        <Button variant="outline" size="sm" className="mt-4" onClick={() => setCreating(true)}>
          <Plus className="size-4" /> New role
        </Button>
      )}
    </>
  );
}
