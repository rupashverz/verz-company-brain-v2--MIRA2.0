#!/usr/bin/env node
/**
 * MEASURE, BEFORE BUILDING 16.E.18 — persistent memory.
 *
 * READ-ONLY. Same discipline as scripts/teaching-measure.mjs (16.E.9) and
 * scripts/corpus-measure.mjs: a quoted figure is stale until re-checked
 * against what is live right now, not trusted from the roadmap's own prose.
 *
 * Three questions:
 *
 *   1. Does ANY memory-shaped table already exist? teaching-measure.mjs
 *      already probed session_memory/persistent_memory/agent_memory/memories
 *      on 2026-08-24 and found none (PGRST205 on all four). Re-probed here,
 *      plus a wider candidate list (entity_memory, client_notes,
 *      employee_notes, client_beliefs) in case something landed under a
 *      different name since.
 *   2. What is `ai_conversations`'s real row count right now? The roadmap
 *      item quotes 605 — 16.A.11.1 already re-measured that to 605 on
 *      2026-08-23, and it has had at least eight further waves of eval runs
 *      and live traffic since then.
 *   3. Which capability actually gates the entity-lookup tools
 *      (client_360/website_360/find_client/search_clients), read from
 *      `permissions` rather than assumed — and which real role today holds a
 *      tool set without it, for use as the adversarial "downgraded asker" in
 *      the eval (the same role 16.E.17.2's proof used).
 *
 *   node scripts/memory-measure.mjs
 *   node scripts/memory-measure.mjs --json
 */
import { v2Client, loadEnvLocal, selectAll } from "./corpus-measure.mjs";

const JSON_OUT = process.argv.includes("--json");

/** Same probe as teaching-measure.mjs's tableProbe — see that file's header
 * for why `head:true` cannot be used here (PGRST205 vs. a false "0 rows"). */
async function tableProbe(sb, table) {
  const { data, error, count } = await sb.from(table).select("id", { count: "exact" }).limit(1);
  if (!error) return { exists: true, count: count ?? data.length };
  if (error.code === "PGRST205" || /schema cache/i.test(error.message) || /relation .* does not exist/i.test(error.message)) {
    return { exists: false, count: 0 };
  }
  throw new Error(`probing ${table}: [${error.code}] ${error.message}`);
}

async function main() {
  const env = loadEnvLocal();
  const sb = v2Client(env);
  const report = {};

  // ── 1. NO MEMORY-SHAPED TABLE EXISTS YET ────────────────────────────────
  const candidates = [
    "session_memory",
    "persistent_memory",
    "agent_memory",
    "memories",
    "entity_memory",
    "client_notes",
    "employee_notes",
    "client_beliefs",
    "entity_beliefs",
  ];
  report.candidateTables = {};
  for (const t of candidates) {
    report.candidateTables[t] = await tableProbe(sb, t);
  }

  // ── 2. THE REAL CURRENT LEDGER COUNT ────────────────────────────────────
  const { count: convCount, error: convErr } = await sb
    .from("ai_conversations")
    .select("id", { count: "exact", head: false })
    .limit(1);
  if (convErr) throw new Error(`ai_conversations count: ${convErr.message}`);
  report.aiConversationsCount = convCount;

  // ── 3. WHICH CAPABILITY GATES THE ENTITY TOOLS, AND WHO LACKS IT ────────
  // assistant_tools.permission_key -> permissions.capability_key, the same
  // join access.ts's allowedToolNamesLegacy already reads.
  const { data: perms, error: permErr } = await sb
    .from("assistant_tools")
    .select("tool_name, permissions(capability_key)")
    .in("tool_name", ["client_360", "website_360", "find_client", "search_clients"]);
  if (permErr) throw new Error(`assistant_tools: ${permErr.message}`);
  report.entityToolCapabilities = (perms ?? []).map((p) => ({
    tool_name: p.tool_name,
    capability_key: p.permissions?.capability_key ?? null,
  }));

  const { data: roles, error: rolesErr } = await sb
    .from("roles")
    .select("key, role_capabilities(capability_key)");
  if (rolesErr) throw new Error(`roles: ${rolesErr.message}`);
  report.roles = (roles ?? []).map((r) => ({
    key: r.key,
    capabilities: (r.role_capabilities ?? []).map((c) => c.capability_key).sort(),
  }));

  // ── 4. TRUTH VOCABULARY, TO REUSE RATHER THAN REINVENT ──────────────────
  const { data: origins, error: originsErr } = await sb
    .from("truth_origins")
    .select("key, tier_key, name, description");
  if (originsErr) throw new Error(`truth_origins: ${originsErr.message}`);
  report.truthOrigins = origins;

  // ── 5. escalation_routes — confirm topic-scoped, not client-scoped ──────
  const { data: escRoutes, error: escErr } = await sb.from("escalation_routes").select("topic, assistant_key").limit(20);
  if (escErr) throw new Error(`escalation_routes: ${escErr.message}`);
  report.escalationRouteTopics = [...new Set((escRoutes ?? []).map((r) => r.topic))];

  // ── 6. employees / departments, for FK + adversarial-pair sanity ────────
  const employees = await selectAll(sb, "employees", "id, full_name, role_key, active", "full_name");
  report.employeesCount = employees.length;
  report.employeesByRole = employees.reduce((acc, e) => {
    acc[e.role_key ?? "(null)"] = (acc[e.role_key ?? "(null)"] ?? 0) + 1;
    return acc;
  }, {});

  if (JSON_OUT) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log("── 16.E.18 grounding ──────────────────────────────────────────");
  console.log("\n1. Candidate memory-shaped tables:");
  for (const [t, r] of Object.entries(report.candidateTables)) {
    console.log(`   ${t.padEnd(20)} ${r.exists ? `EXISTS (${r.count} rows)` : "absent (PGRST205)"}`);
  }
  console.log(`\n2. ai_conversations real count right now: ${report.aiConversationsCount}`);
  console.log("\n3. Entity-tool -> capability mapping (permissions table):");
  for (const p of report.entityToolCapabilities) console.log(`   ${p.tool_name.padEnd(16)} -> ${p.capability_key}`);
  console.log("\n   Roles and whether they hold client.records:");
  for (const r of report.roles) {
    console.log(`   ${r.key.padEnd(16)} ${r.capabilities.includes("client.records") ? "HAS client.records" : "NO client.records"}  [${r.capabilities.join(", ")}]`);
  }
  console.log("\n4. truth_origins (for provenance reuse):");
  for (const o of report.truthOrigins) console.log(`   ${o.key.padEnd(20)} tier=${o.tier_key.padEnd(18)} ${o.name}`);
  console.log(`\n5. escalation_routes topics (should be topic-scoped, never client-specific): ${report.escalationRouteTopics.join(", ")}`);
  console.log(`\n6. employees: ${report.employeesCount} total`);
  console.log(`   by role: ${JSON.stringify(report.employeesByRole)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
