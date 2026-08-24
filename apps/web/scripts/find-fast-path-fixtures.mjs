#!/usr/bin/env node
// READ-ONLY. Finds real fixture clients/websites for evals/fast-path.mjs's
// live section — a website with exactly one live domain-type service line,
// a client with exactly one active priced maintenance plan, and a client
// with a flagged primary contact. Real data drifts (a plan ends, a line gets
// renewed onto a new row), so evals/fast-path.mjs's live checks degrade to
// NOT_EXERCISED with a named reason rather than failing when a fixture no
// longer fits its shape — re-run this script to find a fresh one, then
// update the hardcoded ids at the top of evals/fast-path.mjs's section 5.
//
//   node scripts/find-fast-path-fixtures.mjs
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";

const sb = v2Client(loadEnvLocal());

// 1. A website with exactly one LIVE domain-type line, future expiry, whose
// client has a real name and exactly one website (clean expiry + name-mode fixture).
console.log("=== Candidate: single active maintenance plan with numeric bal_man_hours, priced (money fixture) ===");
{
  const { data, error } = await sb
    .from("maintenance_plans")
    .select("id, client_id, project_name, plan_type, end_date, start_date, bal_man_hours, man_hours, contract_value, website_id, clients(name)")
    .not("bal_man_hours", "is", null)
    .gt("contract_value", 0)
    .gte("end_date", new Date().toISOString().slice(0, 10))
    .limit(10);
  if (error) console.error(error);
  for (const r of data ?? []) {
    // Confirm exactly one active plan for this client.
    const { data: allPlans } = await sb
      .from("maintenance_plans")
      .select("id, end_date")
      .eq("client_id", r.client_id);
    const today = new Date().toISOString().slice(0, 10);
    const activeCount = (allPlans ?? []).filter((p) => p.end_date && p.end_date >= today).length;
    if (activeCount === 1) {
      console.log(`  client_id=${r.client_id} name=${r.clients?.name} plan=${r.project_name} bal=${r.bal_man_hours} contract_value=${r.contract_value} end=${r.end_date} (exactly 1 active plan)`);
    }
  }
}

console.log("\n=== Candidate: website with exactly one live domain-type line, future expiry ===");
{
  const { data, error } = await sb
    .from("service_lines")
    .select("id, website_id, client_id, line_type, expires_at, status, price, currency, websites(domain), clients(name)")
    .eq("line_type", "domain")
    .is("source_deleted_at", null)
    .not("expires_at", "is", null)
    .gte("expires_at", new Date().toISOString().slice(0, 10))
    .not("website_id", "is", null)
    .limit(15);
  if (error) console.error(error);
  for (const r of data ?? []) {
    const { data: siblings } = await sb
      .from("service_lines")
      .select("id")
      .eq("website_id", r.website_id)
      .eq("line_type", "domain")
      .is("source_deleted_at", null);
    if ((siblings ?? []).length === 1) {
      console.log(`  website_id=${r.website_id} domain=${r.websites?.domain} client=${r.clients?.name} expires=${r.expires_at} price=${r.price}`);
    }
  }
}

console.log("\n=== Candidate: client with a primary contact (is_primary + email) and NOT verz staff ===");
{
  const { data, error } = await sb
    .from("contacts")
    .select("id, client_id, full_name, email, phone, is_primary, is_verz_staff, clients(name)")
    .eq("is_primary", true)
    .eq("is_verz_staff", false)
    .not("email", "is", null)
    .limit(10);
  if (error) console.error(error);
  for (const r of (data ?? []).slice(0, 8)) {
    console.log(`  client_id=${r.client_id} client=${r.clients?.name} contact=${r.full_name} email=${r.email}`);
  }
}

console.log("\n=== Candidate: website with exactly one live HOSTING-type line, future expiry, resolvable by bare name too ===");
{
  const { data, error } = await sb
    .from("service_lines")
    .select("id, website_id, client_id, line_type, expires_at, status, websites(domain), clients(name)")
    .eq("line_type", "hosting")
    .is("source_deleted_at", null)
    .not("expires_at", "is", null)
    .gte("expires_at", new Date().toISOString().slice(0, 10))
    .not("website_id", "is", null)
    .limit(15);
  if (error) console.error(error);
  for (const r of data ?? []) {
    const { data: clientWebsites } = await sb.from("websites").select("id").eq("client_id", r.client_id);
    const { data: siblings } = await sb
      .from("service_lines")
      .select("id")
      .eq("website_id", r.website_id)
      .eq("line_type", "hosting")
      .is("source_deleted_at", null);
    if ((clientWebsites ?? []).length === 1 && (siblings ?? []).length === 1) {
      console.log(`  client_id=${r.client_id} client=${r.clients?.name} domain=${r.websites?.domain} expires=${r.expires_at} (client has exactly 1 website)`);
    }
  }
}

console.log("\nDone.");
