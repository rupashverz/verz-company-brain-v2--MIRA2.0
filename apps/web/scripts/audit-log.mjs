/**
 * Mirrors apps/web/lib/audit.ts's writeAuditLog() — same audit_logs table
 * shape, same convention ("every write the AI or an automation makes
 * should be paired with this"). Not a direct import: these scripts run as
 * plain Node outside the Next.js/TS module system, and lib/audit.ts pulls
 * in lib/supabase.ts's Next.js-flavoured env handling. Small enough to keep
 * one clearly-commented copy here rather than force a shared build step for
 * three sync scripts. Keep this in sync with lib/audit.ts if that shape
 * ever changes.
 */
export async function writeAuditLog(supabase, entry) {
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
    console.error("[audit] failed to write audit log", error, entry);
  }
}
