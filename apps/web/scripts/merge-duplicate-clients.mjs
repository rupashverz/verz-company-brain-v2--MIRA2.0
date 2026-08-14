#!/usr/bin/env node
/**
 * Merge client rows that are provably the same real company.
 *
 * WHY THESE DUPLICATES EXIST
 *
 * Laravel has no clients table — client identity is denormalized onto every
 * maintenances row, and `client_name` frequently holds a CONTACT PERSON
 * ("Eileen", "Linkesh Kumar", "CJ") rather than the company. Lark's parent
 * row holds the real company name ("Swee Heng Bakery Pte Ltd", "HSM Marine
 * Engineering", "Atlas Lifestyle Pte Ltd"). So the same company arrives from
 * the two systems under two different names and becomes two client rows.
 *
 * THE EVIDENCE USED — and why it is not the "Ace" mistake repeated
 *
 * The join key here is a SHARED DOMAIN, never a shared name. A domain
 * belongs to exactly one company, so two client rows holding the same
 * canonical domain are the same company. This is the opposite of the
 * earlier Ace/Vic problem, which came from matching on a NAME ("Ace")
 * that turned out to be a contact's nickname shared by three unrelated
 * businesses. Name matching is not used anywhere in this script.
 *
 * WHAT IS DELIBERATELY NOT MERGED
 *
 * Merging pairs transitively can build blobs: A-B, B-C, C-D collapses four
 * companies into one, which is exactly how the fictional "Ace" client
 * formed. So pairs are grouped into connected components first and any
 * component larger than a simple pair is held back for review unless every
 * client in it shares one single domain. Anything else — a component
 * spanning several distinct Lark company names, or a client that looks like
 * a bundle of unrelated businesses — is reported, not merged.
 *
 * SURVIVOR CHOICE
 *
 * The row with the more company-like name survives (legal suffix, or more
 * words), because that is the name staff search by. Nothing is lost by
 * discarding the other: the person-name side already exists as a CONTACT
 * (the Laravel sync creates one from client_name/client_email), and
 * contacts move to the survivor, so searching "Eileen" still finds the
 * merged client through the contact-name path.
 *
 * Usage:
 *   node scripts/merge-duplicate-clients.mjs            # dry run, writes a report
 *   node scripts/merge-duplicate-clients.mjs --apply    # actually merge
 */

import { readFileSync, writeFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { writeAuditLog } from "./audit-log.mjs";
import { canonicalDomain } from "./canonical-domain.mjs";

const REPORT_FILE = new URL("../merge-clients-report.json", import.meta.url);

function loadEnvLocal() {
  const envPath = new URL("../.env.local", import.meta.url);
  const env = {};
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m) env[m[1]] = m[2].trim();
  }
  return env;
}

async function fetchAll(supabase, table, columns) {
  const PAGE = 1000;
  const all = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from(table).select(columns).range(from, from + PAGE - 1);
    if (error) throw new Error(`reading ${table}: ${error.message}`);
    all.push(...data);
    if (data.length < PAGE) break;
  }
  return all;
}

const LEGAL_SUFFIX = /\b(pte\.?\s*ltd|private\s+limited|limited|ltd|llp|llc|inc|corp|corporation|company|group|holdings|enterprise|sdn\.?\s*bhd|pty)\b/gi;

