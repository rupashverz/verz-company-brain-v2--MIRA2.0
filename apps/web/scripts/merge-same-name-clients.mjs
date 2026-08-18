#!/usr/bin/env node
/**
 * Merge two client rows that carry the SAME company name and are proven to be
 * the same company by a shared exact contact email address.
 *
 *   node scripts/merge-same-name-clients.mjs           # dry run
 *   node scripts/merge-same-name-clients.mjs --apply
 *
 * WHY THIS EXISTS ALONGSIDE merge-duplicate-clients.mjs
 *
 * That script joins on a shared canonical DOMAIN and is the right tool
 * whenever one exists. It structurally cannot see these pairs: in almost all of
 * them ONE SIDE HAS NO WEBSITE ROW AT ALL, so there is no domain to share and
 * no candidate pair is ever formed. Measured 2026-08-18: 195 clients had no
 * website, and 49 of them have an exact same-name sibling that does.
 *
 * Two shapes land here, and they turn out to be one problem:
 *   - the markdown leak, where "[GD FOOD PTE. LTD.](https://invoice.zoho…)"
 *     and "GD Food Pte Ltd" never compared equal as strings;
 *   - Laravel and Lark each creating a row for the same firm, one holding the
 *     domain and the other holding only an intranet plan or a contact.
 * `normalizeCompany` unwraps markdown and strips legal suffixes, so both
 * collapse to the same key and the same evidence test applies to both.
 *
 * THE EVIDENCE IS AN EXACT SHARED CONTACT EMAIL. THE NAME ONLY FINDS THE
 * CANDIDATE.
 *
 * `evaluateMerge` REFUSES every pair here at CP1 — "no shared domain, a
 * matching name is never sufficient evidence on its own (people share names)" —
 * and it is right to. Matching on a name is what fused three unrelated
 * businesses into the fictional "Ace" client. So this script does not overrule
 * CP1; it supplies the second, independent signal CP1 is demanding, and refuses
 * anything that cannot produce one.
 *
 * An exact ADDRESS, never a mere email domain, and the difference is CP7: a
 * corporate group shares a mail domain (PSC Corporation and its parent Hanwell
 * on topseller.com.sg), so `@acme.com` on both sides proves a relationship, not
 * an identity. One person's full address on both sides of an identical company
 * name is a different claim. Measured across the 49: 36 share an exact address,
 * 0 share only a domain, 4 have nothing but the name.
 *
 * WHAT IT REFUSES, all reported rather than silently dropped:
 *
 *   - **Anything created by the deliberate bundle split.** 9 pairs, identified
 *     by a `split-bundled-clients` alias. Rupash confirmed 2026-08-18 that
 *     "Divorce Bureau and Yeo Law are two different companies" and that
 *     "verzconsulting and verzdesign are sister companies". Re-merging those
 *     would undo a human decision, which is the CP9 lesson.
 *   - **Name-only pairs.** 4 of them. CP1 stands.
 *   - **Pairs where BOTH sides hold websites on different domains.** That is
 *     CP5's exact concern — two real histories being bundled into one record.
 *     Only one pair does this today (Boeki Auto & Marine, holding boeki.com.sg
 *     on one row and boekicars.com on the other, with linges@boeki.com.sg on
 *     both). One company with two domains is ordinary, but it is a judgement
 *     rather than a fact, so it is listed for a human instead of assumed.
 *
 * THE SURVIVOR IS THE ROW THAT HOLDS THE DOMAIN, because that is the row the
 * rest of the system can already find. Nothing is lost from the other side:
 * websites, service lines, plans, tickets and contacts all move first, and the
 * discarded name is recorded in `client_aliases` so the next sync resolves it
 * to the survivor rather than recreating it.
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
const INCLUDE_BOTH_SIDED = process.argv.includes("--include-both-sided");

const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
  global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
});

/** Paginated, `error` checked — PostgREST caps at 1000 and errors (not
 *  partial-results) on a bad column, which reads exactly like "no rows". */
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

