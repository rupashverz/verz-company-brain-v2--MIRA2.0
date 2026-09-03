"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { AlertTriangle, X, Plus } from "lucide-react";
import { cn, when, whenDate } from "@/lib/ui";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Panel } from "@/components/ui/panel";
import { useToast } from "@/components/ui/toast";
import { ExportView } from "@/components/admin/export-view";
import { ColumnPicker, useColumnVisibility, type ColumnDef } from "@/components/admin/column-visibility";
import { useConfirm } from "@/components/ui/confirm";
import {
  TableWrap,
  Table,
  THead,
  TBody,
  TR,
  TH,
  TD,
  Toolbar,
  Input,
  Select,
} from "@/components/ui/table";
import {
  type ListState,
  listHref,
  ListSearch,
  ListFilters,
  SortableTh,
  Pager,
} from "@/lib/admin/list-controls";

/**
 * Rows per page on the People screen.
 *
 * 126 people each rendering seven capability buttons is the heaviest screen in
 * the console. 25 keeps a page under a hundred interactive elements, which is
 * the difference between instant and noticeable on a laptop.
 */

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

type Adjustment = {
  employee_id: string;
  capability_key: string;
  effect: string;
  channel_key: string | null;
};
type EmailRow = { employee_id: string; email: string; is_primary: boolean; source: string };
/**
 * What a row control is handed: the change, a sentence describing it, and
 * optionally the change that reverses it. The sentence and the reverse live at
 * the CALL SITE because only it knows what "this" was.
 */
type PersonSend = (
  body: Record<string, unknown>,
  done?: string,
  undo?: { body: Record<string, unknown>; done: string }
) => void;
type Role = { key: string; name: string };
type Capability = { key: string; label: string };

/**
 * The editable half of the People screen.
 *
 * REBUILT ON THE DESIGN SYSTEM, 2026-08-17 (§2.10.5.2). The logic is unchanged
 * — the filtering, the scoped bulk selection, the capability override model and
 * every rule they encode were already right. What changed is the chrome, and
 * one thing that was not chrome:
 *
 * BELOW `md` THIS IS NOT A TABLE. Seven columns on a 375px screen is what
 * §2.1.6 meant by "the listing tables scroll sideways off the edge", and a
 * horizontal scrollbar is not a fix — it hides the capability toggles, which
 * are the entire reason somebody opens this page, behind a gesture nobody makes
 * on a page that already scrolls vertically. Each person becomes a card
 * instead. The controls are shared components so the two layouts cannot drift
 * into disagreeing about what a super admin may do.
 */
