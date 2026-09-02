#!/usr/bin/env node
/**
 * `npm run probe:cloudflare` — roadmap 6.2.4.
 *
 * Does the token work, what can it see, and does that overlap with the clients
 * Verz actually looks after?
 *
 * ── IT ANSWERS THREE QUESTIONS, BECAUSE THE FIRST TWO ARE NOT ENOUGH ──────
 *
 *   1. is the token valid              — `/user/tokens/verify`
 *   2. can it list zones               — a valid token with no Zone:Read passes (1)
 *   3. are those OUR clients' zones    — a token scoped to the wrong account
 *                                        passes (1) and (2) and is useless
 *
 * Stopping at (1) is the exact mistake `probe:providers` made twice today: a
 * check that succeeds on a request nobody makes. Stopping at (2) would report
 * a healthy integration pointed at somebody else's account.
 *
 * ── SIZE IT BEFORE TRUSTING IT ───────────────────────────────────────────
 *
 * Measured 2026-09-01, before any token existed: **12 of 147 live client
 * domains resolve to Cloudflare nameservers, 8%**, and Lark records 11
 * `CloudFlare Pro` service lines. So a dozen zones is the expected answer and
 * a thin result is not a fault. This prints the overlap so the figure is on
 * screen rather than in a commit message.
 *
 * Read-only. No settings are changed, and the adapter it uses issues GET only.
 */
import { readFileSync } from "node:fs";

const env = { ...process.env };
try {
  for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (m && !env[m[1]]) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
} catch {
  /* CI has no .env.local; this is not run there */
}
for (const [k, v] of Object.entries(env)) if (process.env[k] === undefined) process.env[k] = v;

const { verifyCloudflare, listZones, zoneSettings } = await import("../lib/integrations/cloudflare.ts");

console.log("CLOUDFLARE — 6.2.4\n");

const v = await verifyCloudflare();
if (!v.configured) {
  // NOT an error exit. An unconfigured integration is a state, not a failure,
  // and exiting non-zero here would make this unrunnable as a routine check
  // until the day somebody creates a token.
  console.log(`  NOT CONFIGURED — ${v.reason}`);
  console.log("\n  To enable it, create a READ-ONLY token at");
  console.log("  https://dash.cloudflare.com/profile/api-tokens → Create Token → Custom token");
  console.log("    Permissions:  Zone · Zone · Read");
  console.log("                  Zone · Zone Settings · Read");
  console.log("    Zone Resources: Include · All zones from an account · <the Verz account>");
  console.log("  Then put CLOUDFLARE_API_TOKEN in apps/web/.env.local and in the Vercel project.");
  process.exit(0);
}
if (!v.valid) {
  console.log(`  FAIL  the token was rejected — ${v.detail}`);
  process.exit(1);
}
console.log(`  OK    ${v.detail}`);

const z = await listZones();
if (!z.configured || !z.zones.length) {
  console.log("  FAIL  no zones are visible. The token is valid and scoped to nothing this account owns —");
  console.log("        check Zone Resources on the token, not the permissions.");
  process.exit(1);
}
console.log(`  OK    ${z.zones.length} zone(s) visible\n`);

// ── Question 3: do these zones belong to clients we hold records for? ──────
const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
let known = null;
if (url && key) {
  if (!url.includes("jevlmkmfchxuwpuehmgy")) {
    console.error("REFUSING: this is not v2's project ref");
    process.exit(2);
  }
  const { createClient } = await import("@supabase/supabase-js");
  const sb = createClient(url, key, { auth: { persistSession: false } });
  const domains = new Set();
  for (let from = 0; ; from += 1000) {
    // Destructured and checked: a bad column here returns null data, which
    // would read as "none of these zones are ours" — the most alarming
    // possible wrong answer from this script.
    const { data, error } = await sb.from("websites").select("domain").not("domain", "is", null).range(from, from + 999);
    if (error) {
      console.log(`  (could not read websites: ${error.message} — overlap not checked)`);
      break;
    }
    for (const d of data ?? []) domains.add(String(d.domain).toLowerCase());
    if ((data ?? []).length < 1000) break;
  }
  if (domains.size) known = domains;
}

let matched = 0;
console.log("  zone                            plan            status     ours?");
for (const zone of z.zones) {
  const ours = known ? known.has(zone.name.toLowerCase()) : null;
  if (ours) matched++;
  console.log(
    `  ${zone.name.padEnd(32)}${(zone.plan ?? "?").padEnd(16)}${zone.status.padEnd(11)}${
      ours === null ? "unchecked" : ours ? "yes" : "NOT IN OUR RECORDS"
    }${zone.paused ? "  · PAUSED" : ""}`
  );
}

if (known) {
  console.log(`\n  ${matched} of ${z.zones.length} zone(s) match a domain in \`websites\`.`);
  if (matched === 0) {
    console.log("  NONE MATCH. Either the token is on the wrong Cloudflare account, or these zones");
    console.log("  belong to clients whose domains were never recorded — both worth knowing, and");
    console.log("  different problems. Check one zone name against the client list by hand.");
  }
}

// ── The settings that make a healthy-looking site wrong ───────────────────
console.log("\n  Settings worth seeing, on the first few zones:\n");
for (const zone of z.zones.slice(0, 5)) {
  const s = await zoneSettings(zone.id);
  const v2 = s.configured ? s.settings : {};
  const dev = v2.development_mode;
  const flags = [];
  if (dev === "on") flags.push("DEVELOPMENT MODE ON — caching bypassed, origin takes every hit");
  if (v2.ssl === "flexible") flags.push("SSL=flexible — the browser sees a padlock over an UNENCRYPTED origin hop");
  if (v2.always_use_https === "off") flags.push("always_use_https OFF — http:// stays http://");
  console.log(`  ${zone.name}`);
  console.log(
    `    ssl=${v2.ssl ?? "?"}  always_https=${v2.always_use_https ?? "?"}  dev_mode=${dev ?? "?"}  min_tls=${
      v2.min_tls_version ?? "?"
    }  browser_ttl=${v2.browser_cache_ttl ?? "?"}`
  );
  for (const f of flags) console.log(`    ⚠  ${f}`);
}

console.log("\nRead-only throughout: this issues GET and nothing else.");
