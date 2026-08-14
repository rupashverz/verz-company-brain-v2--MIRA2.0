#!/usr/bin/env node
/**
 * Proves canonical-domain.mjs and the websites.domain generated column
 * (migration 0011) normalize every real row identically.
 *
 * This exists because a divergence between them is invisible: the sync
 * simply fails to find an existing website for the rows where they
 * disagree, and creates a duplicate client instead. There is no error and
 * nothing in the log says anything is wrong — an earlier mismatch produced
 * 6 clients and 16 websites on a run that should have written nothing.
 *
 * Run this after touching either the JS helper or the SQL expression.
 *
 * Usage: node scripts/check-domain-parity.mjs
 */

import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { canonicalDomain } from "./canonical-domain.mjs";

function loadEnvLocal() {
  const envPath = new URL("../.env.local", import.meta.url);
  const env = {};
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m) env[m[1]] = m[2].trim();
  }
  return env;
}

async function main() {
  const env = loadEnvLocal();
  const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
  });

  const PAGE = 1000;
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("websites")
      .select("primary_url, domain")
      .range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    rows.push(...data);
    if (data.length < PAGE) break;
  }

  const mismatches = [];
  for (const r of rows) {
    const js = canonicalDomain(r.primary_url) ?? null;
    const sql = r.domain ?? null;
    if (js !== sql) mismatches.push({ primary_url: r.primary_url, js, sql });
  }

  console.log(`Checked ${rows.length} websites.`);
  if (mismatches.length === 0) {
    console.log("PASS — JS canonicalDomain() and SQL websites.domain agree on every row.");
    return;
  }

  console.log(`FAIL — ${mismatches.length} rows normalize differently:\n`);
  for (const m of mismatches.slice(0, 20)) {
    console.log(`  primary_url: ${JSON.stringify(m.primary_url)}`);
    console.log(`     js  -> ${JSON.stringify(m.js)}`);
    console.log(`     sql -> ${JSON.stringify(m.sql)}\n`);
  }
  process.exit(1);
}

main().catch((err) => {
  console.error("PARITY CHECK FAILED:", err);
  process.exit(1);
});
