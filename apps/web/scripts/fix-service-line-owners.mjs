#!/usr/bin/env node
/**
 * A service line belongs to the client that owns its website.
 *
 *   node scripts/fix-service-line-owners.mjs           # dry run
 *   node scripts/fix-service-line-owners.mjs --apply
 *
 * WHY. `sync-verify.mjs` has been reporting rows where the two disagree as a
 * tolerated condition — "unmerged duplicate clients, not a split family" — and
 * that reading was true when it was written. It stopped being true after the
 * bundle split: the split moves plans and websites to the new company, but only
 * relocates a service line when that line's WEBSITE was itself moved. A line
 * whose website stayed put, or that has no plan of its own, never moves. The
 * survivor keeps everyone's.
 *
 * That is not cosmetic. Toppan Forms ended up holding two service lines
 * pointing at Chi Hong Tong's websites, which is why the merge script proposed
 * fusing two unrelated companies: it saw a genuine shared domain that only
 * existed because the line was in the wrong place.
 *
 * THE RULE IS AN INVARIANT, NOT A JUDGEMENT. `client_360` reads a client's
 * service lines and its websites side by side; `search_clients` resolves
 * clients through website domains. If a line and its website name different
 * clients then one of those two screens is lying, whichever way round it is.
 * Following the website is the direction that also matches how the Lark sync
 * assigns lines in the first place.
 *
 * WHAT IT DOES NOT TOUCH: the ~2,400 service lines with no website at all.
 * Those are Lark rows whose "Domain Linked" never matched a website — the
 * "other" line types like a bare company name — and there is no key to move
 * them by. They need name matching, which is a judgement call and a separate
 * job. They are counted here so the remaining gap is visible rather than
 * implied.
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync, writeFileSync } from "node:fs";
import { writeAuditLog } from "./audit-log.mjs";

function loadEnvLocal() {
  const env = { ...process.env };
  try {
    for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m && !env[m[1]]) env[m[1]] = m[2].trim();
    }
  } catch {
    /* CI */
  }
  return env;
}
const env = loadEnvLocal();
const APPLY = process.argv.includes("--apply");

const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
  global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
});

/** Paginated, and it CHECKS `error` — reading "no rows" off a failed query has
 *  produced two confidently wrong statements in this project already. */
async function fetchAll(table, columns) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from(table).select(columns).range(from, from + 999);
    if (error) throw new Error(`${table}: ${error.message}`);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

const lines = await fetchAll("service_lines", "id, client_id, website_id, line_type, description");
const websites = await fetchAll("websites", "id, client_id, domain");
const clients = await fetchAll("clients", "id, name");
const websiteById = new Map(websites.map((w) => [w.id, w]));
const nameById = new Map(clients.map((c) => [c.id, c.name]));

const moves = [];
let noWebsite = 0;
for (const l of lines) {
  const w = l.website_id ? websiteById.get(l.website_id) : null;
  if (!w) {
    noWebsite++;
    continue;
  }
  if (w.client_id && w.client_id !== l.client_id) {
    moves.push({
      id: l.id,
      from: l.client_id,
      to: w.client_id,
      fromName: nameById.get(l.client_id) ?? "(gone)",
      toName: nameById.get(w.client_id) ?? "(gone)",
      domain: w.domain,
      description: String(l.description ?? "").replace(/\s+/g, " ").slice(0, 46),
    });
  }
}

console.log(`${lines.length} service lines`);
console.log(`  to move so they follow their website: ${moves.length}`);
console.log(`  no website to follow, left alone: ${noWebsite}`);
console.log("\nfirst 12:");
for (const m of moves.slice(0, 12)) {
  console.log(`  ${m.fromName.slice(0, 26).padEnd(28)} -> ${m.toName.slice(0, 26).padEnd(28)} ${m.domain ?? ""}`);
}

writeFileSync(new URL("../service-line-owner-report.json", import.meta.url), JSON.stringify(moves, null, 1));

if (!APPLY) {
  console.log("\nDry run — nothing written. Re-run with --apply.");
  process.exit(0);
}

let moved = 0;
for (const m of moves) {
  const { error } = await supabase.from("service_lines").update({ client_id: m.to }).eq("id", m.id);
  if (error) throw new Error(`moving service line ${m.id}: ${error.message}`);
  moved++;
}
console.log(`\nMoved ${moved} service lines onto the client that owns their website.`);

await writeAuditLog(supabase, {
  actorType: "system",
  actorId: "fix-service-line-owners",
  entityTable: "service_lines",
  entityId: "website-owner-alignment",
  action: "update",
  after: { moved },
});
