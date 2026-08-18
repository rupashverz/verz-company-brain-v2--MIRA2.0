#!/usr/bin/env node
/**
 * Merge the client rows the markdown leak SPLIT IN TWO.
 *
 *   node scripts/merge-markdown-duplicate-clients.mjs           # dry run
 *   node scripts/merge-markdown-duplicate-clients.mjs --apply
 *
 * `fix-client-name-markdown.mjs` unwrapped 76 of 79 leaked names and held back
 * 3, because unwrapping them would have produced two clients sharing one name —
 * a merge decision wearing a rename's clothes. This is that decision, made.
 *
 * WHY THESE THREE ARE DUPLICATES AT ALL
 *
 * The same company reached us twice under names that differed only by the
 * export artifact: "[Tiger Mount](https://invoice.zoho.com/…)" and "Tiger
 * Mount". Because the strings were not equal, no dedupe ever saw them —
 * `merge-duplicate-clients.mjs` joins on a shared canonical DOMAIN, and two of
 * these three carry no website at all, so its evidence base could not reach
 * them. They were invisible rather than considered and rejected.
 *
 * THE EVIDENCE IS A SHARED CONTACT EMAIL, NOT A SHARED NAME
 *
 * This matters more than anything else in this file. Matching clients on a
 * name is what built the fictional "Ace" client out of three unrelated
 * businesses, and this script must not be a rerun of that with extra steps.
 * So the name is only how a CANDIDATE is found; the merge is gated on the two
 * rows sharing an exact contact EMAIL ADDRESS — this repo's own identity rule
 * ("a contact is identified by email, never by name"). Measured on the real
 * three before this gate was written, all of which pass it:
 *
 *   Boeki Auto & Marine   linges@boeki.com.sg          on both sides
 *   Tiger Mount           enquiry.tigermount@gmail.com on both sides
 *   GD Food Pte Ltd       daniel.you@yptsg.com         on both sides
 *
 * An exact address is a person, and one person is not the primary contact for
 * two unrelated firms that also happen to share a company name. A shared email
 * DOMAIN would be weaker — CP7 exists because a corporate group shares one
 * (PSC Corporation and its parent Hanwell on topseller.com.sg) — so this
 * deliberately requires the full address.
 *
 * A candidate that cannot clear that gate is REPORTED, NEVER MERGED. On
 * today's data that set is empty, which is not a reason to drop the gate: it
 * is the reason the three that merged can be trusted.
 *
 * Boeki is the one worth reading twice. Both rows are real — 2 service lines
 * each, and DIFFERENT live domains (boeki.com.sg and boekicars.com), plus 2
 * tickets stranded on the markdown row. Two domains is not two companies; one
 * company holding two domains is ordinary and is exactly the shape
 * `sync-lark.mjs` already documents for the Ucommune family. The shared
 * contact address is what settles it.
 *
 * THE SURVIVOR IS THE CLEAN-NAMED ROW, always, by construction — the other
 * one's name is a mangled rendering of the same string. Nothing is lost:
 * websites, service lines, plans, tickets and contacts all move first, and the
 * discarded name is recorded in `client_aliases` so the next sync resolves it
 * to the survivor instead of recreating it.
 *
 * The move/dedupe/alias/delete mechanics live in `merge-apply.mjs`, shared with
 * `merge-duplicate-clients.mjs`. This file owns only the decision.
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync, writeFileSync } from "node:fs";
import { writeAuditLog } from "./audit-log.mjs";
import { cleanName, normalizeCompany } from "./merge-rules.mjs";
import { applyClientMerge } from "./merge-apply.mjs";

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

const HAS_MARKDOWN_LINK = /\[([^\]]*)\]\([^)]*\)/;

const clients = await fetchAll("clients", "id, name, status");
const contacts = await fetchAll("contacts", "id, client_id, full_name, email");
const websites = await fetchAll("websites", "id, client_id, domain");
const lines = await fetchAll("service_lines", "id, client_id");
const plans = await fetchAll("maintenance_plans", "id, client_id");
const tickets = await fetchAll("tickets", "id, client_id");

const emailsByClient = new Map();
for (const c of contacts) {
  if (!c.client_id || !c.email) continue;
  if (!emailsByClient.has(c.client_id)) emailsByClient.set(c.client_id, new Set());
  emailsByClient.get(c.client_id).add(String(c.email).trim().toLowerCase());
}
const countBy = (rows) => {
  const m = new Map();
  for (const r of rows) if (r.client_id) m.set(r.client_id, (m.get(r.client_id) || 0) + 1);
  return m;
};
const W = countBy(websites);
const L = countBy(lines);
const P = countBy(plans);
const T = countBy(tickets);

// Candidates: a markdown-named row whose UNWRAPPED name matches a clean-named
// row. normalizeCompany is the shared comparator, so "GD FOOD PTE. LTD." and
// "GD Food Pte Ltd" are recognised as one company rather than blocked by
// punctuation and casing.
const byCompany = new Map();
for (const c of clients) {
  if (HAS_MARKDOWN_LINK.test(c.name ?? "")) continue;
  const k = normalizeCompany(c.name);
  if (!k) continue;
  if (!byCompany.has(k)) byCompany.set(k, []);
  byCompany.get(k).push(c);
}

const toMerge = [];
const heldBack = [];

for (const victim of clients.filter((c) => HAS_MARKDOWN_LINK.test(c.name ?? ""))) {
  const key = normalizeCompany(victim.name);
  const candidates = (byCompany.get(key) ?? []).filter((c) => c.id !== victim.id);

  if (candidates.length === 0) continue; // fix-client-name-markdown.mjs handles these
  if (candidates.length > 1) {
    heldBack.push({ victim, reason: `unwrapped name matches ${candidates.length} clients — which survives is a choice, not a fact`, candidates: candidates.map((c) => c.name) });
    continue;
  }

  const survivor = candidates[0];
  const vEmails = emailsByClient.get(victim.id) ?? new Set();
  const sEmails = emailsByClient.get(survivor.id) ?? new Set();
  const shared = [...vEmails].filter((e) => sEmails.has(e));

  if (shared.length === 0) {
    heldBack.push({
      victim,
      survivor,
      reason: "no shared contact email — the name alone is not evidence, and name-matching is what built the fictional 'Ace' client",
      victimEmails: [...vEmails],
      survivorEmails: [...sEmails],
    });
    continue;
  }

  toMerge.push({ victim, survivor, sharedEmails: shared });
}

const describe = (c) =>
  `websites=${W.get(c.id) ?? 0} lines=${L.get(c.id) ?? 0} plans=${P.get(c.id) ?? 0} tickets=${T.get(c.id) ?? 0} contacts=${(emailsByClient.get(c.id) ?? new Set()).size}`;

console.log(`${clients.length} clients`);
console.log(`  markdown-named rows that duplicate a clean-named client: ${toMerge.length + heldBack.length}`);
console.log(`  merging (shared contact email proves identity): ${toMerge.length}`);
console.log(`  held back (evidence insufficient): ${heldBack.length}`);

for (const m of toMerge) {
  console.log(`\n  ${m.survivor.name}`);
  console.log(`    survivor ${m.survivor.id}  ${describe(m.survivor)}`);
  console.log(`    merging  ${m.victim.id}  ${describe(m.victim)}`);
  console.log(`    proof    shared contact email: ${m.sharedEmails.join(", ")}`);
}
for (const h of heldBack) {
  console.log(`\n  HELD ${String(h.victim.name).slice(0, 60)}`);
  console.log(`    ${h.reason}`);
}

writeFileSync(
  new URL("../markdown-merge-report.json", import.meta.url),
  JSON.stringify(
    {
      merges: toMerge.map((m) => ({ victim: m.victim, survivor: m.survivor, sharedEmails: m.sharedEmails })),
      heldBack,
    },
    null,
    1
  )
);

if (!APPLY) {
  console.log("\nDry run — nothing written. Re-run with --apply.");
  process.exit(0);
}

let merged = 0;
const ambiguousAliases = [];
for (const m of toMerge) {
  const r = await applyClientMerge(supabase, {
    from: m.victim.id,
    to: m.survivor.id,
    victimName: m.victim.name,
    aliasSource: "merge-markdown-duplicate-clients",
    aliasNote: `markdown-leak duplicate of "${m.survivor.name}"; proven by shared contact email ${m.sharedEmails.join(", ")}`,
    cleanName,
  });
  if (r.ambiguousAlias) ambiguousAliases.push(r.ambiguousAlias);
  console.log(`  merged ${m.victim.id} -> ${m.survivor.name} (contacts moved ${r.contactsMoved}, deduped ${r.contactsDeduped}, alias ${r.aliasRecorded ? "recorded" : "skipped"})`);
  merged++;
}

console.log(`\nMerged ${merged} markdown-leak duplicates. ${heldBack.length} held for review.`);
if (ambiguousAliases.length) {
  console.log("  aliases NOT recorded — already resolve to a different client:");
  for (const a of ambiguousAliases) console.log(`    "${a.alias}" -> ${a.alreadyPointsTo}`);
}

// entity_id is a uuid (0003); a slug there fails 22P02 and writeAuditLog only
// logs it, so the row would silently never land.
await writeAuditLog(supabase, {
  actorType: "system",
  actorId: "merge-markdown-duplicate-clients",
  entityTable: "clients",
  entityId: null,
  action: "delete",
  after: { merged, heldBack: heldBack.length },
  metadata: {
    reason: "client rows split in two by the lark-cli markdown link leak; identity proven by a shared exact contact email address",
    merges: toMerge.map((m) => ({ from: m.victim.id, to: m.survivor.id, survivorName: m.survivor.name, sharedEmails: m.sharedEmails })),
  },
});