const clients = await fetchAll("clients", "id, name, status");
const websites = await fetchAll("websites", "id, client_id, domain");
const contacts = await fetchAll("contacts", "id, client_id, full_name, email");
const lines = await fetchAll("service_lines", "id, client_id");
const plans = await fetchAll("maintenance_plans", "id, client_id");
const tickets = await fetchAll("tickets", "id, client_id");
const aliases = await fetchAll("client_aliases", "alias, client_id, source");

const splitCreated = new Set(aliases.filter((a) => a.source === "split-bundled-clients").map((a) => a.client_id));

const domainsBy = new Map();
for (const w of websites) {
  if (!w.client_id || !w.domain) continue;
  if (!domainsBy.has(w.client_id)) domainsBy.set(w.client_id, new Set());
  domainsBy.get(w.client_id).add(w.domain);
}
const emailsBy = new Map();
for (const c of contacts) {
  if (!c.client_id || !c.email) continue;
  if (!emailsBy.has(c.client_id)) emailsBy.set(c.client_id, new Set());
  emailsBy.get(c.client_id).add(String(c.email).trim().toLowerCase());
}
const countBy = (rows) => {
  const m = new Map();
  for (const r of rows) if (r.client_id) m.set(r.client_id, (m.get(r.client_id) || 0) + 1);
  return m;
};
const L = countBy(lines);
const P = countBy(plans);
const T = countBy(tickets);

// Candidates: a client with no website, whose normalised company name matches
// exactly one client that HAS a domain. More than one match is not a merge, it
// is a choice about which duplicate wins.
// Grouped by normalised company name, NOT "clients that have no website".
//
// An earlier version iterated victims filtered to `!domainsBy.has(id)`, which
// silently dropped the one case that most needed a decision: Boeki Auto &
// Marine, where BOTH rows hold a website (boeki.com.sg / boekicars.com) and one
// of them is the markdown-leak duplicate. Filtering victims by "has no domain"
// made the CP5 branch below unreachable dead code, so that pair disappeared
// from the report entirely rather than being held. A candidate that vanishes is
// worse than one that is refused, because nothing says it happened.
const byCompany = new Map();
for (const c of clients) {
  const k = normalizeCompany(c.name);
  if (!k || k.length < 4) continue;
  if (!byCompany.has(k)) byCompany.set(k, []);
  byCompany.get(k).push(c);
}

const toMerge = [];
const held = [];

for (const [, group] of byCompany) {
  if (group.length < 2) continue;
  if (group.length > 2) {
    held.push({ victim: group[0], reason: `${group.length} clients share this company name — which survives is a choice, not a fact` });
    continue;
  }
  // The row holding a domain survives; it is the one the rest of the system
  // can already find. If both or neither hold one, prefer the row with more
  // records, then the cleaner (non-markdown) name.
  const [x, y] = group;
  const dx = (domainsBy.get(x.id) ?? new Set()).size;
  const dy = (domainsBy.get(y.id) ?? new Set()).size;
  const weight = (c) => (L.get(c.id) ?? 0) + (P.get(c.id) ?? 0) + (T.get(c.id) ?? 0);
  let survivor, victim;
  if (dx !== dy) [survivor, victim] = dx > dy ? [x, y] : [y, x];
  else if (weight(x) !== weight(y)) [survivor, victim] = weight(x) > weight(y) ? [x, y] : [y, x];
  else [survivor, victim] = /\[[^\]]*\]\(/.test(x.name ?? "") ? [y, x] : [x, y];
  if (!domainsBy.has(survivor.id) && !domainsBy.has(victim.id)) continue; // neither has a domain: nothing gained, out of scope

  if (splitCreated.has(victim.id) || splitCreated.has(survivor.id)) {
    held.push({
      victim,
      survivor,
      reason: "one side was created by the deliberate bundle split — re-merging undoes a human decision (Divorce Bureau/Yeo Law, Verz Design/Verz Consulting)",
    });
    continue;
  }

  const vE = emailsBy.get(victim.id) ?? new Set();
  const sE = emailsBy.get(survivor.id) ?? new Set();
  const shared = [...vE].filter((e) => sE.has(e));
  if (shared.length === 0) {
    const vD = new Set([...vE].map((e) => e.split("@")[1]).filter(Boolean));
    const sD = new Set([...sE].map((e) => e.split("@")[1]).filter(Boolean));
    const sharedDomain = [...vD].filter((d) => sD.has(d));
    held.push({
      victim,
      survivor,
      reason: sharedDomain.length
        ? `only a shared email DOMAIN (${sharedDomain[0]}) — CP7: a corporate group shares one, so it proves a relationship not an identity`
        : "CP1: nothing but a matching name, which is never sufficient on its own",
    });
    continue;
  }

  // CP5's concern: two rows that BOTH hold real websites on different domains.
  const vDom = domainsBy.get(victim.id) ?? new Set();
  const bothSided = vDom.size > 0;
  if (bothSided && !INCLUDE_BOTH_SIDED) {
    held.push({ victim, survivor, sharedEmails: shared, reason: "both sides hold websites on different domains (CP5) — pass --include-both-sided to merge after checking" });
    continue;
  }

  toMerge.push({ victim, survivor, sharedEmails: shared });
}

