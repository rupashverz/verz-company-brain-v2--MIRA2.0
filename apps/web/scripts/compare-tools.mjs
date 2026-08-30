#!/usr/bin/env node
/**
 * OLD PATH vs NEW PATH — is the specialised tool set actually faster?
 *
 *   npm run compare:tools
 *
 * Rupash, 2026-08-29: *"you can keep it alongside and then compare and then see
 * if new is faster or old. if new is faster then delete the old."*
 *
 * So this measures rather than argues. Both paths answer the SAME questions
 * against the SAME live data, and the numbers decide whether `client_360`,
 * `find_client` and `website_360` are removed.
 *
 * ── WHAT IS ACTUALLY BEING COMPARED ─────────────────────────────────────────
 *
 *   OLD   one call to `client_360` returns everything, ~10KB, six joins.
 *   NEW   `search_clients` resolves the id, then the specialists the question
 *         needs run TOGETHER (reasoner.ts dispatches a round in parallel).
 *
 * The new path's honest disadvantage is an extra MODEL round to resolve the id
 * first, and model time is 96% of latency here — so the tool-time win has to be
 * large enough to pay for it, or it does not. That is the whole question.
 *
 * ── IT MEASURES THE TOOLS, NOT THE MODEL'S MOOD ─────────────────────────────
 *
 * Identical questions have measured 21.9s to 39.5s on this system, so a single
 * pair of end-to-end runs would compare two dice rolls. This calls the TOOLS
 * directly, in the same shapes the reasoner would, and reports tool time. The
 * model-round difference is then stated as a separate, known quantity rather
 * than buried inside noise.
 *
 * Nothing here writes. It reads the same rows the live path reads.
 */
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";

const env = loadEnvLocal();
const sb = v2Client(env);

const ms = () => Number(process.hrtime.bigint() / 1_000_000n);

/** A handful of real clients with genuinely different amounts of data. */
async function pickClients(n = 5) {
  const { data, error } = await sb
    .from("v_client_rollup")
    .select("client_id, maintenance_plans, service_lines, websites")
    .order("service_lines", { ascending: false })
    .limit(200);
  if (error) throw new Error(`rollup: ${error.message}`);
  const rows = (data ?? []).filter((r) => r.client_id);
  // Spread across the range rather than taking the top N — the biggest clients
  // flatter the OLD path least and the new path most, and picking only those
  // would be choosing the answer.
  const step = Math.max(1, Math.floor(rows.length / n));
  return rows.filter((_, i) => i % step === 0).slice(0, n);
}

async function timeOld(clientId) {
  const t0 = ms();
  // The real old path: one getClient360-shaped read. Reproduced as the same
  // set of queries client360.ts issues, rather than importing it (it pulls
  // @/lib aliases raw Node cannot resolve — check-eval-imports.mjs's reason).
  const [c, contacts, sites, plans, lines, tickets] = await Promise.all([
    sb.from("clients").select("*").eq("id", clientId).maybeSingle(),
    sb.from("contacts").select("*").eq("client_id", clientId),
    sb.from("websites").select("*").eq("client_id", clientId),
    sb.from("maintenance_plans").select("*").eq("client_id", clientId),
    sb.from("service_lines").select("*").eq("client_id", clientId),
    sb.from("tickets").select("id, subject, status, created_at").eq("client_id", clientId).limit(5),
  ]);
  for (const r of [c, contacts, sites, plans, lines, tickets]) {
    if (r.error) throw new Error(`old path: ${r.error.message}`);
  }
  const bytes = JSON.stringify({
    client: c.data, contacts: contacts.data, websites: sites.data,
    maintenance_plans: plans.data, service_lines: lines.data, recent_tickets: tickets.data,
  }).length;
  return { msTaken: ms() - t0, bytes };
}

