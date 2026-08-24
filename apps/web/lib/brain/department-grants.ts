import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * §16.F.7 — cross-department access as a capability, granted and logged.
 *
 * Thin wrappers over the two SQL primitives migration 0146 built:
 *
 *   employee_cross_department_grants(employee_id)   -- WHICH departments this
 *     person reaches ONLY through an explicit `department.read.<key>` grant,
 *     never through `employee_departments` membership or super-admin span.
 *     The narrower, grant-only sibling of `employee_department_keys()`
 *     (0123) — that function is what `department_row_visible()` actually
 *     calls to DECIDE visibility (membership + super-admin + grant, unioned);
 *     this one exists so a caller who already knows a row's `department_key`
 *     can tell whether the GRANT specifically is what made it visible, which
 *     is the fact worth logging.
 *
 *   log_cross_department_access(...)   -- writes one `audit_logs` row via
 *     `admin_record_audit()` (0076), the SAME function every admin-console
 *     mutation already writes its audit row through. Not a second logging
 *     path.
 *
 * Neither is called from anywhere on the live answering path today, and that
 * is an inherited gap, not a new one: `search_knowledge()` (0126) has always
 * taken an optional `p_employee_id`, and its own migration already recorded
 * "no caller passes an identity yet" — repeated for the closely related
 * 16.B.14 row-scope mechanism at 16.B.14.8 ("this does not yet reach the live
 * reasoner loop"). Threading a real employee id through `reasoner.ts` and
 * `app/api/brain/ask/route.ts` is that same named follow-up, not this file's
 * job. What ships here is the ready primitive — proven directly against the
 * real database in `scripts/cross-department-grant-probe.mjs`, the same way
 * `pm-scope-probe.mjs` proved 16.B.14 directly, bypassing the reasoner — so
 * the day identity threading lands, a caller ADDS these two calls rather than
 * inventing them from scratch.
 */

/** One cross-department READ: this employee, via their grant, saw this row. */
export interface CrossDepartmentAccessEvent {
  employeeId: string;
  departmentKey: string;
  entityTable: string;
  entityId: string;
  channelKey?: string | null;
}

/**
 * Which departments this person reaches ONLY via an explicit
 * `department.read.<key>` grant. Empty for almost everyone today — the
 * capability is seeded to nobody by default (0146) — and that is the correct
 * answer, not a sign the RPC is broken.
 *
 * Errors fail closed to an empty set, matching every other resolver in
 * `access.ts`: an unconfirmable grant is treated as no grant, because a
 * refusal here is visible (the caller sees no cross-department rows and can
 * investigate) where a silent grant on a database hiccup would not be.
 */
export async function getCrossDepartmentGrants(
  supabase: SupabaseClient,
  employeeId: string
): Promise<Set<string>> {
  const { data, error } = await supabase.rpc("employee_cross_department_grants", {
    p_employee_id: employeeId,
  });
  if (error) {
    console.error("[department-grants] employee_cross_department_grants failed", error);
    return new Set();
  }
  return new Set(((data ?? []) as Array<{ department_key: string }>).map((r) => r.department_key));
}

/**
 * Decide whether serving ONE row to this person is a loggable cross-
 * department access — pure and synchronous, so a caller iterating many
 * result rows for one question calls `getCrossDepartmentGrants` once and
 * this once per row, rather than a round trip each.
 *
 * Mirrors `department_row_visible()`'s (0123) own two early-out branches —
 * unowned and published rows are never a "crossing" regardless of the
 * grant set — without re-deriving its membership/super-admin logic, which
 * this function never needs: `grantedDepartmentKeys` already excludes both
 * (it comes from `employee_cross_department_grants`, not
 * `employee_department_keys`).
 *
 * Known, deliberate imprecision: if someone is BOTH a member of a department
 * AND (redundantly) holds a cross-department grant for that SAME department,
 * this returns true even though membership alone already explained the
 * access. Excluding that case exactly would need the caller to also fetch
 * membership separately — real cost for a configuration nobody would
 * reasonably create (granting a Maintenance member cross-department read
 * INTO Maintenance) and which changes no visibility outcome either way.
 */
export function isCrossDepartmentGrantAccess(
  rowDepartmentKey: string | null | undefined,
  rowSharedAt: string | null | undefined,
  grantedDepartmentKeys: Set<string>
): boolean {
  if (!rowDepartmentKey) return false; // company-owned, or unowned — no department boundary at all
  if (rowSharedAt) return false; // published company-wide — everyone sees it, not a crossing
  return grantedDepartmentKeys.has(rowDepartmentKey);
}

/**
 * Record one cross-department read. Fire-and-forget, matching `touchEmployee`
 * (access.ts) and `logAgentCall`/`logCapabilityRequest` (agent-links.ts): a
 * logging failure must never be the reason an answer is refused, delayed, or
 * computed twice.
 */
export function logCrossDepartmentAccess(supabase: SupabaseClient, event: CrossDepartmentAccessEvent): void {
  void supabase
    .rpc("log_cross_department_access", {
      p_employee_id: event.employeeId,
      p_department_key: event.departmentKey,
      p_entity_table: event.entityTable,
      p_entity_id: event.entityId,
      p_channel_key: event.channelKey ?? null,
    })
    .then(({ error }: { error: { message: string } | null }) => {
      if (error) console.error("[department-grants] log_cross_department_access failed", error);
    });
}