export function PeopleTable({
  employees,
  roles,
  capabilities,
  adjustments,
  emails,
  resolved,
  state,
  roleFilter,
  statusFilter,
}: {
  state: ListState;
  roleFilter: string;
  statusFilter: string;
  employees: Employee[];
  roles: Role[];
  capabilities: Capability[];
  adjustments: Adjustment[];
  emails: EmailRow[];
  resolved: Record<string, string[]>;
}) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkRole, setBulkRole] = useState("");

  // R37: these six used to be useState. They are the URL now, so a filtered
  // view is a link — which is what saved views needed and what a colleague
  // asking "which 17 people are Project Manager" can be sent.
  //
  // FILTERING STILL HAPPENS HERE, not on the server, and that is deliberate:
  // bulk selection and Export both act on the whole MATCHING set rather than
  // the visible page, so moving the filter server-side would have quietly
  // narrowed both to 25 rows. The URL contract is what R37 asked for; where the
  // rows get filtered is an implementation detail underneath it.
  const BASE = "/admin/people";
  const extra = { role: roleFilter, status: statusFilter };
  const query = state.q;
  const sortField = state.sort ?? "name";
  const sortDir = state.dir;
  const page = state.page;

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

  const pages = Math.max(1, Math.ceil(sorted.length / state.perPage));
  const safePage = Math.min(page, pages);
  const visible = sorted.slice((safePage - 1) * state.perPage, safePage * state.perPage);

  // Selection is scoped to what is on screen. "Select all" after filtering to
  // one role must not quietly also hold the 90 people the filter removed —
  // that is how a bulk action goes somewhere nobody looked.
  const visibleIds = visible.map((e) => e.id);
  const selectedVisible = visibleIds.filter((id) => selected.has(id));
  const allVisibleSelected = visibleIds.length > 0 && selectedVisible.length === visibleIds.length;

  /**
   * Clicking the active column flips its direction; clicking a different one
   * starts ascending and returns to page 1 — page 3 of a different ordering is
   * a different set of people, and landing there looks like the filter broke.
   */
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
    const roleName = roles.find((r) => r.key === bulkRole)?.name ?? "no role";
    await send(
      { action: "set_role_bulk", employeeIds: ids, roleKey: bulkRole },
      "bulk",
      `${ids.length} ${ids.length === 1 ? "person" : "people"} moved to ${roleName}.`
    );
    setSelected(new Set());
    setBulkRole("");
  }

  /**
   * One POST, and the sentence describing what it did.
   *
   * `done` is written by the CALLER because only the caller knows what
   * changed: "Poonam moved to Maintenance" is useful and "Saved" is barely
   * better than the silence this replaces. `undo` is the body that puts it
   * back, offered on the toast rather than confirmed in a dialog beforehand —
   * a dialog taxes everybody to catch the rare mistake, undo charges only the
   * person who made it.
   */
  async function send(
    body: unknown,
    key: string,
    done?: string,
    undo?: { body: Record<string, unknown>; done: string }
  ) {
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
      if (done) {
        toast.success(
          done,
          undo ? { label: "Undo", onClick: () => send(undo.body, key, undo.done) } : undefined
        );
      }
    } catch (e) {
      // The server's own sentence, not a generic one. These routes say things
      // like "That's their only address — removing it would lock them out of
      // MIRA-Web", and swallowing that behind "Something went wrong" would be
      // throwing away the most useful part of the response.
      const message = e instanceof Error ? e.message : String(e);
      setError(message);
      toast.error(message);
    } finally {
      setBusy(null);
    }
  }

  const act = (employee: Employee) => ({
    busy: busy === employee.id,
    send: ((body, done, undo) =>
      send(
        { ...body, employeeId: employee.id },
        employee.id,
        done,
        undo ? { body: { ...undo.body, employeeId: employee.id }, done: undo.done } : undefined
      )) as PersonSend,
  });

  // Rendered inside the panel header rather than floating above it, so the
  // controls visibly belong to the table they filter.
  // ---- Column visibility (2.12.19) --------------------------------------
  //
  // People is the one list in this console with genuine column pressure —
  // seven, including "Resolved capabilities", which the design system already
  // fights to keep on one line. Every other list here was measured and found
  // not to need this (§2.12.19): 3-4 columns is not enough to make a picker
  // worth pressing.
  const PEOPLE_COLUMNS: ColumnDef[] = [
    { key: "person", label: "Person", locked: true },
    { key: "role", label: "Role" },
    { key: "status", label: "Status" },
    { key: "capabilities", label: "Resolved capabilities" },
    { key: "used", label: "Used" },
    { key: "added", label: "Added" },
  ];
  const cols = useColumnVisibility("people", PEOPLE_COLUMNS);

  const toolbar = (
    <Toolbar>
        <span className="ml-auto">
          <ColumnPicker
            columns={PEOPLE_COLUMNS}
            isVisible={cols.isVisible}
            toggle={cols.toggle}
            reset={cols.reset}
            hiddenCount={cols.hiddenCount}
          />
        </span>
    </Toolbar>
  );

  // The counts on the role chips are of the WHOLE directory, not of the
  // current filter — a chip reading "Sales (7)" that changed to "(0)" once you
  // filtered by something else would be describing the filter rather than the
  // directory, which is the opposite of what a filter control is for.
  const controls = (
    <>
      <ListSearch
        basePath={BASE}
        state={state}
        placeholder="Search name or email…"
        total={employees.length}
        shown={matching.length}
        extra={extra}
      />
      <div className="mt-3">
        <ListFilters
          basePath={BASE}
          state={state}
          extra={extra}
          groups={[
            {
              key: "role",
              label: "Role",
              options: roles.map((r) => ({
                value: r.key,
                label: r.name,
                count: employees.filter((e) => e.role_key === r.key).length,
              })),
            },
            {
              key: "status",
              label: "Status",
              options: [
                { value: "active", label: "Active" },
                { value: "inactive", label: "Inactive" },
                { value: "no_lark", label: "Not linked to Lark" },
                { value: "no_email", label: "No email address" },
              ],
            },
          ]}
        />
      </div>
    </>
  );

  return (
    <>
      {controls}
      {error && (
        <div
          role="alert"
          className="mt-4 flex items-start gap-2 rounded-lg border border-danger/30 bg-danger-muted px-3 py-2 text-[13px] text-danger"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}


      {/* ---- Bulk bar, only when something is selected ---- */}
      {selectedVisible.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-brand/25 bg-brand-muted px-3 py-2 text-[13px]">
          <strong>{selectedVisible.length} selected</strong>
          <span className="text-muted-foreground">set role to</span>
          <Select value={bulkRole} onChange={(ev) => setBulkRole(ev.target.value)} aria-label="Role to apply in bulk">
            <option value="">choose…</option>
            {roles.map((r) => (
              <option key={r.key} value={r.key}>
                {r.name}
              </option>
            ))}
          </Select>
          <Button size="sm" disabled={!bulkRole || busy === "bulk"} onClick={applyBulkRole}>
            {busy === "bulk" ? "Applying…" : "Apply"}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            cancel
          </Button>
          <span className="ml-auto text-xs text-muted-foreground">
            Super admins are skipped. Per-person grants and denies are left alone.
          </span>
        </div>
      )}

      {/* ---- md and up: the table ---- */}
      <Panel
        className="mt-4 hidden md:block"
        title="Directory"
        count={`${matching.length} of ${employees.length}`}
        description="Resolved is what the person actually gets: their role, plus any per-person grants, minus any denies. Deny always wins."
        actions={
          // `matching`, not `visible`: exporting the page you happen to be on
          // is a spreadsheet of 25 arbitrary people, and the count on the
          // button is what makes the difference obvious before pressing it.
          <ExportView table="employees" ids={matching.map((e) => e.id)} />
        }
        toolbar={toolbar}
      >
        <TableWrap flush>
        <Table>
          <THead>
            <tr>
              <TH className="w-8">
                <input
                  type="checkbox"
                  checked={allVisibleSelected}
                  onChange={toggleAll}
                  aria-label="Select everyone currently shown"
                />
              </TH>
              <SortableTh label="Person" field="name" basePath={BASE} state={state} extra={extra} />
              {cols.isVisible("role") && (
                <SortableTh label="Role" field="role" basePath={BASE} state={state} extra={extra} hideBelow="sm" />
              )}
              {cols.isVisible("status") && (
                <SortableTh label="Status" field="status" basePath={BASE} state={state} extra={extra} />
              )}
              {/* 2.1.6 / 2.10.5.8 — COLUMN PRIORITY, on top of the column
                   toggle rather than instead of it. The toggle is a person's
                   choice about their own screen; this is about a screen too
                   narrow to hold the choice. Seven capability chips are the
                   widest cell here, so they go first; "Used" and "Added" are
                   secondary detail. `Person` and `Status` are never hidden —
                   one identifies the row and the other is the only cell that
                   can carry a warning, and a phone view that is quietly more
                   reassuring than the desktop one is worse than no phone
                   view. */}
              {cols.isVisible("capabilities") && <TH hideBelow="lg">Resolved capabilities</TH>}
              {cols.isVisible("used") && (
                <SortableTh label="Used" field="used" basePath={BASE} state={state} extra={extra} hideBelow="md" />
              )}
              {cols.isVisible("added") && (
                <SortableTh label="Added" field="created" basePath={BASE} state={state} extra={extra} hideBelow="md" />
              )}
            </tr>
          </THead>
          <TBody>
            {!visible.length && (
              <tr>
                <TD colSpan={2 + PEOPLE_COLUMNS.length - cols.hiddenCount} className="py-8 text-center text-muted-foreground">
                  Nobody matches that.
                </TD>
              </tr>
            )}
            {visible.map((e) => (
              <TR key={e.id} selected={selected.has(e.id)}>
                <TD>
                  <input
                    type="checkbox"
                    checked={selected.has(e.id)}
                    onChange={() => toggleOne(e.id)}
                    disabled={e.is_super_admin}
                    aria-label={`Select ${e.full_name}`}
                    title={e.is_super_admin ? "A super admin's role cannot be changed in bulk" : ""}
                  />
                </TD>
                <TD>
                  <PersonIdentity
                    employee={e}
                    emails={emails.filter((m) => m.employee_id === e.id)}
                    {...act(e)}
                  />
                </TD>
                {cols.isVisible("role") && (
                  <TD hideBelow="sm">
                    <RoleControl employee={e} roles={roles} {...act(e)} />
                  </TD>
                )}
                {cols.isVisible("status") && (
                  <TD className="whitespace-nowrap">
                    <ActiveControl employee={e} {...act(e)} />
                  </TD>
                )}
                {cols.isVisible("capabilities") && (
                  <TD hideBelow="lg">
                    <CapabilityToggles
                      compact
                      employee={e}
                      capabilities={capabilities}
                      resolved={resolved[e.id] ?? []}
                      adjustmentFor={adjustmentFor}
                      {...act(e)}
                    />
                  </TD>
                )}
                {cols.isVisible("used") && (
                  <TD hideBelow="md" className="whitespace-nowrap text-muted-foreground">
                    <Usage employee={e} />
                  </TD>
                )}
                {cols.isVisible("added") && (
                  <TD hideBelow="md" className="whitespace-nowrap text-xs text-muted-foreground">
                    <History employee={e} />
                  </TD>
                )}
              </TR>
            ))}
          </TBody>
        </Table>
        </TableWrap>
      </Panel>

      {/* ---- below md: one card per person ---- */}
      <div className="mt-4 flex flex-col gap-2 md:hidden">
        {!visible.length && (
          <p className="py-8 text-center text-sm text-muted-foreground">Nobody matches that.</p>
        )}
        {visible.map((e) => (
          <div
            key={e.id}
            className={cn(
              "rounded-lg border bg-card p-3",
              selected.has(e.id) && "border-brand/40 bg-brand-muted/40"
            )}
          >
            <div className="flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-1"
                checked={selected.has(e.id)}
                onChange={() => toggleOne(e.id)}
                disabled={e.is_super_admin}
                aria-label={`Select ${e.full_name}`}
              />
              <div className="min-w-0 flex-1">
                <PersonIdentity
                  employee={e}
                  emails={emails.filter((m) => m.employee_id === e.id)}
                  {...act(e)}
                />
              </div>
              <ActiveControl employee={e} {...act(e)} />
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2 border-t pt-3">
              <RoleControl employee={e} roles={roles} {...act(e)} />
              <span className="ml-auto text-xs text-muted-foreground">
                <Usage employee={e} />
              </span>
            </div>

            <div className="mt-3">
              <CapabilityToggles
                employee={e}
                capabilities={capabilities}
                resolved={resolved[e.id] ?? []}
                adjustmentFor={adjustmentFor}
                {...act(e)}
              />
            </div>

            <div className="mt-2 text-xs text-muted-foreground">
              <History employee={e} />
            </div>
          </div>
        ))}
      </div>

      <Pager basePath={BASE} state={state} total={sorted.length} extra={extra} />

      <AddPerson
        roles={roles}
        busy={busy === "new"}
        onAdd={(p) => send({ action: "add_person", ...p }, "new", `${p.fullName} added.`)}
      />

      <p className="mt-5 max-w-3xl text-xs leading-relaxed text-muted-foreground">
        Click a capability to override it for one person. An orange outline means an override is in
        force — click again to clear it and fall back to whatever the role says.
      </p>
    </>
  );
}

