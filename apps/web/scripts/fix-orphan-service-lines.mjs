#!/usr/bin/env node
/**
 * Move a service line that has no website to the client its own description
 * names.
 *
 *   node scripts/fix-orphan-service-lines.mjs           # dry run
 *   node scripts/fix-orphan-service-lines.mjs --apply
 *
 * `fix-service-line-owners.mjs` handled the 77 lines that HAVE a website: a
 * line follows its website, which is an invariant rather than a judgement.
 * 2,421 lines have no website at all — Lark rows whose "Domain Linked" never
 * matched, mostly `line_type = other`, carrying a bare company name in the
 * description. Those were left alone because there was no key to move them by.
 *
 * There is one, and the data proves it works before using it: of the 2,421,
 * **941 already sit on exactly the client their description names.** That is
 * the rule validating itself on real data — the same evidence-first discipline
 * that resolved `type_of_projects`. Against that baseline, **179 lines name one
 * existing client and sit on a different one**, which is the same damage the
 * bundle split did to contacts and to website-backed lines: the company's
 * things were separated and this one was left behind.
 *
 * WHAT IT REFUSES TO GUESS AT:
 *   - 92 lines whose description names a company that exists as TWO client
 *     records. Picking one would be choosing which duplicate wins, which is a
 *     merge decision wearing a different hat.
 *   - 1,209 with no exact name match. Fuzzy matching here would be name-based
 *     identity resolution, which is precisely what built the fictional "Ace"
 *     client out of three unrelated businesses. Reported, not guessed.
 *
 * The match is EXACT after normalising: lowercased, markdown link syntax
 * unwrapped, legal suffixes and punctuation stripped. Five characters minimum,
 * so a description of "SSL" cannot claim a client.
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

/** Lowercase, unwrap markdown links, drop legal suffixes and punctuation. */
const norm = (s) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\b(pte|ltd|limited|llp|inc|the)\b/g, "")
    .replace(/[^a-z0-9]/g, "");

const lines = await fetchAll("service_lines", "id, client_id, website_id, line_type, description");
const clients = await fetchAll("clients", "id, name");
const nameById = new Map(clients.map((c) => [c.id, c.name]));

const byName = new Map();
for (const c of clients) {
  const n = norm(c.name);
  if (n.length < 5) continue;
  if (!byName.has(n)) byName.set(n, []);
  byName.get(n).push(c);
}

const orphans = lines.filter((l) => !l.website_id);
const moves = [];
const ambiguous = [];
let alreadyRight = 0;
let noMatch = 0;

for (const l of orphans) {
  const d = norm(l.description);
  if (d.length < 5) {
    noMatch++;
    continue;
  }
  const hit = byName.get(d);
  if (!hit) {
    noMatch++;
    continue;
  }
  if (hit.length > 1) {
    ambiguous.push({ id: l.id, description: l.description, candidates: hit.map((c) => c.name) });
    continue;
  }
  if (hit[0].id === l.client_id) {
    alreadyRight++;
    continue;
  }
  moves.push({
    id: l.id,
    from: l.client_id,
    to: hit[0].id,
    fromName: nameById.get(l.client_id) ?? "(gone)",
    toName: hit[0].name,
    lineType: l.line_type,
    description: String(l.description ?? "").replace(/\s+/g, " ").slice(0, 44),
  });
}

console.log(`${orphans.length} service lines with no website`);
console.log(`  already on the client their description names: ${alreadyRight}  <- the rule, validated`);
console.log(`  on a DIFFERENT client, one exact match: ${moves.length}  <- to move`);
console.log(`  description names a company that exists twice: ${ambiguous.length}  <- left alone`);
console.log(`  no exact name match: ${noMatch}  <- left alone`);

console.log("\nfirst 12 to move:");
for (const m of moves.slice(0, 12)) {
  console.log(`  ${m.fromName.slice(0, 26).padEnd(28)} -> ${m.toName.slice(0, 28).padEnd(30)} ${m.description}`);
}

writeFileSync(
  new URL("../orphan-service-line-report.json", import.meta.url),
  JSON.stringify({ moves, ambiguous }, null, 1)
);

if (!APPLY) {
  console.log("\nDry run — nothing written. Re-run with --apply.");
  process.exit(0);
}

let moved = 0;
for (const m of moves) {
  const { error } = await supabase.from("service_lines").update({ client_id: m.to }).eq("id", m.id);
  if (error) throw new Error(`moving ${m.id}: ${error.message}`);
  moved++;
}
console.log(`\nMoved ${moved} service lines onto the client their description names.`);

await writeAuditLog(supabase, {
  actorType: "system",
  actorId: "fix-orphan-service-lines",
  entityTable: "service_lines",
  entityId: "description-name-alignment",
  action: "update",
  after: { moved, ambiguousLeft: ambiguous.length, unmatchedLeft: noMatch },
});
