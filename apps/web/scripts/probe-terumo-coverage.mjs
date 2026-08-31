/**
 * PROBE — how did MIRA come to call a renewed site "lapsed"?
 *
 *   node scripts/probe-terumo-coverage.mjs
 *
 * Rupash, 2026-08-31, after asking about Terumo renewals: *"this is wrong data
 * as client renewed all sites and just confirmed last month and starting from
 * 1 sep 2026."*
 *
 * MIRA listed seven Terumo client records and derived Australia, Vietnam and
 * Korea as **lapsed** — while the group had in fact renewed every site as one
 * bundle, recorded as a single maintenance plan sitting under a DIFFERENT
 * client record. Each row was read in isolation and each row was individually
 * correct; the conclusion was wrong.
 *
 * This measures the shape of that, rather than arguing about it:
 *
 *   1. every client record whose name or websites look like Terumo
 *   2. every maintenance plan under each, with its dates
 *   3. **which websites the bundled plan actually covers, and which client
 *      record owns each of those websites**
 *
 * (3) is the question that matters. If a plan under client A covers websites
 * owned by client B, then "is this site covered?" cannot be answered from
 * client B's own rows — and nothing in `client_360` looks across that line.
 *
 * Read-only.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const env = {};
for (const line of fs.readFileSync(path.resolve(here, "..", ".env.local"), "utf8").split("\n")) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
  if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
}
const U = env.NEXT_PUBLIC_SUPABASE_URL;
const K = env.SUPABASE_SERVICE_ROLE_KEY;
if (!/jevlmkmfchxuwpuehmgy/.test(U ?? "")) {
  console.error("REFUSING: not the v2 project.");
  process.exit(2);
}
const get = async (p) => {
  const r = await fetch(`${U}/rest/v1/${p}`, { headers: { apikey: K, authorization: `Bearer ${K}` } });
  if (!r.ok) {
    console.error(`query failed: ${r.status} ${await r.text()}`);
    return [];
  }
  return r.json();
};

console.log("TERUMO — why a renewed site reads as lapsed");
console.log("=".repeat(78));

// ── 1. the client records ──────────────────────────────────────────────────
const byName = await get("clients?select=id,name&name=ilike.*terumo*");
const sites = await get("websites?select=id,client_id,domain&domain=ilike.*terumo*");
const extraIds = [...new Set(sites.map((w) => w.client_id).filter(Boolean))];
const byWebsite = extraIds.length
  ? await get(`clients?select=id,name&id=in.(${extraIds.join(",")})`)
  : [];

const clients = new Map();
for (const c of [...byName, ...byWebsite]) clients.set(c.id, c.name);

console.log(`\n1. CLIENT RECORDS touching Terumo: ${clients.size}`);
for (const [id, name] of clients) {
  const owned = sites.filter((w) => w.client_id === id).map((w) => w.domain);
  console.log(`   ${name}`);
  console.log(`      sites: ${owned.join(", ") || "(none with a terumo domain)"}`);
}

// ── 2. the maintenance plans ───────────────────────────────────────────────
console.log("\n2. MAINTENANCE PLANS under each, newest end date first");
const today = new Date().toISOString().slice(0, 10);
for (const [id, name] of clients) {
  const plans = await get(
    `maintenance_plans?select=project_name,plan_type,start_date,end_date,status_raw&client_id=eq.${id}&order=end_date.desc.nullslast&limit=6`
  );
  console.log(`\n   ${name}`);
  if (!plans.length) console.log("      (no maintenance plans)");
  for (const p of plans) {
    const live = p.end_date && p.end_date >= today;
    console.log(
      `      ${live ? "LIVE  " : "ended "} ${String(p.start_date ?? "?")} -> ${String(p.end_date ?? "?")}  ${p.plan_type ?? ""}  "${(p.project_name ?? "").slice(0, 44)}"`
    );
  }
}

// ── 3. THE ONE THAT EXPLAINS THE ANSWER ────────────────────────────────────
//
// A plan's project_name is where the bundle names its sites ("Terumo 13
// websites"). If that plan sits under one client while the domains it names
// belong to other clients, then no per-client view can see the coverage.
console.log("\n3. DOES THE BUNDLE'S OWNER ALSO OWN THE SITES IT COVERS?");
const bundles = await get(
  `maintenance_plans?select=client_id,project_name,start_date,end_date&project_name=ilike.*terumo*&end_date=gte.${today}&order=end_date.desc`
);
if (!bundles.length) console.log("   (no live plan whose project_name mentions Terumo)");
for (const b of bundles) {
  console.log(`\n   plan "${b.project_name}"  ${b.start_date} -> ${b.end_date}`);
  console.log(`   owned by client: ${clients.get(b.client_id) ?? b.client_id}`);
  const owner = b.client_id;
  const covered = sites.filter((w) => w.client_id !== owner);
  console.log(`   terumo sites owned by OTHER client records: ${covered.length}`);
  for (const w of covered) {
    console.log(`      ${w.domain.padEnd(30)} owned by "${clients.get(w.client_id) ?? w.client_id}"`);
  }
}

console.log("\n" + "=".repeat(78));
console.log("If section 3 lists sites under other client records, then a per-client");
console.log("view cannot answer 'is this site covered?' — which is the defect.");