/* ------------------------------------------------------------------------- */
/* Shared controls. Written once so the table and the card layout cannot come  */
/* to disagree about what a super admin may do.                                */
/* ------------------------------------------------------------------------- */

/**
 * Two lines, never five.
 *
 * This cell is what made a row 111px tall: a name, then every email address on
 * its own line, then an "+ email" control, then a Lark warning. All of it is
 * worth having and almost none of it is worth reading on every row of a list of
 * 126 people. So the primary address shows, the rest collapse behind "+2", and
 * the editing controls appear when you open them. Nothing was removed.
 */
function PersonIdentity({
  employee: e,
  emails,
  busy,
  send,
}: {
  employee: Employee;
  emails: EmailRow[];
  busy: boolean;
  send: PersonSend;
}) {
  const [open, setOpen] = useState(false);
  const primary = emails.find((m) => m.is_primary) ?? emails[0];
  const others = emails.length - (primary ? 1 : 0);

  return (
    <div className="min-w-0">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Link
          href={`/admin/people/${e.id}`}
          className="truncate font-medium text-brand hover:underline"
        >
          {e.full_name}
        </Link>
        {e.is_super_admin && (
          <Badge tone="success" dot={false}>
            super admin
          </Badge>
        )}
        {!e.active && (
          <Badge tone="danger" dot={false}>
            inactive
          </Badge>
        )}
        {!e.lark_open_id && (
          <Badge
            tone="warning"
            dot={false}
            title="MIRA identifies people by open_id; without one this person cannot be recognised in Lark"
          >
            no Lark id
          </Badge>
        )}
      </div>

      <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
        {primary ? (
          <span className="truncate">{primary.email}</span>
        ) : (
          <span className="text-warning-foreground">no email</span>
        )}
        {(others > 0 || !open) && (
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="shrink-0 text-brand hover:underline"
            aria-expanded={open}
          >
            {open ? "hide" : others > 0 ? `+${others}` : "edit"}
          </button>
        )}
      </div>

      {open && (
        <EmailList emails={emails} busy={busy} onChange={(action, email) => send({ action, email })} />
      )}
    </div>
  );
}