const describe = (c) =>
  `domains=${[...(domainsBy.get(c.id) ?? [])].join(",") || "none"} lines=${L.get(c.id) ?? 0} plans=${P.get(c.id) ?? 0} tickets=${T.get(c.id) ?? 0}`;

console.log(`${clients.length} clients, ${clients.filter((c) => !domainsBy.has(c.id)).length} with no website`);
console.log(`  merging (exact shared contact email proves identity): ${toMerge.length}`);
console.log(`  held for review: ${held.length}`);
for (const m of toMerge.slice(0, 40)) {
  console.log(`\n  ${m.survivor.name}`);
  console.log(`    survivor ${m.survivor.id}  ${describe(m.survivor)}`);
  console.log(`    merging  ${m.victim.id}  ${describe(m.victim)}`);
  console.log(`    proof    ${m.sharedEmails.join(", ")}`);
}
console.log("\n  held:");
for (const h of held) console.log(`    ${String(h.victim.name).slice(0, 34).padEnd(36)} ${h.reason.slice(0, 96)}`);

writeFileSync(
  new URL("../same-name-merge-report.json", import.meta.url),
  JSON.stringify({ merges: toMerge, held }, null, 1)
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
    aliasSource: "merge-same-name-clients",
    aliasNote: `same company name as "${m.survivor.name}", proven by shared contact email ${m.sharedEmails.join(", ")}`,
    cleanName,
  });
  if (r.ambiguousAlias) ambiguousAliases.push(r.ambiguousAlias);
  merged++;
  if (merged % 10 === 0) console.log(`  merged ${merged}/${toMerge.length}`);
}

console.log(`\nMerged ${merged}. ${held.length} held for review.`);
if (ambiguousAliases.length) {
  console.log("  aliases NOT recorded — already resolve to a different client:");
  for (const a of ambiguousAliases) console.log(`    "${a.alias}" -> ${a.alreadyPointsTo}`);
}

// entity_id is a uuid (0003); a slug there fails 22P02 and writeAuditLog only
// logs the failure, so the row would silently never land.
await writeAuditLog(supabase, {
  actorType: "system",
  actorId: "merge-same-name-clients",
  entityTable: "clients",
  entityId: null,
  action: "delete",
  after: { merged, held: held.length },
  metadata: {
    reason: "client rows with an identical company name, one holding the domain, proven the same company by a shared exact contact email address",
    merges: toMerge.map((m) => ({ from: m.victim.id, to: m.survivor.id, survivorName: m.survivor.name, sharedEmails: m.sharedEmails })),
  },
});