/** Strip Lark's markdown links and collapse whitespace/newlines. */
function cleanName(raw) {
  return String(raw ?? "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Company identity for "is this the same firm" comparisons: strip legal
 * suffixes and punctuation, so "Winisc" and "Winisc Pte. Ltd." are
 * recognised as one company rather than counted as two and blocking an
 * otherwise clean merge.
 */
function normalizeCompany(raw) {
  return cleanName(raw)
    .toLowerCase()
    .replace(LEGAL_SUFFIX, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Higher score = better survivor: the name staff would actually search by.
 *
 * The dominant signal is whether the name appears in the shared DOMAIN —
 * a domain is registered to the company, so "Spillstation Asia" matching
 * spillstation.com.sg is far stronger evidence than any word-count
 * heuristic. Without this, generic scoring picked "Steven and Brain" (three
 * words) over "Spillstation Asia" (two) and would have kept the contact's
 * name as the company.
 */
function nameScore(name, sharedDomains = []) {
  const n = cleanName(name);
  if (!n) return -1;
  let score = 0;

  const domainBlobs = sharedDomains.map((d) => d.replace(/[^a-z0-9]/g, ""));
  const tokens = n.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 4);
  if (tokens.some((t) => domainBlobs.some((d) => d.includes(t)))) score += 20;

  if (LEGAL_SUFFIX.test(n)) score += 10;
  LEGAL_SUFFIX.lastIndex = 0; // global regex — reset before the next call
  score += Math.min(n.split(/\s+/).length, 5); // multi-word beats a bare first name
  if (n.length > 12) score += 1;
  return score;
}

async function main() {
  const apply = process.argv.includes("--apply");
  const env = loadEnvLocal();
  const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
  });

  console.log("Reading current state...");
  const [clients, websites, lines, plans, tickets, contacts] = await Promise.all([
    fetchAll(supabase, "clients", "id, name"),
    fetchAll(supabase, "websites", "id, client_id, primary_url, domain"),
    fetchAll(supabase, "service_lines", "id, client_id, website_id, lark_parent_record_id, lark_record_id, parent_company_name"),
    fetchAll(supabase, "maintenance_plans", "id, client_id"),
    fetchAll(supabase, "tickets", "id, client_id"),
    fetchAll(supabase, "contacts", "id, client_id, full_name, email"),
  ]);
  const clientById = new Map(clients.map((c) => [c.id, c]));
  const websiteById = new Map(websites.map((w) => [w.id, w]));
  console.log(`  ${clients.length} clients, ${websites.length} websites, ${lines.length} service_lines`);

  // ---- Build merge candidate pairs, strictly from a shared domain --------
  // A service_line belonging to client A whose website (i.e. the row for
  // that exact domain) belongs to client B is the signal: the Lark family
  // put this domain under A, Laravel put the same domain under B.
  const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const pairEvidence = new Map(); // "a|b" -> { a, b, domains:Set }
  for (const l of lines) {
    if (!l.client_id || !l.website_id) continue;
    const w = websiteById.get(l.website_id);
    if (!w?.client_id || w.client_id === l.client_id) continue;
    const key = pairKey(l.client_id, w.client_id);
    if (!pairEvidence.has(key)) {
      pairEvidence.set(key, { a: l.client_id, b: w.client_id, domains: new Set() });
    }
    if (w.domain) pairEvidence.get(key).domains.add(w.domain);
  }
  console.log(`  ${pairEvidence.size} candidate client pairs sharing a domain`);

  // ---- Connected components, so transitive chains can't silently blob ----
  const parent = new Map();
  const find = (x) => {
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)));
      x = parent.get(x);
    }
    return x;
  };
  const union = (x, y) => {
    if (!parent.has(x)) parent.set(x, x);
    if (!parent.has(y)) parent.set(y, y);
    const rx = find(x);
    const ry = find(y);
    if (rx !== ry) parent.set(rx, ry);
  };
  for (const { a, b } of pairEvidence.values()) union(a, b);

  const components = new Map(); // root -> Set(clientId)
  for (const id of parent.keys()) {
    const root = find(id);
    if (!components.has(root)) components.set(root, new Set());
    components.get(root).add(id);
  }

  // ---- Per-client context used to judge each component ------------------
  const domainsByClient = new Map();
  for (const w of websites) {
    if (!w.client_id || !w.domain) continue;
    if (!domainsByClient.has(w.client_id)) domainsByClient.set(w.client_id, new Set());
    domainsByClient.get(w.client_id).add(w.domain);
  }
  // Which distinct Lark company names (family roots) does this client touch?
  // A client spanning several different companies is a bundle, not one firm.
  const larkCompaniesByClient = new Map();
  for (const l of lines) {
    if (!l.client_id) continue;
    // Normalize hard before counting distinct companies: the raw values
    // carry trailing whitespace/newlines from Lark and sometimes arrive as
    // a markdown link, so "verz design" would otherwise be counted twice
    // and make a clean pair look like it spans two companies.
    const company = normalizeCompany(l.parent_company_name);
    if (!company) continue;
    if (!larkCompaniesByClient.has(l.client_id)) larkCompaniesByClient.set(l.client_id, new Set());
    larkCompaniesByClient.get(l.client_id).add(company);
  }

  // Contact email domains per client — an INDEPENDENT corroborating signal.
  // The merge decision rests on the shared website domain alone, but if two
  // client rows also share a contact email domain (aileen.ong@halcyonagri.com
  // appearing under both "Halcyon Agri Corporation Limited" and "Aileen Ong
  // and Vince Tan"), that is separate confirmation the rows are one company.
  // Recorded in the report so every merge can be audited afterwards rather
  // than taken on trust.
  const emailDomainsByClient = new Map();
  for (const c of contacts) {
    if (!c.client_id || !c.email) continue;
    for (const m of String(c.email).matchAll(/[\w.+-]+@([\w.-]+\.[a-z]{2,})/gi)) {
      const d = m[1].toLowerCase();
      if (!emailDomainsByClient.has(c.client_id)) emailDomainsByClient.set(c.client_id, new Set());
      emailDomainsByClient.get(c.client_id).add(d);
    }
  }

  const counts = (id) => ({
    plans: plans.filter((p) => p.client_id === id).length,
    tickets: tickets.filter((t) => t.client_id === id).length,
    lines: lines.filter((l) => l.client_id === id).length,
    websites: (domainsByClient.get(id) ?? new Set()).size,
  });

  const toMerge = [];
  const needsReview = [];

  for (const members of components.values()) {
    const ids = [...members];
    const memberInfo = ids.map((id) => ({
      id,
      name: clientById.get(id)?.name ?? "(missing)",
      domains: [...(domainsByClient.get(id) ?? [])],
      larkCompanies: [...(larkCompaniesByClient.get(id) ?? [])],
    }));

    // Every distinct Lark company name seen anywhere in this component.
    const allLarkCompanies = new Set(memberInfo.flatMap((m) => m.larkCompanies));

    // The shared domains ARE the pair evidence — do not try to recompute
    // them from websites.client_id. Only one side owns the website row for
    // the shared domain (that asymmetry is precisely what makes the pair a
    // candidate), so a recomputation would find no shared domain anywhere
    // and hold back every single pair.
    const idSet = new Set(ids);
    const sharedDomains = [
      ...new Set(
        [...pairEvidence.values()]
          .filter((p) => idSet.has(p.a) && idSet.has(p.b))
          .flatMap((p) => [...p.domains])
      ),
    ];

    const reasons = [];
    if (ids.length > 2) {
      reasons.push(`component has ${ids.length} clients, not a simple pair — transitive chaining risk`);
    }
    if (allLarkCompanies.size > 1) {
      reasons.push(`component spans ${allLarkCompanies.size} different Lark company names: ${[...allLarkCompanies].slice(0, 4).join(" | ")}`);
    }
    if (sharedDomains.length === 0) {
      reasons.push("no domain is actually shared between members");
    }

    // Last guard, applied only to otherwise-clean pairs. A shared domain
    // between a COMPANY and a PERSON'S NAME is unambiguous — Laravel simply
    // stored the contact instead of the firm. A shared domain between two
    // DIFFERENT COMPANY names is not: it can equally mean a vendor, parent,
    // or agency relationship where both legitimately touch one site. So if
    // there is no second signal (a shared contact email domain) and the two
    // names have no word in common, and the discarded side reads as an
    // organisation rather than a person, hold it for a human.
    // This is what separates "X Diamond Capital <- Ms. Kang Xu" (merge) from
    // "Dr. Mortgage <- OneStop Professional Consultancy" (ask).
    if (reasons.length === 0 && ids.length === 2) {
      const ORG_WORD = /\b(team|group|consultancy|consulting|services|solutions|technolog\w*|holdings|enterprise|corporation|company|associates|partners|international|agency|studio|systems|ltd|llp|llc|inc|pte)\b/i;
      const sorted = [...memberInfo].sort((x, y) => nameScore(y.name, sharedDomains) - nameScore(x.name, sharedDomains));
      const [surv, vict] = sorted;
      const survEmails = emailDomainsByClient.get(surv.id) ?? new Set();
      const victEmails = emailDomainsByClient.get(vict.id) ?? new Set();
      const emailOverlap = [...survEmails].some((d) => victEmails.has(d));

      const tok = (s) => new Set(cleanName(s).toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 4));
      const survTokens = tok(surv.name);
      const nameOverlap = [...tok(vict.name)].some((t) => survTokens.has(t));

      if (!emailOverlap && !nameOverlap && ORG_WORD.test(cleanName(vict.name))) {
        reasons.push(
          `both sides look like organisations ("${cleanName(surv.name)}" vs "${cleanName(vict.name)}") with no shared contact email domain and no shared word — a shared domain here could be a vendor/parent relationship rather than the same company`
        );
      }
    }

    if (reasons.length > 0) {
      needsReview.push({
        reason: reasons.join("; "),
        members: memberInfo.map((m) => ({ ...m, ...counts(m.id) })),
        sharedDomains,
      });
      continue;
    }

    // Confident: exactly two clients, one Lark company name, a real shared
    // domain. Survivor is the more company-like name.
    const sorted = [...memberInfo].sort((x, y) => nameScore(y.name, sharedDomains) - nameScore(x.name, sharedDomains));
    const survivor = sorted[0];
    const victim = sorted[1];
    // Lark names arrive with markdown links and embedded newlines (one real
    // value carries a whole Zoho invoice URL). If the survivor's name is
    // one of those, tidy it while we're already writing to the row —
    // recorded in the report so the rename is visible, not silent.
    const cleanedName = cleanName(survivor.name);
    const survivorEmails = emailDomainsByClient.get(survivor.id) ?? new Set();
    const victimEmails = emailDomainsByClient.get(victim.id) ?? new Set();
    const sharedEmailDomains = [...survivorEmails].filter((d) => victimEmails.has(d));
    toMerge.push({
      survivor: { ...survivor, ...counts(survivor.id) },
      victim: { ...victim, ...counts(victim.id) },
      renameTo: cleanedName !== survivor.name ? cleanedName : null,
      sharedDomains,
      sharedEmailDomains,
      corroboratedByEmail: sharedEmailDomains.length > 0,
      larkCompany: [...allLarkCompanies][0] ?? null,
    });
  }

  const emailBacked = toMerge.filter((m) => m.corroboratedByEmail).length;
  console.log(`\n  confident merges: ${toMerge.length}`);
  console.log(`    of which also corroborated by a shared contact email domain: ${emailBacked}`);
  console.log(`  held back for review: ${needsReview.length}`);

  writeFileSync(REPORT_FILE, JSON.stringify({ toMerge, needsReview }, null, 2));
  console.log(`  full report written to apps/web/merge-clients-report.json`);

  console.log("\nSample of confident merges (first 12):");
  for (const m of toMerge.slice(0, 12)) {
    console.log(
      `  KEEP "${m.survivor.name}" (${m.survivor.plans}p/${m.survivor.lines}sl/${m.survivor.tickets}t)  <-  DROP "${m.victim.name}" (${m.victim.plans}p/${m.victim.lines}sl/${m.victim.tickets}t)   shared: ${m.sharedDomains.join(", ")}`
    );
  }
  if (needsReview.length) {
    console.log("\nSample held back (first 8):");
    for (const r of needsReview.slice(0, 8)) {
      console.log(`  [${r.members.map((m) => `"${m.name}"`).join(", ")}] — ${r.reason}`);
    }
  }

  if (!apply) {
    console.log("\nDry run — nothing written. Re-run with --apply to merge.");
    return;
  }

  // ---- Apply ------------------------------------------------------------
  console.log("\nApplying merges...");
  let merged = 0;
  const ambiguousAliases = [];
  for (const m of toMerge) {
    const from = m.victim.id;
    const to = m.survivor.id;

    // Move every reference. contacts last, so its dedupe sees final state.
    for (const table of ["websites", "service_lines", "maintenance_plans", "tickets", "ai_conversations"]) {
      const { error } = await supabase.from(table).update({ client_id: to }).eq("client_id", from);
      if (error) throw new Error(`moving ${table} ${from} -> ${to}: ${error.message}`);
    }

    // Contacts: move, then drop any that duplicate one already on the
    // survivor (same email, or same name when there's no email).
    const survivorContacts = contacts.filter((c) => c.client_id === to);
    const victimContacts = contacts.filter((c) => c.client_id === from);
    const survivorKeys = new Set(survivorContacts.map((c) => (c.email || c.full_name || "").toLowerCase()));
    for (const c of victimContacts) {
      const key = (c.email || c.full_name || "").toLowerCase();
      if (key && survivorKeys.has(key)) {
        const { error } = await supabase.from("contacts").delete().eq("id", c.id);
        if (error) throw new Error(`deleting duplicate contact ${c.id}: ${error.message}`);
      } else {
        const { error } = await supabase.from("contacts").update({ client_id: to }).eq("id", c.id);
        if (error) throw new Error(`moving contact ${c.id}: ${error.message}`);
        survivorKeys.add(key);
      }
    }

    if (m.renameTo) {
      const { error } = await supabase.from("clients").update({ name: m.renameTo }).eq("id", to);
      if (error) throw new Error(`renaming survivor ${to}: ${error.message}`);
    }

    // Record the discarded name as an alias BEFORE deleting the row.
    // Without this the merge is undone on the next sync: Laravel's
    // maintenances rows still say "Agnes", and a row whose project_url
    // doesn't resolve to a website falls back to name matching, finds no
    // "Agnes", and creates her again. Observed for real, which is why this
    // exists. An alias already claimed by a DIFFERENT client is genuinely
    // ambiguous, so it's skipped and reported rather than overwritten.
    const alias = cleanName(m.victim.name).toLowerCase();
    if (alias) {
      const { data: existing } = await supabase.from("client_aliases").select("client_id").eq("alias", alias).maybeSingle();
      if (!existing) {
        const { error } = await supabase.from("client_aliases").insert({
          alias,
          client_id: to,
          source: "merge-duplicate-clients",
          note: `merged into "${m.renameTo ?? m.survivor.name}" on shared domain ${m.sharedDomains.join(", ")}${m.corroboratedByEmail ? ` (also shares contact email domain ${m.sharedEmailDomains.join(", ")})` : ""}`,
        });
        if (error) throw new Error(`recording alias "${alias}": ${error.message}`);
      } else if (existing.client_id !== to) {
        ambiguousAliases.push({ alias, alreadyPointsTo: existing.client_id, wantedToPointTo: to });
      }
    }

    const { error: delError } = await supabase.from("clients").delete().eq("id", from);
    if (delError) throw new Error(`deleting merged client ${from}: ${delError.message}`);

    merged++;
    if (merged % 20 === 0) console.log(`  merged ${merged}/${toMerge.length}`);
  }

  console.log(`\nDone. ${merged} clients merged away, ${needsReview.length} left for review.`);
  if (ambiguousAliases.length) {
    console.log(`  ${ambiguousAliases.length} aliases NOT recorded — the same name already resolves to a different client:`);
    for (const a of ambiguousAliases) console.log(`    "${a.alias}"`);
  }

  await writeAuditLog(supabase, {
    actorType: "system",
    actorId: "merge-duplicate-clients.mjs",
    entityTable: "clients,websites,service_lines,maintenance_plans,tickets,contacts",
    action: "update",
    metadata: {
      reason: "merged client rows proven to be the same company by a shared domain via a Lark family",
      clientsMerged: merged,
      heldForReview: needsReview.length,
      pairsConsidered: pairEvidence.size,
    },
  });
}

main().catch((err) => {
  console.error("MERGE FAILED:", err);
  process.exit(1);
});
