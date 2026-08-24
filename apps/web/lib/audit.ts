import { supabaseService } from "./supabase";

/**
 * Every write the AI or an automation makes to a Company Brain table should
 * be paired with a call to writeAuditLog(). This is what makes Phase 8
 * (AI Actions) and Phase 10 (Autonomous Maintenance) reviewable: nothing the
 * AI does is invisible. See docs/PERMISSIONS.md.
 */
export type AuditActorType = "ai" | "employee" | "system" | "n8n_workflow";

export interface AuditLogEntry {
  actorType: AuditActorType;
  actorId?: string;
  entityTable: string;
  entityId?: string;
  /**
   * `cross_department_access` (16.F.7, migration 0146) — a READ, not a
   * mutation: this employee's `department.read.<key>` grant was exercised to
   * show them a row owned by a department they do not belong to. `before`/
   * `after` are both absent for it; `metadata` carries `department_key`.
   * `audit_logs.action` has no CHECK constraint, so adding a value here is
   * documentation, not a migration — but nothing writes this one THROUGH
   * `writeAuditLog()` today. It is written via the SQL RPC
   * `log_cross_department_access()` (wrapping `admin_record_audit()`, 0076),
   * the same split `admin_audited_write()`'s callers already use for
   * 'create'/'update'/'delete' — this union stays the canonical vocabulary
   * for `audit_logs.action` regardless of which write path produced a row.
   */
  action: "create" | "update" | "delete" | "ai_action_executed" | "cross_department_access";
  before?: unknown;
  after?: unknown;
  metadata?: Record<string, unknown>;
}

/**
 * Returns whether the entry was actually recorded. §2.10.1.5.
 *
 * It used to return nothing, log to `console.error` and carry on, which meant
 * an admin action could succeed while the record of it did not exist — and the
 * conditions under which this write fails (the database refusing, a schema
 * change, a bad actor id) are exactly the conditions under which somebody will
 * later want the record. A caller that can refuse should refuse: the export
 * endpoint now does, because "we handed over the client list but did not write
 * down that we had" is the worst of the possible outcomes there.
 *
 * WHAT THIS STILL IS NOT is atomic. The mutation has already been committed by
 * the time we get here, so a caller that mutates can only report the gap, not
 * undo it. Making the pair transactional means moving both into one
 * `SECURITY DEFINER` function per action, which is real work and is tracked
 * rather than half-done here — the half-fix that reads as a fix is a shape this
 * project has met more than once.
 */
export async function writeAuditLog(entry: AuditLogEntry): Promise<boolean> {
  const supabase = supabaseService();
  const { error } = await supabase.from("audit_logs").insert({
    actor_type: entry.actorType,
    actor_id: entry.actorId ?? null,
    entity_table: entry.entityTable,
    entity_id: entry.entityId ?? null,
    action: entry.action,
    before: entry.before ?? null,
    after: entry.after ?? null,
    metadata: entry.metadata ?? null,
  });
  if (error) {
    // Audit logging failing should be loud, not silent — surface it.
    console.error("[audit] failed to write audit log", error, entry);
    return false;
  }
  return true;
}