/**
 * A SUPER ADMIN HAS NO ROLE DROPDOWN AT ALL.
 *
 * Rupash, 2026-08-16: "No need of role dropdown as it should be non-editable."
 * A disabled control still invites the click and then refuses it; showing what
 * is true instead is the honest version. Also refused by the API and by a
 * database trigger (0055), because the control not being on screen is not a
 * security boundary.
 */
function RoleControl({
  employee: e,
  roles,
  busy,
  send,
}: {
  employee: Employee;
  roles: Role[];
  busy: boolean;
  send: PersonSend;
}) {
  if (e.is_super_admin) {
    return (
      <span
        className="text-xs text-muted-foreground"
        title="A super admin holds every capability and their role cannot be changed. Remove the super-admin flag first, deliberately, if that is really what you mean."
      >
        Super Admin <span className="text-muted-foreground/60">· fixed</span>
      </span>
    );
  }
  return (
    <Select
      value={e.role_key ?? ""}
      disabled={busy}
      aria-label={`Role for ${e.full_name}`}
      onChange={(ev) => {
        const nextKey = ev.target.value;
        const name = (k: string | null) => roles.find((r) => r.key === k)?.name ?? "no role";
        send(
          { action: "set_role", roleKey: nextKey },
          `${e.full_name} moved to ${name(nextKey)}`,
          {
            body: { action: "set_role", roleKey: e.role_key ?? "" },
            done: `${e.full_name} moved back to ${name(e.role_key)}`,
          }
        );
      }}
    >
      <option value="">— none —</option>
      {roles.map((r) => (
        <option key={r.key} value={r.key}>
          {r.name}
        </option>
      ))}
    </Select>
  );
}

