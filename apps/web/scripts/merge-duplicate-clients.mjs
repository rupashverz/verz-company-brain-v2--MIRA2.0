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
import { evaluateMerge } from "./merge-rules.mjs";
import { applyClientMerge } from "./merge-apply.mjs";
import { fetchAllOrdered } from "./paginate.mjs";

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

async function fetchAll(supabase, table, columns, opts) {
  return fetchAllOrdered(supabase, table, columns, opts);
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
  const pairEvidence = new Map(); // "a|b" -> { a, b, domains:Set, via:Set }
  const addPair = (a, b, domain, via) => {
    const key = pairKey(a, b);
    if (!pairEvidence.has(key)) pairEvidence.set(key, { a, b, domains: new Set(), via: new Set() });
    const p = pairEvidence.get(key);
    if (domain) p.domains.add(domain);
    p.via.add(via);
  };

  for (const l of lines) {
    if (!l.client_id || !l.website_id) continue;
    const w = websiteById.get(l.website_id);
    if (!w?.client_id || w.client_id === l.client_id) continue;
    addPair(l.client_id, w.client_id, w.domain, "straddling-service-line");
  }

  // ---- The SAME principle, stated directly: two website rows carrying one
  // canonical domain but owned by different clients -----------------------
  //
  // THIS WAS THE ONLY REAL SIGNAL ALL ALONG, and for a while the script could
  // not see it. Every candidate came from the loop above — a service line on
  // client A whose website belongs to client B — which detects a shared domain
  // only INDIRECTLY, via a record that straddles the boundary.
  //
  // `fix-service-line-owners.mjs` then moved every straddling line onto the
  // client owning its website, because a line and its website naming different
  // clients means one of the client-360 screens is lying. That fix was right.
  // But it drove the straddle count to zero, and with it every candidate pair —
  // so this script reported "0 candidates" while fourteen domains sat in the
  // database under two client records each, including two rows both named
  // "Almarc Engineering Pte Ltd" and three separate "Music Alchemist" records.
  //
  // The cleanup did not resolve the duplicates. It removed the evidence of
  // them. A detector that infers its signal from a second thing stops working
  // the moment that second thing is tidied up, and it fails SILENTLY — the run
  // looks clean, which is the most expensive way to be wrong. Assert the
  // property itself, not a side effect of it.
  const clientsByDomain = new Map();
  for (const w of websites) {
    if (!w.domain || !w.client_id) continue;
    if (!clientsByDomain.has(w.domain)) clientsByDomain.set(w.domain, new Set());
    clientsByDomain.get(w.domain).add(w.client_id);
  }
  for (const [domain, owners] of clientsByDomain) {
    if (owners.size < 2) continue;
    const ids = [...owners];
    // Every pair in the group. The component pass below is what stops a domain
    // held by three clients from silently fusing all three — it is allowed to
    // see the whole group and judge it, which is the point of that pass.
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) addPair(ids[i], ids[j], domain, "shared-website-domain");
    }
  }
  const viaWebsite = pairEvidence.size;

  // ---- Second evidence class: a STUB client whose contact's email domain
  // is another client's website domain ------------------------------------
  // Same principle (a domain identifies one company), applied to the email
  // rather than the website. Real shape: Lark created "SANDS GLOBAL PTE.
  // LTD." with contact michelle@sandsglobal.com.sg and nothing else, while
  // Laravel's records for sandsglobal.com.sg sit under a client called
  // "Michelle". One company, two rows, no service_line to connect them —
  // so the first rule above can't see it.
  //
  // Restricted to STUB clients (no maintenance_plans, service_lines or
  // tickets) on purpose. Between two clients that both hold real data, a
  // shared email domain is much weaker — staff email addresses get reused
  // across group companies, and a big client would chain into many others.
  // A stub has nothing to lose and everything to gain from being folded in.
  // Free email providers are excluded: @gmail.com identifies a person, not
  // a company.
  const FREE_EMAIL = new Set([
    "gmail.com", "yahoo.com", "yahoo.com.sg", "hotmail.com", "outlook.com",
    "icloud.com", "live.com", "qq.com", "163.com", "me.com",
  ]);
  const hasRealData = new Set();
  for (const p of plans) if (p.client_id) hasRealData.add(p.client_id);
  for (const l of lines) if (l.client_id) hasRealData.add(l.client_id);
  for (const t of tickets) if (t.client_id) hasRealData.add(t.client_id);

  const realClientsByWebsiteDomain = new Map(); // domain -> Set(clientId)
  for (const w of websites) {
    if (!w.domain || !w.client_id || !hasRealData.has(w.client_id)) continue;
    if (!realClientsByWebsiteDomain.has(w.domain)) realClientsByWebsiteDomain.set(w.domain, new Set());
    realClientsByWebsiteDomain.get(w.domain).add(w.client_id);
  }

  // Stub merges are handled SEPARATELY from the component analysis below,
  // and deliberately so. Connected components exist to stop transitive
  // chaining fusing unrelated firms — but that risk only arises when both
  // sides hold real data. A stub holds none, so folding stub S into real
  // client R cannot merge R with anything else. Treating them as edges in
  // the same graph actively caused harm: several stubs pointing at one
  // bundle client ("Michelle", who holds websites for several unrelated
  // companies) produced a single 7-client component that was then rightly
  // rejected wholesale — losing every individually-valid stub merge with it.
  // Each stub is judged on its own, and skipped if its contacts point at
  // more than one real client.
  const stubTargets = new Map(); // stubId -> Map(realClientId -> Set(domain))
  for (const c of contacts) {
    if (!c.client_id || hasRealData.has(c.client_id) || !c.email) continue;
    for (const m of String(c.email).matchAll(/[\w.+-]+@([\w.-]+\.[a-z]{2,})/gi)) {
      const edom = m[1].toLowerCase();
      if (FREE_EMAIL.has(edom)) continue;
      const owners = realClientsByWebsiteDomain.get(edom);
      // Exactly one owner, or the domain is ambiguous and gets left alone.
      if (!owners || owners.size !== 1) continue;
      const owner = [...owners][0];
      if (owner === c.client_id) continue;
      if (!stubTargets.has(c.client_id)) stubTargets.set(c.client_id, new Map());
      const t = stubTargets.get(c.client_id);
      if (!t.has(owner)) t.set(owner, new Set());
      t.get(owner).add(edom);
    }
  }

  console.log(`  ${pairEvidence.size} candidate client pairs via a shared website domain`);
  console.log(`  ${stubTargets.size} stub clients linked to a real client by contact email domain`);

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
    const componentPairs = [...pairEvidence.values()].filter((p) => idSet.has(p.a) && idSet.has(p.b));
    const sharedDomains = [...new Set(componentPairs.flatMap((p) => [...p.domains]))];
    const evidenceVia = [...new Set(componentPairs.flatMap((p) => [...p.via]))];

    // Every decision goes through the shared rulebook in merge-rules.mjs —
    // CP1 name-alone-never-enough, CP2 different-companies-are-different-
    // clients, CP4 no-transitive-chaining, CP5 never-fuse-two-data-holding-
    // records, CP6 org-vs-org-needs-a-second-signal. Keeping the ladder in
    // one module means the rules can't drift between this script and
    // anything else that merges.
    const ordered = [...memberInfo].sort((x, y) => nameScore(y.name, sharedDomains) - nameScore(x.name, sharedDomains));
    const [candSurvivor, candVictim] = ordered;
    const asSide = (m) => ({
      id: m.id,
      name: m.name,
      domains: m.domains,
      companies: m.larkCompanies,
      emailDomains: [...(emailDomainsByClient.get(m.id) ?? [])],
      hasData: counts(m.id).plans + counts(m.id).lines + counts(m.id).tickets > 0,
      // CP7 needs plans and service lines SEPARATELY from tickets: those two
      // name a firm, a ticket only names whoever raised it.
      plans: counts(m.id).plans,
      lines: counts(m.id).lines,
    });

    const reasons = [];
    const verdict = evaluateMerge(asSide(candSurvivor), asSide(candVictim ?? candSurvivor), {
      sharedDomains,
      componentSize: ids.length,
    });
    if (!verdict.merge) reasons.push(`[${verdict.checkpoint}] ${verdict.reason}`);

    if (reasons.length > 0) {
      needsReview.push({
        reason: reasons.join("; "),
        members: memberInfo.map((m) => ({ ...m, ...counts(m.id) })),
        sharedDomains,
        evidenceVia,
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
      evidenceVia,
      sharedEmailDomains,
      corroboratedByEmail: sharedEmailDomains.length > 0,
      larkCompany: [...allLarkCompanies][0] ?? null,
    });
  }

  // ---- Stub merges, judged one at a time (see the note above) ------------
  const mergedAway = new Set(toMerge.map((m) => m.victim.id));
  const survivingFrom = new Set(toMerge.map((m) => m.survivor.id));
  for (const [stubId, targets] of stubTargets) {
    const stub = clientById.get(stubId);
    if (!stub) continue;
    // Don't touch anything the website-domain pass already claimed — those
    // decisions were made with different (component-aware) evidence.
    if (mergedAway.has(stubId) || survivingFrom.has(stubId)) continue;

    if (targets.size !== 1) {
      needsReview.push({
        reason: `stub client's contact emails point at ${targets.size} different real clients — ambiguous`,
        members: [{ id: stubId, name: stub.name, ...counts(stubId) }],
        sharedDomains: [...new Set([...targets.values()].flatMap((s) => [...s]))],
        evidenceVia: ["stub-contact-email-domain"],
      });
      continue;
    }

    const [targetId, domains] = [...targets.entries()][0];
    if (mergedAway.has(targetId)) continue; // target itself is being merged away
    const target = clientById.get(targetId);
    if (!target) continue;

    // The real client always survives — it holds the data — and is NEVER
    // renamed here, even though the stub usually carries the nicer company
    // name ("SANDS GLOBAL PTE. LTD." vs "Michelle"). The reason is that
    // several of these survivors are BUNDLE rows: Laravel filed a person's
    // name against websites for many unrelated companies, so "Michelle"
    // legitimately holds 23 maintenance plans across several firms.
    // Renaming her to "Ampersand Design Pte Ld" because one stub matched
    // would mislabel every other company's records underneath her.
    //
    // The company name is preserved as an ALIAS instead, so searching for
    // it still resolves to the client that actually holds the data —
    // search_clients queries client_aliases for exactly this reason.
    const domainList = [...domains];
    toMerge.push({
      survivor: { id: targetId, name: target.name, domains: [...(domainsByClient.get(targetId) ?? [])], larkCompanies: [], ...counts(targetId) },
      victim: { id: stubId, name: stub.name, domains: [], larkCompanies: [], ...counts(stubId) },
      renameTo: null,
      sharedDomains: domainList,
      evidenceVia: ["stub-contact-email-domain"],
      sharedEmailDomains: domainList,
      corroboratedByEmail: true,
      larkCompany: null,
    });
    mergedAway.add(stubId);
  }

  const emailBacked = toMerge.filter((m) => m.corroboratedByEmail).length;
  /**
   * ── THE TWO PATHS MUST NOT DISAGREE SILENTLY (found 2026-09-01) ──────────
   *
   * There are two ways a pair reaches `toMerge`. The COMPONENT path runs every
   * checkpoint in `merge-rules.mjs`. The STUB path does not call
   * `evaluateMerge` at all — it has its own narrower guards (one target only,
   * no free-email domains, victim holds no records) and the comment above it
   * justifies bypassing the CONNECTED-COMPONENT reasoning, which is sound.
   *
   * What that comment does not say, and what is true, is that bypassing the
   * component analysis means bypassing **all ten checkpoints**, not one.
   *
   * On live data it already diverges. `Momiko` / `IR CORPORATION PTE LTD
   * (Duplicate)` sat in BOTH lists in the same run — approved by the stub
   * path, and held by CP2 on the grounds that the Lark names "ir" and "ir
   * duplicate" are two different companies. Nothing in the report said so; you
   * had to compare the two lists by id to notice.
   *
   * **In that particular case the stub path is probably right** — "duplicate"
   * is not a company name, and CP2 is misreading a suffix. That is not the
   * point. The point is that a pair a checkpoint REFUSED was going to be
   * merged by another route, and the next disagreement might be the one where
   * the checkpoint is right. This repository's most expensive recurring defect
   * is two code paths that can disagree about the same question, and this is
   * that shape sitting inside the script whose entire job is to be careful.
   *
   * So a disagreement is resolved by HOLDING, and the reason names both
   * verdicts. It is the same direction everything else here fails: an
   * unrecognised value falls back to the strict path, an ambiguous price
   * reports rather than guesses, an empty row cannot corroborate. A human can
   * still settle it with `--approve`, which is exactly what that flag is for.
   */
  {
    const heldIds = new Map(); // clientId -> the reason its group was held
    for (const g of needsReview) {
      for (const m of g.members ?? []) heldIds.set(m.id, g.reason);
    }
    const kept = [];
    for (const m of toMerge) {
      const clash = [m.survivor?.id, m.victim?.id].find((id) => id && heldIds.has(id));
      if (!clash) {
        kept.push(m);
        continue;
      }
      needsReview.push({
        reason:
          `[CONFLICT] the stub path approved "${m.victim?.name}" -> "${m.survivor?.name}", ` +
          `and a checkpoint held the same clients: ${heldIds.get(clash)} ` +
          `Two paths reached opposite verdicts on one pair, so it is held for a person. ` +
          `Settle it with --approve if the merge is right.`,
        members: [m.survivor, m.victim].filter(Boolean),
        sharedDomains: m.sharedDomains ?? [],
      });
    }
    if (kept.length !== toMerge.length) {
      console.log(
        `\n  ${toMerge.length - kept.length} merge(s) withdrawn: the stub path and a checkpoint disagreed.`
      );
    }
    toMerge.length = 0;
    toMerge.push(...kept);
  }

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

  // ---- Human-approved groups ----------------------------------------------
  //
  // Rupash, 2026-08-16: "those obvious one can merge". This script's own
  // checkpoints deliberately refuse anything they cannot prove, and that is
  // correct — but a person who knows the clients can settle a case the rules
  // cannot. --approve takes a file of member-id groups a human has looked at
  // and merges exactly those.
  //
  // NOT A BYPASS OF THE CHECKPOINTS. A group still has to have been HELD by
  // them to be eligible, so an approval file can never merge something the
  // script never examined; and every approved merge goes through the same
  // alias-recording, contact-moving apply path below. What the file overrides
  // is the verdict, not the machinery.
  //
  // THE SURVIVOR IS STILL CHOSEN BY nameScore, not by the file. Which record
  // survives is a mechanical question the script answers better than a person
  // reading a list — that heuristic is what stops "Steven and Brain" beating
  // "Spillstation Asia".
  const approveIdx = process.argv.indexOf("--approve");
  if (approveIdx !== -1) {
    const approved = JSON.parse(readFileSync(process.argv[approveIdx + 1], "utf8"));
    const wanted = new Set(approved.map((g) => [...g.ids].sort().join("|")));
    const stillHeld = [];
    let promoted = 0;
    for (const g of needsReview) {
      const sig = g.members.map((m) => m.id).sort().join("|");
      if (!wanted.has(sig)) {
        stillHeld.push(g);
        continue;
      }
      const shared = g.sharedDomains ?? [];
      const info = g.members.map((m) => ({
        ...m,
        domains: [...(domainsByClient.get(m.id) ?? [])],
      }));
      const sorted = [...info].sort((x, y) => nameScore(y.name, shared) - nameScore(x.name, shared));
      const survivor = sorted[0];
      for (const victim of sorted.slice(1)) {
        toMerge.push({
          survivor: { ...survivor, larkCompanies: [], ...counts(survivor.id) },
          victim: { ...victim, larkCompanies: [], ...counts(victim.id) },
          renameTo: null,
          sharedDomains: shared,
          evidenceVia: ["human-approved"],
          sharedEmailDomains: [],
          corroboratedByEmail: false,
          larkCompany: null,
        });
      }
      promoted++;
    }
    needsReview.length = 0;
    needsReview.push(...stillHeld);
    console.log(`\n  ${promoted} group(s) promoted on human approval; ${needsReview.length} still held`);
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

    // The move/dedupe/alias/delete sequence lives in `merge-apply.mjs`, shared
    // with `merge-markdown-duplicate-clients.mjs`. That script proves identity
    // from a shared contact EMAIL rather than a shared domain, but the
    // consequences of a merge are identical, and keeping a second copy of them
    // is how two implementations of one rule drift apart. THIS script still
    // owns the decision — nothing in merge-apply.mjs judges whether two rows
    // are the same company.
    const { ambiguousAlias } = await applyClientMerge(supabase, {
      from,
      to,
      victimName: m.victim.name,
      renameTo: m.renameTo,
      aliasSource: "merge-duplicate-clients",
      aliasNote: `merged into "${m.renameTo ?? m.survivor.name}" on shared domain ${m.sharedDomains.join(", ")}${m.corroboratedByEmail ? ` (also shares contact email domain ${m.sharedEmailDomains.join(", ")})` : ""}`,
      cleanName,
    });
    if (ambiguousAlias) ambiguousAliases.push(ambiguousAlias);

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
