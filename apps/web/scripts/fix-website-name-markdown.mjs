#!/usr/bin/env node
/**
 * Unwrap lark-cli markdown link syntax that leaked into `websites.name`.
 *
 *   node scripts/fix-website-name-markdown.mjs           # dry run
 *   node scripts/fix-website-name-markdown.mjs --apply
 *
 * The companion to `fix-client-name-markdown.mjs`, and the reason it needs to
 * exist at all is a difference in how the sync writes the two tables:
 *
 *   service_lines  — re-upserted EVERY run, so the 1,677 descriptions and 223
 *                    parent_company_names holding markdown are repaired by the
 *                    next sync now that it unwraps them. No script needed.
 *   websites       — INSERT-only. A row created in March keeps its March name
 *                    forever, so 230 of 3,595 sit there permanently.
 *
 * Which of those two a leaked column falls into is worth checking before
 * writing a repair script: half of this one's scope turned out not to need one.
 *
 * WHY THIS IS THE SIMPLE CASE, WHERE clients.name WAS NOT
 *
 * `websites.name` is a LABEL, not an identity. Nothing resolves on it: the
 * sync keys on `domain` (the generated canonical hostname), `search_clients`
 * queries `domain` and `primary_url`, and `tools.ts` mentions websites.name
 * only in a comment. So there is no collision to check for and nothing to hold
 * back — the failure mode that made three of the client renames a merge
 * decision cannot arise here.
 *
 * `primary_url` IS DELIBERATELY LEFT HOLDING THE MARKDOWN.
 *
 * It is the raw observed value, and this repo already decided how to deal with
 * that: not by cleaning it, but by generating `websites.domain` from it via
 * `canonical_domain()` (0009-0012), which strips markdown itself. That column
 * is what everything matches on and it is already correct on all 230 rows.
 * Rewriting primary_url would edit the input to a generated column and to
 * sync-verify's round-trip check to change nothing any caller can observe —
 * so `name` is unwrapped and `primary_url` is not, and the two are no longer
 * required to be the same string. The sync now writes them that way too.
 *
 * The generated `domain` is re-read after the write and asserted unchanged,
 * rather than argued to be unchanged.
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

/** Paginated, and `error` destructured — PostgREST caps at 1000 rows and
 *  returns an error (not a partial result) for a bad column name. */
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

const MARKDOWN_LINK = /\[([^\]]*)\]\([^)]*\)/g;
const HAS_MARKDOWN_LINK = /\[([^\]]*)\]\([^)]*\)/;
/** In place, never bracket-text-only — "[199deal.com](http://199deal.com).sg"
 *  is one value whose ".sg" sits outside the brackets. */
const unwrap = (s) => String(s ?? "").replace(MARKDOWN_LINK, "$1").replace(/\s+/g, " ").trim();

const websites = await fetchAll("websites", "id, name, primary_url, domain");
const affected = websites.filter((w) => HAS_MARKDOWN_LINK.test(w.name ?? ""));

const renames = [];
const empty = [];
for (const w of affected) {
  const next = unwrap(w.name);
  if (!next) {
    empty.push({ id: w.id, name: w.name });
    continue;
  }
  renames.push({ id: w.id, from: w.name, to: next, domain: w.domain });
}

console.log(`${websites.length} websites`);
console.log(`  names containing markdown link syntax: ${affected.length}`);
console.log(`  to unwrap: ${renames.length}`);
console.log(`  unwrap to an empty string: ${empty.length}  <- left alone`);
console.log("  primary_url left untouched on all of them — domain is generated from it and already correct");

console.log("\nfirst 10:");
for (const r of renames.slice(0, 10)) {
  console.log(`  ${String(r.from).slice(0, 50).padEnd(52)} -> ${String(r.to).padEnd(32)} (domain: ${r.domain})`);
}

writeFileSync(
  new URL("../website-name-markdown-report.json", import.meta.url),
  JSON.stringify({ renames, empty }, null, 1)
);

if (!APPLY) {
  console.log("\nDry run — nothing written. Re-run with --apply.");
  process.exit(0);
}

let renamed = 0;
for (const r of renames) {
  const { error } = await supabase.from("websites").update({ name: r.to }).eq("id", r.id);
  if (error) throw new Error(`renaming ${r.id}: ${error.message}`);
  renamed++;
}
console.log(`\nUnwrapped ${renamed} website names.`);

// The generated `domain` is derived from primary_url, which was not written —
// so it must be byte-identical. Asserted rather than assumed: this is the
// column every sync key and every search resolves on, and the whole reason
// primary_url was left alone is that it feeds this.
const after = await fetchAll("websites", "id, domain");
const domainById = new Map(after.map((w) => [w.id, w.domain]));
const drifted = renames.filter((r) => domainById.get(r.id) !== r.domain);
console.log(`generated domain unchanged on ${renames.length - drifted.length}/${renames.length} repaired rows`);
if (drifted.length) {
  console.error("DOMAIN DRIFT — investigate before running any sync:", drifted.slice(0, 10));
  process.exit(1);
}

// entity_id is a uuid (0003) and this run touches many rows, so it is null and
// the run identity goes in metadata. Passing a slug fails with 22P02 and
// writeAuditLog only logs it, so the row would silently never be written.
await writeAuditLog(supabase, {
  actorType: "system",
  actorId: "fix-website-name-markdown",
  entityTable: "websites",
  entityId: null,
  action: "update",
  after: { renamed, emptyLeft: empty.length },
  metadata: { run: "markdown-link-unwrap", primaryUrlUntouched: true },
});