/**
 * Active / inactive, with what it actually means spelled out.
 *
 * "Inactive" and "Suspended" both refuse everything and are not the same thing:
 * inactive means not here (the resolver never finds them, MIRA says "you're not
 * on the staff list"), suspended means here but not allowed. Saying so on the
 * control is cheaper than explaining it every time somebody asks.
 *
 * The reason is asked for in a real dialog rather than a `window.prompt`,
 * which could not state the consequences and could not be styled or trapped
 * for focus. Deactivating asks; activating does not, because turning somebody
 * back on is not a decision anyone regrets.
 */
function ActiveControl({
  employee: e,
  busy,
  send,
}: {
  employee: Employee;
  busy: boolean;
  send: PersonSend;
}) {
  const confirmAction = useConfirm();
  return (
    <div>
      <button
        type="button"
        disabled={busy || e.is_super_admin}
        onClick={async () => {
          // Deactivating asks; activating does not. Turning somebody back ON
          // is not a decision anyone regrets, and a dialog on both would be
          // the ceremony that teaches people to click through the one that
          // matters.
          let note = "";
          if (e.active) {
            const result = await confirmAction({
              title: `Deactivate ${e.full_name}?`,
              confirmLabel: "Deactivate",
              consequences: [
                "MIRA will tell them they are not on the Verz staff list.",
                "To keep them visible but blocked instead, set the Suspended role.",
                "The nightly Lark sync stops managing this person until you hand them back.",
              ],
              prompt: {
                label: "Why? Optional, and the only thing that answers “why is this person off” in six months.",
                placeholder: "left the company, contractor finished…",
              },
            });
            if (!result) return;
            note = result.value;
          }
          send(
            { action: "set_active", active: !e.active, note },
            e.active
              ? `${e.full_name} deactivated. MIRA will say they are not on the staff list.`
              : `${e.full_name} activated.`,
            {
              body: { action: "set_active", active: e.active, note: "" },
              done: `${e.full_name} ${e.active ? "reactivated" : "deactivated"} again.`,
            }
          );
        }}
        title={
          e.is_super_admin
            ? "A super admin cannot be deactivated — that is what stops everyone being locked out."
            : e.active
              ? "Deactivate. The nightly Lark sync will stop managing this person."
              : "Activate."
        }
        className={cn(
          "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium transition-colors",
          e.active
            ? "border-success/25 bg-success-muted text-success"
            : "border-danger/25 bg-danger-muted text-danger",
          e.is_super_admin ? "cursor-default" : "hover:opacity-80"
        )}
      >
        <span
          aria-hidden
          className={cn("size-1.5 rounded-full", e.active ? "bg-success" : "bg-danger")}
        />
        {e.active ? "Active" : "Inactive"}
      </button>
      {e.active_locked && (
        <div className="mt-1 text-[10px] text-warning-foreground" title={e.active_note ?? ""}>
          set by hand ·{" "}
          <button
            type="button"
            onClick={() =>
              send(
                { action: "unlock_active" },
                `${e.full_name} handed back to the nightly Lark sync.`
              )
            }
            className="text-brand hover:underline"
            title="Hand this person back to the nightly Lark sync."
          >
            hand back to sync
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * COMPACT ON THE TABLE, FULL ON THE CARD, and this is the change that fixed the
 * row height rather than the ones that looked like they would.
 *
 * Measured after the first attempt: the row was still 139px, and 122px of it
 * was this one cell — seven word-chips ("Client records", "Support tickets", …)
 * wrapping four deep in a 245px column. The identity cell I had just compressed
 * was 40px. So the tall thing was never the thing that looked tall.
 *
 * Seven squares on one line is 24px, and across twenty-five rows it is also
 * EASIER to read than the words were: the same seven positions every row, so a
 * person with an unusual set is a pattern that stands out instead of a
 * paragraph you have to parse. Every square keeps its own title and
 * screen-reader label naming the capability, so nothing is hidden behind
 * position alone, and the count beside them says what the pattern adds up to.
 */
function CapabilityToggles({
  employee: e,
  capabilities,
  resolved,
  adjustmentFor,
  busy,
  send,
  compact,
}: {
  employee: Employee;
  capabilities: Capability[];
  resolved: string[];
  adjustmentFor: (employeeId: string, capabilityKey: string) => Adjustment | undefined;
  busy: boolean;
  send: PersonSend;
  compact?: boolean;
}) {
  if (compact) {
    return (
      <div className="flex items-center gap-1.5">
        <div className="flex gap-1">
          {capabilities.map((c) => {
            const on = resolved.includes(c.key);
            const adj = adjustmentFor(e.id, c.key);
            return (
              <button
                key={c.key}
                type="button"
                disabled={busy || e.is_super_admin}
                aria-pressed={on}
                title={
                  e.is_super_admin
                    ? `${c.label} — a super admin always holds everything`
                    : adj
                      ? `${c.label} — per-person ${adj.effect}, click to clear`
                      : on
                        ? `${c.label} — from the role, click to deny for this person`
                        : `${c.label} — not in the role, click to grant for this person`
                }
                onClick={() =>
                  send({
                    action: adj ? "clear_adjustment" : on ? "deny" : "grant",
                    capabilityKey: c.key,
                  })
                }
                className={cn(
                  "size-4 rounded-[3px] border transition-colors",
                  on ? "border-success/40 bg-success/70" : "border-border bg-muted",
                  adj && "ring-2 ring-warning/60",
                  e.is_super_admin ? "cursor-default opacity-70" : "hover:opacity-70"
                )}
              >
                <span className="sr-only">
                  {c.label}: {on ? "granted" : "not granted"}
                  {adj ? ` (per-person ${adj.effect})` : ""}
                </span>
              </button>
            );
          })}
        </div>
        <span className="text-[11px] text-muted-foreground tabular">
          {resolved.length}/{capabilities.length}
        </span>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap gap-1.5">
      {capabilities.map((c) => {
        const on = resolved.includes(c.key);
        const adj = adjustmentFor(e.id, c.key);
        return (
          <button
            key={c.key}
            type="button"
            disabled={busy || e.is_super_admin}
            aria-pressed={on}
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
              send({
                action: adj ? "clear_adjustment" : on ? "deny" : "grant",
                capabilityKey: c.key,
              })
            }
            className={cn(
              "rounded-full border px-2 py-0.5 text-[11px] transition-colors",
              on
                ? "border-success/25 bg-success-muted text-success"
                : "border-border bg-muted text-muted-foreground",
              // The override outline has to beat both states above, because
              // "this was set for this person" is the thing you are scanning
              // for, not whether it happens to be on.
              adj && "border-warning ring-1 ring-warning/40",
              e.is_super_admin ? "cursor-default opacity-70" : "hover:opacity-80"
            )}
          >
            {c.label}
            {adj && (
              <span className="ml-0.5 font-medium text-warning-foreground">
                {adj.effect === "deny" ? "−" : "+"}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function Usage({ employee: e }: { employee: Employee }) {
  if (!e.question_count) return <span className="text-muted-foreground/60">never</span>;
  return (
    <>
      <span className="tabular">{e.question_count}</span>
      <div className="text-[11px] text-muted-foreground/70">{e.last_seen_at ? whenDate(e.last_seen_at) : ""}</div>
    </>
  );
}

/**
 * When this person appeared, and when their record last changed.
 *
 * Rupash: "all listing pages should have info like when added, when modified."
 * Most of these arrived in one afternoon from the Lark sync, so "added" is
 * mostly the same date — the useful one is "changed", which is how you spot a
 * record somebody touched by hand.
 */
function History({ employee: e }: { employee: Employee }) {
  return (
    <>
      <Link
        href={`/admin/platform/history?table=employees&id=${e.id}`}
        className="text-brand hover:underline"
        title="Everything that has ever happened to this record"
      >
        {e.created_at ? whenDate(e.created_at) : "history"}
      </Link>
      {/* Compared as SINGAPORE days, not by slicing the UTC string. A record
          created at 23:00 and edited at 00:30 SGT is two different days here
          and one in UTC, so the slice hid the "changed" line on exactly the
          evening edits most worth seeing. */}
      {e.updated_at && whenDate(e.updated_at) !== whenDate(e.created_at) && (
        <div title={`Record last changed ${when(e.updated_at)}`}>
          changed {whenDate(e.updated_at)}
        </div>
      )}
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
  emails,
  busy,
  onChange,
}: {
  emails: { email: string; is_primary: boolean; source: string }[];
  busy: boolean;
  onChange: (action: "add_email" | "remove_email", email: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [value, setValue] = useState("");

  return (
    <div className="mt-0.5 text-[11px] text-muted-foreground">
      {emails.length === 0 && <div className="text-warning-foreground">no email</div>}
      {emails.map((m) => (
        <div key={m.email} className="flex items-center gap-1">
          <span className={m.is_primary ? "text-foreground/80" : ""}>{m.email}</span>
          {m.source === "lark" && (
            <span className="text-muted-foreground/60" title="From the Lark directory — a sync will keep it">
              ·lark
            </span>
          )}
          {emails.length > 1 && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onChange("remove_email", m.email)}
              aria-label={`Remove ${m.email}`}
              title="Remove this address"
              className="text-danger/70 hover:text-danger"
            >
              <X className="size-3" />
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
          className="mt-1"
        >
          <Input
            autoFocus
            value={value}
            onChange={(ev) => setValue(ev.target.value)}
            onBlur={() => !value && setAdding(false)}
            placeholder="another@verzdesign.com"
            aria-label="Additional email address"
            className="h-7 w-48 text-[11px]"
          />
        </form>
      ) : (
        <button
          type="button"
          disabled={busy}
          onClick={() => setAdding(true)}
          title="Add another address for this person — any of them will sign them in"
          className="mt-1 inline-flex items-center gap-0.5 text-brand hover:underline"
        >
          <Plus className="size-3" /> email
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
  roles: Role[];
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
      <Button variant="outline" size="sm" className="mt-5" onClick={() => setOpen(true)}>
        <Plus className="size-4" /> Add person
      </Button>
    );
  }

  return (
    <form
      onSubmit={(ev) => {
        ev.preventDefault();
        if (!fullName.trim()) return;
        onAdd({ fullName, email, larkOpenId, roleKey });
        setFullName("");
        setEmail("");
        setLarkOpenId("");
        setRoleKey("");
        setOpen(false);
      }}
      className="mt-5 rounded-lg border bg-card p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Input
          required
          autoFocus
          value={fullName}
          onChange={(ev) => setFullName(ev.target.value)}
          placeholder="Full name"
          aria-label="Full name"
          className="w-44"
        />
        <Input
          type="email"
          value={email}
          onChange={(ev) => setEmail(ev.target.value)}
          placeholder="name@verzdesign.com"
          aria-label="Email address"
          className="w-56"
        />
        <Input
          value={larkOpenId}
          onChange={(ev) => setLarkOpenId(ev.target.value)}
          placeholder="Lark open_id (optional)"
          aria-label="Lark open id"
          className="w-52"
        />
        <Select value={roleKey} onChange={(ev) => setRoleKey(ev.target.value)} aria-label="Role">
          <option value="">— no role —</option>
          {roles.map((r) => (
            <option key={r.key} value={r.key}>
              {r.name}
            </option>
          ))}
        </Select>
        <Button size="sm" type="submit" disabled={busy || !fullName.trim()}>
          {busy ? "Adding…" : "Add"}
        </Button>
        <Button size="sm" type="button" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        The Lark id is optional. It arrives by itself the first time that person messages MIRA, and
        is only needed for Lark — MIRA-Web matches on email.
      </p>
    </form>
  );
}
