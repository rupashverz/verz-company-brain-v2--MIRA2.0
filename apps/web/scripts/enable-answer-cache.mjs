// 16.A.16 — flip BRAIN_ANSWER_CACHE from null (off) to 'on', through the same
// admin_audited_write() RPC /api/admin/settings uses, so this write leaves the
// identical audit trail a real console click would: an audit_logs row naming
// what changed and why, not a bare UPDATE the audit table never learns about.
// One-off, not added to package.json — the setting is now on the Settings
// screen and does not need a script to change it again.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

const here = path.dirname(fileURLToPath(import.meta.url));
const env = {};
for (const line of fs.readFileSync(path.resolve(here, "../.env.local"), "utf8").split(/\r?\n/)) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}

// Every script that writes to this database asserts its target first — CLAUDE.md.
if (env.NEXT_PUBLIC_SUPABASE_URL !== "https://jevlmkmfchxuwpuehmgy.supabase.co") {
  console.error("REFUSING: not v2");
  process.exit(2);
}

const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);

const { data: before, error: beforeErr } = await sb
  .from("settings")
  .select("key,value,is_security")
  .eq("key", "BRAIN_ANSWER_CACHE")
  .single();
if (beforeErr) throw beforeErr;
console.log("before:", JSON.stringify(before));
if (before.value === "on") {
  console.log("already on — nothing to do");
  process.exit(0);
}

const { data, error } = await sb.rpc("admin_audited_write", {
  p_action: "update",
  p_table: "settings",
  p_where: { key: "BRAIN_ANSWER_CACHE" },
  p_set: { value: "on", updated_by: null },
  p_actor_type: "system",
  p_actor_id: "enable-answer-cache.mjs (16.A.16, Rupash's instruction 2026-08-26)",
  p_entity_table: "settings",
  p_entity_id: "BRAIN_ANSWER_CACHE",
  p_audit_action: "update",
  p_before: { value: before.value },
  p_after: { value: "on", is_security: before.is_security },
});
if (error) throw error;
console.log("rpc result:", JSON.stringify(data));

const { data: after, error: afterErr } = await sb
  .from("settings")
  .select("key,value,updated_at,updated_by")
  .eq("key", "BRAIN_ANSWER_CACHE")
  .single();
if (afterErr) throw afterErr;
console.log("after:", JSON.stringify(after));

const { data: auditRow, error: auditErr } = await sb
  .from("audit_logs")
  .select("id,actor_type,actor_id,entity_table,entity_id,action,before,after,created_at")
  .eq("entity_table", "settings")
  .eq("entity_id", "BRAIN_ANSWER_CACHE")
  .order("created_at", { ascending: false })
  .limit(1)
  .single();
if (auditErr) throw auditErr;
console.log("audit row:", JSON.stringify(auditRow, null, 2));
