#!/usr/bin/env node
/**
 * Split client records that bundle several unrelated companies.
 *
 * THE PROBLEM, confirmed by Rupash from the maintenance portal 2026-08-15
 *
 * Laravel's `client_name` is frequently a CONTACT PERSON, not a company:
 * one portal screen showed "The Plastic & Aesthetic Practice Pte Ltd",
 * "Taishio", "Sands Global", "Welcia Singapore" and "Aircold Pte Ltd" all
 * filed under the single client name "Michelle". The real company name is
 * in `project_name`.
 *
 * Because the sync used to resolve client identity on client_name, every
 * row sharing a first name collapsed into one client. Measured on live
 * data: 425 client records had absorbed 1,295 distinct companies between
 * them; the worst single record held 22. Every bundle name is a person —
 * Michelle, David, Daniel, Nicole, Alvin, Jason.
 *
 * sync-laravel.mjs no longer creates these (company name is now the
 * identity key). This script repairs the records that already exist.
 *
 * WHAT IT DOES, per bundled client:
 *   - groups that client's maintenance_plans by company (project_name)
 *   - keeps the largest group on the original record and renames it to that
 *     company, so existing links stay valid for the biggest slice
 *   - creates one new client per other company and moves its plans,
 *     websites and service_lines across
 *   - gives each resulting client only the contacts ITS OWN plans name, via
 *     `maintenance_plans.contact_email` (migration 0016). It used to copy the
 *     whole bundle's contact list to every company, on the reasoning that the
 *     person is genuinely the contact for all of them. True, but their address
 *     is not: `ken@reca.edu.sg` is Ken at RECA, not at Toppan Forms, and that
 *     one run put twelve contacts on a company with two. See
 *     fix-split-contacts.mjs, which removed 2,968 of them afterwards
 *   - records the old bundle name as an alias of the largest group, so a
 *     search for "Michelle" still lands somewhere sensible, and so the
 *     Laravel sync's alias step keeps resolving rows that predate the split
 *
 * WHAT IT REFUSES TO TOUCH:
 *   - tickets. A ticket is linked by domain, and re-pointing thousands of
 *     them is a separate job with its own verification; they stay on the
 *     original record and are reported.
 *   - companies whose plans have no usable project_name.
 *
 * Usage:
 *   node scripts/split-bundled-clients.mjs           # dry run + report
 *   node scripts/split-bundled-clients.mjs --apply
 */

