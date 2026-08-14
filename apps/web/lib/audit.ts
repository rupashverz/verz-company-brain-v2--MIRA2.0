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
  action: "create" | "update" | "delete" | "ai_action_executed";
  before?: unknown;
  after?: unknown;
  metadata?: Record<string, unknown>;
}

export async function writeAuditLog(entry: AuditLogEntry) {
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
  }
}