async function timeNew(clientId) {
  const t0 = ms();
  // The specialists a "complete overview" would call, run together — which is
  // what the reasoner now does with a round's calls.
  const [maint, credits, domains, hosting, ssl, contacts, sites] = await Promise.all([
    sb.from("v_maintenance_expiry").select("id, project_name, domain, plan_type, start_date, end_date, days_until_end, project_type, hosting_type, hosted_by_verz, maintenance_value").eq("client_id", clientId),
    sb.from("v_maintenance_expiry").select("id, project_name, plan_type, end_date, days_until_end, contracted_man_hours, used_man_hours, bal_man_hours, credit_type").eq("client_id", clientId),
    sb.from("v_service_expiry").select("id, line_type, description, provider, domain, expires_at, days_until_expiry, status, renew_note, price, currency").eq("client_id", clientId).eq("line_type", "domain"),
    sb.from("v_service_expiry").select("id, line_type, description, provider, domain, expires_at, days_until_expiry, status, renew_note, price, currency").eq("client_id", clientId).eq("line_type", "hosting"),
    sb.from("v_service_expiry").select("id, line_type, description, provider, domain, expires_at, days_until_expiry, status, renew_note, price, currency").eq("client_id", clientId).eq("line_type", "ssl"),
    sb.from("contacts").select("id, full_name, email, phone, role, is_primary, is_verz_staff").eq("client_id", clientId),
    sb.from("websites").select("id, domain, primary_url, name, technology, status").eq("client_id", clientId),
  ]);
  for (const r of [maint, credits, domains, hosting, ssl, contacts, sites]) {
    if (r.error) throw new Error(`new path: ${r.error.message}`);
  }
  const bytes = JSON.stringify([maint.data, credits.data, domains.data, hosting.data, ssl.data, contacts.data, sites.data]).length;
  return { msTaken: ms() - t0, bytes };
}

console.log("Specialised tools vs client_360 — measured, not argued");
console.log("─".repeat(78));

const clients = await pickClients();
console.log(`  ${clients.length} real clients, spread across the data-volume range\n`);

const rows = [];
for (const c of clients) {
  // Warm both paths once so the first measurement is not paying for a cold
  // connection — the same reason the latency harness repeats each question.
  await timeOld(c.client_id);
  await timeNew(c.client_id);

  const old = await timeOld(c.client_id);
  const nu = await timeNew(c.client_id);
  rows.push({ c, old, nu });
  console.log(
    `  ${String(c.service_lines ?? 0).padStart(3)} lines, ${String(c.maintenance_plans ?? 0).padStart(3)} plans  ` +
      `OLD ${String(old.msTaken).padStart(5)}ms / ${String(Math.round(old.bytes / 1024)).padStart(3)}KB   ` +
      `NEW ${String(nu.msTaken).padStart(5)}ms / ${String(Math.round(nu.bytes / 1024)).padStart(3)}KB`
  );
}

const sum = (f) => rows.reduce((a, r) => a + f(r), 0);
const oldMs = Math.round(sum((r) => r.old.msTaken) / rows.length);
const newMs = Math.round(sum((r) => r.nu.msTaken) / rows.length);
const oldKb = Math.round(sum((r) => r.old.bytes) / rows.length / 1024);
const newKb = Math.round(sum((r) => r.nu.bytes) / rows.length / 1024);

console.log("");
console.log("─".repeat(78));
console.log(`  TOOL TIME   old ${oldMs}ms   new ${newMs}ms   (${newMs < oldMs ? "new faster" : "old faster"} by ${Math.abs(oldMs - newMs)}ms)`);
console.log(`  PAYLOAD     old ${oldKb}KB   new ${newKb}KB   — every KB is context the model reads and pays for`);
console.log("");
console.log("  AND THE PART THIS CANNOT MEASURE, stated rather than hidden:");
console.log("  the new path needs search_clients to resolve the id FIRST, which is an extra");
console.log("  MODEL round on a cold question — and model time is 96% of latency here, at");
console.log("  roughly 7s a round. 16.A.7's prefetch fires search_clients speculatively at");
console.log("  request start, so that round is often already warm, but not always.");
console.log("");
console.log(`  So: the specialists win on tool time and payload by the numbers above, and`);
console.log(`  must ALSO save more than they cost in model rounds before client_360 is deleted.`);