import { readFileSync, writeFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { writeAuditLog } from "./audit-log.mjs";
import { canonicalDomain } from "./canonical-domain.mjs";

const REPORT_FILE = new URL("../split-clients-report.json", import.meta.url);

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

const cleanName = (s) =>
  String(s ?? "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\s+/g, " ").trim();

// Second-level domains that are really part of the suffix, so the
// registrable name is one label further left. Not the full Public Suffix
// List — just the ones that actually occur in Verz's Singapore/SEA client
// base, which is all this needs to get right.
const SLD = new Set(["com", "edu", "org", "net", "gov", "co", "ac", "biz", "edu", "or", "ne"]);

/**
 * The company-level domain: math.nus.edu.sg -> nus.edu.sg.
 *
 * Used ONLY to detect that two sites belong to the same domain family, not
 * to decide they are the same client. Rupash's correction, 2026-08-15:
 * subdomains "will be treated as two different companies or may be sister
 * companies and may have different or same client" — so whether
 * math.nus.edu.sg and physics.nus.edu.sg are one client or ten is a
 * judgement this script is not entitled to make in either direction.
 * Collapsing them silently would be as wrong as splitting them silently.
 * Domain families spanning several subdomains are therefore left exactly as
 * they are and listed in the report for a human to decide.
 */
function registrableDomain(raw) {
  const host = canonicalDomain(raw);
  if (!host) return null;
  const parts = host.split(".");
  if (parts.length <= 2) return host;
  const last2 = parts.slice(-2);
  return SLD.has(last2[0]) ? parts.slice(-3).join(".") : last2.join(".");
}

async function main() {
  const apply = process.argv.includes("--apply");
  const env = loadEnvLocal();
  const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
  });

  console.log("Reading current state...");
  const [clients, plans, websites, lines, contacts, tickets] = await Promise.all([
    fetchAll(supabase, "clients", "id, name, status, notes"),
    fetchAll(supabase, "maintenance_plans", "id, client_id, website_id, project_name, project_url, contact_email"),
    fetchAll(supabase, "websites", "id, client_id, domain, primary_url"),
    fetchAll(supabase, "service_lines", "id, client_id, website_id"),
    fetchAll(supabase, "contacts", "id, client_id, full_name, email, phone, role, is_primary"),
    fetchAll(supabase, "tickets", "id, client_id"),
  ]);
  const clientById = new Map(clients.map((c) => [c.id, c]));
  console.log(`  ${clients.length} clients, ${plans.length} maintenance_plans`);

  // Group each client's plans by company name.
  const plansByClient = new Map();
  for (const p of plans) {
    if (!p.client_id) continue;
    if (!plansByClient.has(p.client_id)) plansByClient.set(p.client_id, []);
    plansByClient.get(p.client_id).push(p);
  }

  // GROUP BY DOMAIN, NOT BY project_name.
  //
  // project_name is the company for most rows, but for some clients it is a
  // per-project or per-department label: one record held "NUS - Maths -
  // 17.07.2020", "NUS - Physics", "NUS CIRC", "NUS RSU" and so on. Grouping
  // on the name would have shattered that single university into 22 clients.
  // The domain is the reliable company boundary — every NUS project shares
  // nus.edu.sg, while Michelle's companies each have their own domain — so
  // group on the canonical domain and fall back to project_name only when a
  // row has no usable url at all.
  const bundles = [];
  const heldEntirely = [];
  for (const [clientId, clientPlans] of plansByClient) {
    const byCompany = new Map();
    let unnamed = 0;
    for (const p of clientPlans) {
      const company = cleanName(p.project_name);
      // Group on the FULL hostname. The registrable domain is used further
      // down only to spot that several groups belong to one domain family,
      // which is then held back rather than decided either way.
      const domain = canonicalDomain(p.project_url);
      if (!company && !domain) {
        unnamed++;
        continue;
      }
      const key = domain ?? `name:${company.toLowerCase()}`;
      if (!byCompany.has(key)) {
        byCompany.set(key, { company: company || domain, domain: domain ?? null, plans: [] });
      }
      const g = byCompany.get(key);
      g.plans.push(p);
      // Prefer a real company name over a bare domain as the label.
      if (!g.company && company) g.company = company;
    }
    if (byCompany.size < 2) continue;

    // Only split out groups that have a real DOMAIN. A group keyed on
    // project_name alone is not trustworthy evidence of a separate company:
    // one record's plans read "NUS - Maths - 17.07.2020", "NUS - Physics",
    // "NUS - Chemistry" — ten separate names, no urls, and obviously one
    // university. Those stay put and are reported, rather than being
    // shattered into ten clients on the strength of a label.
    const all = [...byCompany.values()].sort((a, b) => b.plans.length - a.plans.length);
    const domainGroups = all.filter((g) => g.domain);
    let nameOnlyGroups = all.filter((g) => !g.domain);

    // HISTORY MUST NOT BE TORN IN HALF. Older maintenance rows sometimes
    // have no project_url while the same company's newer rows do. Splitting
    // on domain alone would move this year's record to a new client and
    // strand last year's on the original — destroying exactly the renewal
    // history Rupash asked to protect ("should not merge else will lose the
    // history of how many years they are renewing with us"). So a
    // name-only group is folded into the domain group carrying the same
    // company name, and its plans travel with it.
    const remainingNameOnly = [];
    for (const g of nameOnlyGroups) {
      const match = domainGroups.find(
        (d) => cleanName(d.company).toLowerCase() === cleanName(g.company).toLowerCase()
      );
      if (match) match.plans.push(...g.plans);
      else remainingNameOnly.push(g);
    }
    nameOnlyGroups = remainingNameOnly;
    domainGroups.sort((x, y) => y.plans.length - x.plans.length);

    // Subdomain families: several groups sharing one registrable domain
    // (math./physics./chemistry.nus.edu.sg). Whether those are one client,
    // sister companies, or separate clients is a business fact this script
    // cannot infer, so they are NOT split and NOT collapsed — they stay put
    // and get listed for a decision.
    const familyCounts = new Map();
    for (const g of domainGroups) {
      const fam = registrableDomain(g.domain) ?? g.domain;
      familyCounts.set(fam, (familyCounts.get(fam) ?? 0) + 1);
    }
    const subdomainFamilies = [...familyCounts.entries()].filter(([, n]) => n > 1).map(([fam]) => fam);

    // DECIDED by Rupash, 2026-08-16: "you can mark them seperate for now.. NUS
    // are also sepeartes but they are sister companies."
    //
    // So `hcli.org` and `sgln.hcli.org`, the ten nus.edu.sg departments,
    // Kumon's country sites and Solis Benelux/Swiss each become their own
    // client. The sister-company relationship between them is real and is NOT
    // modelled anywhere yet — there is no `client_relationships` table — so
    // splitting loses that fact. Recorded here rather than silently: the
    // alternative was leaving four person-name bundles holding several
    // companies each, which loses more.
    //
    // Behind a flag rather than changed outright, because the script's default
    // caution is correct for anyone running it without that decision in hand.
    const splitFamilies = process.argv.includes("--split-subdomain-families");
    const undecidable = splitFamilies ? new Set() : new Set(subdomainFamilies);

    const splittable = domainGroups.filter((g) => !undecidable.has(registrableDomain(g.domain) ?? g.domain));
    const heldSubdomainGroups = domainGroups.filter((g) => undecidable.has(registrableDomain(g.domain) ?? g.domain));

    if (splittable.length < 2) {
      // Nothing here can be split safely — typically because every group
      // belongs to ONE domain family (all ten of the nus.edu.sg
      // departments). Record it rather than dropping it silently, so the
      // "should these be one client or several?" question is visible
      // instead of just quietly never happening.
      if (heldSubdomainGroups.length > 1) {
        heldEntirely.push({
          client: clientById.get(clientId)?.name ?? "(missing)",
          clientId,
          reason: "every site belongs to one domain family — could be one client, sister companies, or separate clients; not a call this script should make",
          sites: heldSubdomainGroups.map((g) => ({ company: g.company, domain: g.domain, plans: g.plans.length })),
        });
      }
      continue;
    }

    bundles.push({
      clientId,
      clientName: clientById.get(clientId)?.name ?? "(missing)",
      groups: splittable,
      nameOnlyGroups: nameOnlyGroups.map((g) => ({ company: g.company, plans: g.plans.length })),
      subdomainFamiliesHeld: heldSubdomainGroups.map((g) => ({ company: g.company, domain: g.domain, plans: g.plans.length })),
      unnamedPlans: unnamed,
    });
  }

  bundles.sort((a, b) => b.groups.length - a.groups.length);

  const websitesByClient = new Map();
  for (const w of websites) {
    if (!w.client_id) continue;
    if (!websitesByClient.has(w.client_id)) websitesByClient.set(w.client_id, []);
    websitesByClient.get(w.client_id).push(w);
  }
  const linesByWebsite = new Map();
  for (const l of lines) {
    if (!l.website_id) continue;
    if (!linesByWebsite.has(l.website_id)) linesByWebsite.set(l.website_id, []);
    linesByWebsite.get(l.website_id).push(l);
  }
  const ticketCount = new Map();
  for (const t of tickets) if (t.client_id) ticketCount.set(t.client_id, (ticketCount.get(t.client_id) ?? 0) + 1);

  const totalNewClients = bundles.reduce((n, b) => n + b.groups.length - 1, 0);
  console.log(`\n  ${bundles.length} bundled client records`);
  console.log(`  ${bundles.reduce((n, b) => n + b.groups.length, 0)} companies inside them`);
  console.log(`  ${totalNewClients} new client records would be created`);
  console.log(`  ${bundles.reduce((n, b) => n + (ticketCount.get(b.clientId) ?? 0), 0)} tickets stay on the original record (not re-pointed)`);

  const report = bundles.map((b) => ({
    client: b.clientName,
    clientId: b.clientId,
    tickets: ticketCount.get(b.clientId) ?? 0,
    unnamedPlans: b.unnamedPlans,
    keepsName: b.groups[0].company,
    splitsInto: b.groups.map((g) => ({ company: g.company, domain: g.domain, plans: g.plans.length })),
    leftOnOriginalNoDomain: b.nameOnlyGroups,
    leftOnOriginalSubdomainFamily: b.subdomainFamiliesHeld,
  }));
  writeFileSync(REPORT_FILE, JSON.stringify({ toSplit: report, heldForYourDecision: heldEntirely }, null, 2));
  console.log(`  report written to apps/web/split-clients-report.json`);

  console.log("\nWorst 10 bundles:");
  for (const b of bundles.slice(0, 10)) {
    console.log(`  "${b.clientName}" -> ${b.groups.length} companies: ${b.groups.slice(0, 5).map((g) => g.company).join(", ")}${b.groups.length > 5 ? ", …" : ""}`);
  }

  if (!apply) {
    console.log("\nDry run — nothing written. Re-run with --apply to split.");
    return;
  }

  console.log("\nApplying splits...");
  let created = 0;
  let movedPlans = 0;
  let movedWebsites = 0;
  let movedLines = 0;

  for (const b of bundles) {
    const [keep, ...rest] = b.groups;
    const original = clientById.get(b.clientId);
    const originalName = original?.name ?? "";
    const originalContacts = contacts.filter((c) => c.client_id === b.clientId);
    const clientWebsites = websitesByClient.get(b.clientId) ?? [];

    for (const group of rest) {
      const { data: newClient, error: cErr } = await supabase
        .from("clients")
        .insert({
          name: group.company,
          status: original?.status ?? "active",
          notes: `Split from the bundled client record "${originalName}" on 2026-08-15. Laravel filed several companies under that one contact name; see split-bundled-clients.mjs.`,
        })
        .select("id")
        .single();
      if (cErr) throw new Error(`creating client "${group.company}": ${cErr.message}`);
      created++;

      const planIds = group.plans.map((p) => p.id);
      const { error: pErr } = await supabase.from("maintenance_plans").update({ client_id: newClient.id }).in("id", planIds);
      if (pErr) throw new Error(`moving plans to "${group.company}": ${pErr.message}`);
      movedPlans += planIds.length;

      // Move the websites these plans point at, and any service_lines on them.
      const websiteIds = [...new Set(group.plans.map((p) => p.website_id).filter(Boolean))];
      const ownWebsiteIds = websiteIds.filter((id) => clientWebsites.some((w) => w.id === id));
      if (ownWebsiteIds.length) {
        const { error: wErr } = await supabase.from("websites").update({ client_id: newClient.id }).in("id", ownWebsiteIds);
        if (wErr) throw new Error(`moving websites to "${group.company}": ${wErr.message}`);
        movedWebsites += ownWebsiteIds.length;

        const lineIds = ownWebsiteIds.flatMap((id) => (linesByWebsite.get(id) ?? []).map((l) => l.id));
        if (lineIds.length) {
          const { error: lErr } = await supabase.from("service_lines").update({ client_id: newClient.id }).in("id", lineIds);
          if (lErr) throw new Error(`moving service_lines to "${group.company}": ${lErr.message}`);
          movedLines += lineIds.length;
        }
      }

      // ONLY THE CONTACTS THIS COMPANY'S OWN PLANS NAME.
      //
      // This used to copy the bundle's ENTIRE contact list onto every company,
      // reasoning that "the contact person is the contact for every company in
      // the bundle — that is precisely why Laravel filed them together". The
      // premise is right and the conclusion does not follow: Ken IS the contact
      // for all five of his companies, but `ken@reca.edu.sg` is his address AT
      // RECA, not at Toppan Forms. Copying every address to every company
      // conflates "this person is our contact here" with "this is their address
      // here", and Toppan Forms ended up holding twelve contacts including Ken
      // at Wayward Tours, Dessert Guru, RECC, PAF Advisory and Perfect Pairing.
      //
      // It poisoned two things beyond tidiness: `search_clients` surfaces
      // colleagues by matching everyone on the same @company-domain, and the
      // merge script counts a shared contact email domain as corroborating
      // evidence.
      //
      // The fix was already in the schema and went unused. Migration 0016 put
      // `contact_name`/`contact_email` on `maintenance_plans` for exactly this,
      // and its own header said so: "Without it the pending bundle split would
      // have copied all ten Michelles onto all fifteen companies." It did.
      // 2,968 contacts were removed afterwards by fix-split-contacts.mjs.
      //
      // A contact with NO email is still copied: there is nothing to attribute
      // it by, and dropping an unattributable person loses information that
      // exists nowhere else.
      const groupEmails = new Set(
        group.plans.map((p) => String(p.contact_email ?? "").trim().toLowerCase()).filter(Boolean)
      );
      const groupContacts = originalContacts.filter(
        (c) => !c.email || groupEmails.has(String(c.email).trim().toLowerCase())
      );
      for (const c of groupContacts) {
        const { error: ctErr } = await supabase.from("contacts").insert({
          client_id: newClient.id,
          full_name: c.full_name,
          email: c.email,
          phone: c.phone,
          role: c.role,
          is_primary: c.is_primary,
        });
        if (ctErr) throw new Error(`copying contact to "${group.company}": ${ctErr.message}`);
      }
    }

    // Rename the original to the company it keeps, and remember the old
    // bundle name so searches and the sync's alias step still resolve it.
    if (originalName && cleanName(originalName).toLowerCase() !== keep.company.toLowerCase()) {
      const { error: rErr } = await supabase.from("clients").update({ name: keep.company }).eq("id", b.clientId);
      if (rErr) throw new Error(`renaming ${b.clientId}: ${rErr.message}`);

      const alias = cleanName(originalName).toLowerCase();
      const { data: ex } = await supabase.from("client_aliases").select("client_id").eq("alias", alias).maybeSingle();
      if (!ex) {
        await supabase.from("client_aliases").insert({
          alias,
          client_id: b.clientId,
          source: "split-bundled-clients",
          note: `former bundled record holding ${b.groups.length} companies; renamed to its largest, "${keep.company}"`,
        });
      }
    }

    if (created % 50 === 0 && created) console.log(`  created ${created}/${totalNewClients}`);
  }

  console.log(`\nDone. ${created} clients created, ${movedPlans} plans / ${movedWebsites} websites / ${movedLines} service_lines moved.`);

  await writeAuditLog(supabase, {
    actorType: "system",
    actorId: "split-bundled-clients.mjs",
    entityTable: "clients,maintenance_plans,websites,service_lines,contacts",
    action: "update",
    metadata: {
      reason: "Laravel filed several companies under one contact person's name; split into one client per company",
      bundlesSplit: bundles.length,
      clientsCreated: created,
      plansMoved: movedPlans,
      websitesMoved: movedWebsites,
      serviceLinesMoved: movedLines,
    },
  });
}

main().catch((err) => {
  console.error("SPLIT FAILED:", err);
  process.exit(1);
});
