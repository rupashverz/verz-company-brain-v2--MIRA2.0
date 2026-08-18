#!/usr/bin/env node
/**
 * Post-sync data integrity checks.
 *
 * Every check here exists because the corresponding bug ACTUALLY HAPPENED
 * and was found by hand, usually only because Rupash doubted a claim and
 * asked. The point of this file is that none of them can silently come back
 * on a future sync run: each sync script calls verifySync() at the end, and
 * a regression prints a loud FAIL rather than being discovered months later.
 *
 * Design rules for anything added here:
 *  - Check the AGGREGATE, never a single spot-checked example. The
 *    Laravel<->Lark bridging bug survived a "verified with a real client"
 *    claim precisely because one working example proves nothing about the
 *    other 99%.
 *  - Thresholds are set just below what the data does TODAY after a
 *    known-good sync, so drift trips them. They are not aspirational.
 *  - A check that can't fail is worse than no check — it reads as coverage
 *    while providing none.
 *
 * Usage:
 *   node scripts/sync-verify.mjs              # run all checks standalone
 *   import { verifySync } from "./sync-verify.mjs"   # called by sync scripts
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { canonicalDomain } from "./canonical-domain.mjs";
import { checkHistoryPreserved } from "./merge-rules.mjs";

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

const normalizeDomain = canonicalDomain;

/**
 * Returns { passed, failed, checks: [{name, ok, detail}] }. Never throws on
 * a failed CHECK (that's a data problem to report, not a crash) — only on an
 * error actually reading the database.
 */
export async function verifySync(supabase, { verbose = true } = {}) {
  const checks = [];
  const check = (name, ok, detail) => {
    checks.push({ name, ok, detail });
    if (verbose) console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  };

  const [clients, websites, contacts, plans, lines, ticketRows, types] = await Promise.all([
    fetchAll(supabase, "clients", "id, name"),
    fetchAll(supabase, "websites", "id, client_id, primary_url, domain"),
    fetchAll(supabase, "contacts", "id, client_id, email"),
    fetchAll(supabase, "maintenance_plans", "id, client_id, website_id, project_url, plan_type, laravel_type_id, laravel_maintenance_id, project_type_raw, hosting_type_raw"),
    fetchAll(supabase, "service_lines", "id, client_id, website_id, lark_record_id, domain_linked, domain_from_description, synced_at, source_deleted_at"),
    fetchAll(supabase, "tickets", "id, client_id"),
    fetchAll(supabase, "maintenance_types", "id, title"),
  ]);

  // 1. Laravel <-> Lark bridging. THE regression that mattered most: child
  // Lark records used to never try their own domain, so a domain present in
  // both systems resolved to two different clients. Was 4/308 correct
  // (98.7% broken); is 289/304 now. Anything below 90% means the
  // family-based resolution in sync-lark.mjs has regressed.
  const laravelDomainToClients = new Map();
  for (const p of plans) {
    const d = normalizeDomain(p.project_url);
    if (!d || !p.client_id) continue;
    if (!laravelDomainToClients.has(d)) laravelDomainToClients.set(d, new Set());
    laravelDomainToClients.get(d).add(p.client_id);
  }
  const larkDomainToClients = new Map();
  for (const l of lines) {
    const d = normalizeDomain(l.domain_linked ?? l.domain_from_description);
    if (!d || !l.client_id) continue;
    if (!larkDomainToClients.has(d)) larkDomainToClients.set(d, new Set());
    larkDomainToClients.get(d).add(l.client_id);
  }
  let shared = 0;
  let merged = 0;
  const splitExamples = [];
  for (const [domain, laravelClients] of laravelDomainToClients) {
    const larkClients = larkDomainToClients.get(domain);
    if (!larkClients) continue;
    shared++;
    const overlaps = [...laravelClients].some((c) => larkClients.has(c));
    if (overlaps) merged++;
    else if (splitExamples.length < 5) splitExamples.push(domain);
  }
  const mergeRate = shared ? merged / shared : 1;
  check(
    "Laravel<->Lark domains resolve to ONE client",
    mergeRate >= 0.9,
    `${merged}/${shared} shared domains merged (${(mergeRate * 100).toFixed(1)}%)${splitExamples.length ? `; still split e.g. ${splitExamples.join(", ")}` : ""}`
  );

  // 2. Orphaned clients — a client nothing points at is the fingerprint of
  // the same bridging bug creating duplicates instead of merging.
  const clientsWithData = new Set();
  for (const p of plans) if (p.client_id) clientsWithData.add(p.client_id);
  for (const l of lines) if (l.client_id) clientsWithData.add(l.client_id);
  for (const t of ticketRows) if (t.client_id) clientsWithData.add(t.client_id);
  // Threshold raised from 120 to 150 on 2026-08-15, deliberately and once:
  // switching client identity from the contact person to the COMPANY means
  // a company buried inside a bundle now gets its own record, and the
  // person-named record it came from can end up empty. That is the fix
  // working, not a regression — the 52 clients created on that run were
  // real companies (DBS, Indorama, M1 net, SmileInc…), each with its plan.
  // The number should FALL once split-bundled-clients.mjs runs; if it keeps
  // climbing instead, resolution has broken again.
  const orphans = clients.filter((c) => !clientsWithData.has(c.id));
  check(
    "No orphaned clients (zero plans, service_lines and tickets)",
    orphans.length <= 150,
    `${orphans.length} orphaned of ${clients.length} clients`
  );

  // 3. Duplicate websites for one domain — two rows for the same real
  // domain means the resolver failed to reuse an existing website.
  const domainToWebsites = new Map();
  for (const w of websites) {
    const d = w.domain || normalizeDomain(w.primary_url);
    if (!d) continue;
    if (!domainToWebsites.has(d)) domainToWebsites.set(d, []);
    domainToWebsites.get(d).push(w);
  }
  const dupeDomains = [...domainToWebsites.entries()].filter(([, ws]) => ws.length > 1);
  check(
    "No duplicate website rows for the same domain",
    dupeDomains.length <= 25,
    `${dupeDomains.length} domains with >1 website row${dupeDomains.length ? ` e.g. ${dupeDomains.slice(0, 3).map(([d]) => d).join(", ")}` : ""}`
  );

  // 4. plan_type text must agree with what laravel_type_id points at. The
  // whole reason the FK exists: a Laravel-side rename must not leave the
  // denormalized text saying something different from the real lookup.
  const typeById = new Map(types.map((t) => [t.id, t.title]));
  const mismatched = plans.filter(
    (p) => p.laravel_type_id != null && typeById.has(p.laravel_type_id) && p.plan_type !== typeById.get(p.laravel_type_id)
  );
  check(
    "plan_type text matches laravel_type_id's real title",
    mismatched.length === 0,
    `${mismatched.length} rows disagree with maintenance_types`
  );

  // 5. Every laravel_type_id resolves. The FK enforces this at write time,
  // so a failure here means the FK was dropped or maintenance_types was
  // emptied — worth catching explicitly rather than assuming.
  const unresolvedTypes = plans.filter((p) => p.laravel_type_id != null && !typeById.has(p.laravel_type_id));
  check(
    "Every laravel_type_id resolves to a maintenance_types row",
    unresolvedTypes.length === 0,
    `${unresolvedTypes.length} unresolved of ${plans.length} plans`
  );

  // 6. Lark contact extraction. POC info lives on parent rows only; before
  // that fix 2,144 of 2,155 Lark-linked clients had zero contacts.
  const clientsWithContacts = new Set(contacts.map((c) => c.client_id));
  const larkClients = new Set(lines.map((l) => l.client_id).filter(Boolean));
  const larkWithoutContact = [...larkClients].filter((c) => !clientsWithContacts.has(c));
  const contactRate = larkClients.size ? 1 - larkWithoutContact.length / larkClients.size : 1;
  check(
    "Lark-linked clients have contacts extracted from parent rows",
    contactRate >= 0.5,
    `${larkClients.size - larkWithoutContact.length}/${larkClients.size} have at least one contact (${(contactRate * 100).toFixed(1)}%)`
  );

  // 7. Duplicate contacts. contacts has no unique constraint to upsert
  // against, so a sync that forgets to read-before-write doubles the table
  // on its second run — happened for real on both the Laravel and Lark syncs.
  const contactKeys = new Set();
  let dupeContacts = 0;
  for (const c of contacts) {
    if (!c.email) continue;
    const key = `${c.client_id}:${c.email.toLowerCase()}`;
    if (contactKeys.has(key)) dupeContacts++;
    else contactKeys.add(key);
  }
  check("No duplicate (client_id, email) contacts", dupeContacts === 0, `${dupeContacts} duplicates`);

  // 8. Unique-key coverage — the real join keys back to each source system.
  // A null here means a row was written outside the normal sync path.
  // seed.sql contributes 1 maintenance_plan and 3 service_lines with no
  // source-system id (they're fixtures for the eval suite, not synced
  // records), so the thresholds allow for exactly those.
  const plansMissingKey = plans.filter((p) => !p.laravel_maintenance_id).length;
  const linesMissingKey = lines.filter((l) => !l.lark_record_id).length;
  check(
    "Source-system unique keys populated (seed fixtures excepted)",
    plansMissingKey <= 1 && linesMissingKey <= 3,
    `${plansMissingKey} plans without laravel_maintenance_id, ${linesMissingKey} service_lines without lark_record_id`
  );

  // 9. Client resolution rate. Rows that couldn't be attributed to any
  // client are expected in small numbers (genuinely ambiguous source data,
  // logged to the review files) but a jump means resolution broke.
  const plansUnresolved = plans.filter((p) => !p.client_id).length;
  const linesUnresolved = lines.filter((l) => !l.client_id).length;
  check(
    "Laravel/Lark rows resolve to a client",
    plansUnresolved <= 50 && linesUnresolved <= 50,
    `${plansUnresolved} maintenance_plans and ${linesUnresolved} service_lines unresolved`
  );

  // 10. Idempotency guard. Every website's stored primary_url must
  // canonicalize back to the same value Postgres generated, and a website
  // that carries a real domain must have a non-null one. A row whose
  // lookup key and stored `domain` disagree is invisible to the next sync
  // run's "does this already exist" check, so it gets created again on
  // EVERY run — which is exactly what happened when Lark's "Domain Linked"
  // held free text ("Will not renew anymore") and the key was taken from
  // the description field instead. Silent, unbounded row growth otherwise.
  const roundTripFailures = websites.filter((w) => (canonicalDomain(w.primary_url) ?? null) !== (w.domain ?? null));
  check(
    "websites.domain round-trips from primary_url (JS/SQL parity)",
    roundTripFailures.length === 0,
    `${roundTripFailures.length} rows where the sync's key and the stored domain disagree${
      roundTripFailures.length ? ` e.g. ${JSON.stringify(roundTripFailures[0].primary_url)}` : ""
    }`
  );

  // 11. A service_line's client and its website's client must agree.
  // A Lark family legitimately holds SEVERAL different domains (a domain
  // line for one, a hosting line for another — see sync-lark.mjs's "HOW A
  // LARK FAMILY MAPS TO THE BRAIN"), and the family is one company. So when
  // a family member's domain already has a website under a DIFFERENT
  // client, that is near-proof the two client rows are the same real
  // company — almost always Laravel holding a person's name ("Eileen")
  // where Lark holds the company ("Swee Heng Bakery Pte Ltd").
  //
  // 63 of these were merged on 2026-08-15 once Rupash approved doing so
  // where the evidence is conclusive (scripts/merge-duplicate-clients.mjs),
  // taking this from 203 to 99. The remainder are the pairs that script
  // deliberately holds back: components of 3+ clients where transitive
  // chaining could fuse unrelated companies, families spanning several
  // distinct company names, and org-vs-org pairs where a shared domain
  // could equally mean a vendor or parent relationship. Those need a human.
  // The threshold sits just above today's count so it catches GROWTH — a
  // rise means the sync started splitting families again, a real
  // regression, rather than pre-existing duplicates.
  const websiteById = new Map(websites.map((w) => [w.id, w]));
  const crossClient = lines.filter((l) => {
    if (!l.client_id || !l.website_id) return false;
    const w = websiteById.get(l.website_id);
    return w?.client_id && w.client_id !== l.client_id;
  });
  check(
    "service_line and its website agree on the client",
    crossClient.length <= 100,
    `${crossClient.length} service_lines whose website belongs to another client (unmerged duplicate clients, not a split family)`
  );

  // 12. Every project_type_raw must have a label. There is deliberately no
  // FK here (migration 0013: the lookup is reconstructed, not synced from
  // Laravel, so an FK would make the sync fail outright if Laravel added an
  // eighth project type). This check is what replaces the FK — a new
  // unmapped value surfaces loudly instead of silently becoming an
  // unlabelled integer in every answer the reasoner gives.
  const { data: projectTypes, error: ptError } = await supabase.from("project_types").select("id");
  if (ptError) throw new Error(`reading project_types: ${ptError.message}`);
  const knownProjectTypes = new Set((projectTypes ?? []).map((t) => t.id));
  const unmappedProjectTypes = [
    ...new Set(plans.filter((p) => p.project_type_raw != null && !knownProjectTypes.has(p.project_type_raw)).map((p) => p.project_type_raw)),
  ];
  check(
    "every project_type_raw has a label in project_types",
    unmappedProjectTypes.length === 0,
    unmappedProjectTypes.length
      ? `unmapped values: ${unmappedProjectTypes.join(", ")} — Laravel likely added a project type; add it to project_types`
      : `all values 1-${Math.max(...knownProjectTypes)} mapped`
  );

  // Same for hosting. These labels came from Rupash reading Laravel's portal
  // by hand (migration 0015) — they cannot be re-derived, so a new Laravel
  // hosting type would otherwise sit in the data as an unexplained integer
  // and the reasoner would quietly report a client's hosting as unknown.
  const { data: hostingTypes, error: htError } = await supabase.from("hosting_types").select("id");
  if (htError) throw new Error(`reading hosting_types: ${htError.message}`);
  const knownHostingTypes = new Set((hostingTypes ?? []).map((t) => t.id));
  const unmappedHostingTypes = [
    ...new Set(plans.filter((p) => p.hosting_type_raw != null && !knownHostingTypes.has(p.hosting_type_raw)).map((p) => p.hosting_type_raw)),
  ];
  check(
    "every hosting_type_raw has a label in hosting_types",
    unmappedHostingTypes.length === 0,
    unmappedHostingTypes.length
      ? `unmapped values: ${unmappedHostingTypes.join(", ")} — Laravel added a hosting type; look it up in the portal and add it to hosting_types`
      : `all ${knownHostingTypes.size} values in use are mapped`
  );

  // 13. RENEWAL HISTORY IS NEVER COLLAPSED. Rupash's concern, verbatim:
  // "maintenance portal also has old records ... this year will also have
  // same records but the status will be active .. should not merge else
  // will lose the history of how many years they are renewing with us."
  //
  // Laravel's maintenances table holds one row per contract period, so a
  // client renewing for five years has five rows. maintenance_plans is
  // upserted on laravel_maintenance_id (Laravel's own per-row key), so the
  // count here must equal the number of distinct Laravel rows exactly. Any
  // shortfall means something deduplicated history away.
  const distinctLaravelIds = new Set(plans.filter((p) => p.laravel_maintenance_id).map((p) => p.laravel_maintenance_id)).size;
  const nonLaravelPlans = plans.filter((p) => !p.laravel_maintenance_id).length;
  const history = checkHistoryPreserved({
    totalPlans: plans.length,
    distinctLaravelIds,
    nonLaravelPlans,
  });
  check("Renewal history preserved 1:1 with Laravel rows", history.ok, history.detail);

  // 14. Multi-year renewal chains still exist. A blunter companion to the
  // check above: if some future change started collapsing a client's yearly
  // rows into one "current" row, check 13 would catch the count, but this
  // states the business fact directly — plenty of clients HAVE renewed for
  // several years and that must remain visible.
  const plansByClientDomain = new Map();
  for (const p of plans) {
    if (!p.client_id) continue;
    const d = normalizeDomain(p.project_url) ?? "(no domain)";
    const key = `${p.client_id}|${d}`;
    plansByClientDomain.set(key, (plansByClientDomain.get(key) ?? 0) + 1);
  }
  const renewalChains = [...plansByClientDomain.values()].filter((n) => n > 1).length;
  check(
    "Multi-year renewal chains intact",
    renewalChains >= 500,
    `${renewalChains} client+domain combinations have more than one maintenance period on record`
  );

  // 15. LINES DELETED IN LARK ARE MARKED, NOT LEFT LOOKING LIVE. The gap that
  // none of the checks above could see, and the reason this one exists:
  // sync-lark.mjs was upsert-only, so a record deleted at source kept its
  // expiry date, status and renew_note indefinitely. On 2026-08-18 exactly
  // 1,000 such rows were sitting in service_lines — 19 consecutive runs had
  // written 6,211 lines, that day's wrote 5,211 — and all 15 checks passed.
  // Every one of them was a domain/hosting/SSL line feeding v_service_expiry,
  // which is what MIRA answers renewal questions from and what the 08:00
  // digest reads.
  //
  // THE WATERMARK IS THE MODAL synced_at, NOT THE MAX. A full sync stamps one
  // timestamp on every row it writes (thousands of them). The Lark Base
  // webhook stamps now() on exactly one row when a single record changes, so
  // the maximum is routinely a webhook touch a few hours newer than the last
  // full sync — and comparing against it would report every row in the table
  // as stale. The value held by the most rows is the last full sync, by a
  // margin of thousands to one.
  const larkLines = lines.filter((l) => l.lark_record_id);
  const syncedAtCounts = new Map();
  for (const l of larkLines) {
    if (!l.source_deleted_at && l.synced_at) {
      syncedAtCounts.set(l.synced_at, (syncedAtCounts.get(l.synced_at) ?? 0) + 1);
    }
  }
  const watermark = [...syncedAtCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  // Compared as instants, not as strings. Postgres renders timestamptz with
  // trailing fractional zeros trimmed, so the same moment can come back as
  // ".1+00:00" or ".100+00:00" depending on the value — close enough to
  // sorting correctly to pass a spot check and wrong at the boundary, which
  // is the only place this check ever looks.
  const watermarkMs = watermark ? Date.parse(watermark) : null;
  // A row is stale if the last full sync did not touch it. `synced_at` newer
  // than the watermark is a webhook touch and is fine; NULL cannot be
  // compared, so it counts as stale — a Lark-keyed row has no other way to
  // have arrived.
  const staleUnmarked = watermark
    ? larkLines.filter((l) => !l.source_deleted_at && (!l.synced_at || Date.parse(l.synced_at) < watermarkMs))
    : [];
  check(
    "Lark lines missing from the last full sync are marked deleted at source",
    staleUnmarked.length === 0,
    watermark
      ? `${staleUnmarked.length} of ${larkLines.length} Lark-keyed service_lines were not written by the last full sync (${watermark}) and carry no source_deleted_at${
          staleUnmarked.length ? ` e.g. ${staleUnmarked.slice(0, 3).map((l) => l.lark_record_id).join(", ")}` : ""
        }`
      : "no live Lark-keyed rows to establish a watermark from"
  );

  // 16. THE SAME CHECK POINTED THE OTHER WAY. A tombstone that outlives the
  // record coming back is the more dangerous direction of the two: check 15
  // fails towards reporting a renewal nobody sells, this one fails towards
  // NOT reporting one that is live and about to lapse, which is the outcome
  // the digest exists to prevent. The upsert clears source_deleted_at on
  // every record it writes, so a row that the last full sync touched and that
  // still carries a mark means that clearing has stopped working.
  const zombies = watermark
    ? larkLines.filter((l) => l.source_deleted_at && l.synced_at && Date.parse(l.synced_at) >= watermarkMs)
    : [];
  check(
    "Lark lines that came back at source have their deletion mark cleared",
    zombies.length === 0,
    `${zombies.length} service_lines were written by the last full sync but still carry source_deleted_at${
      zombies.length ? ` e.g. ${zombies.slice(0, 3).map((l) => l.lark_record_id).join(", ")}` : ""
    }`
  );

  /**
   * 18 and 19. THE SAME PAIR FOR LARAVEL CONTRACTS (0073).
   *
   * Deliberately NOT modelled on 15/16's watermark. Those infer deletion from
   * "the last full sync did not touch this row", which needs a `synced_at`
   * column that `maintenance_plans` does not have — and inventing one would put
   * a second, weaker definition of deleted beside the direct one. Laravel is
   * fetched in a single statement, so the sync compares against the real id set
   * and these checks assert the CONSEQUENCES instead: a tombstone must be
   * consistent with the row it sits on, and must be invisible to the views.
   *
   * A contract with no laravel_maintenance_id can never be deleted at source,
   * because it never came from there — the seed fixture is the case.
   */
  const allPlans = await fetchAll(supabase, "maintenance_plans", "id, laravel_maintenance_id, source_deleted_at, end_date");

  const impossible = allPlans.filter((p) => p.source_deleted_at && !p.laravel_maintenance_id);
  check(
    "no contract is marked deleted at source without a source id to have been deleted from",
    impossible.length === 0,
    `${impossible.length} maintenance_plans carry source_deleted_at with no laravel_maintenance_id${
      impossible.length ? ` e.g. ${impossible.slice(0, 3).map((p) => p.id).join(", ")}` : ""
    }`
  );

  /**
   * The one that matters, and the reason 0062's lesson is restated in 0073: the
   * COLUMN is not the fix, the read paths are. If v_maintenance_expiry ever
   * stops filtering, a deleted contract reappears as a renewal to chase and
   * every screen keeps saying maintained — silently, because the flag is still
   * set and looks like it is working.
   */
  const markedIds = new Set(allPlans.filter((p) => p.source_deleted_at).map((p) => p.id));
  let leaked = [];
  if (markedIds.size) {
    const visible = await fetchAll(supabase, "v_maintenance_expiry", "id");
    leaked = visible.filter((v) => markedIds.has(v.id));
  }
  check(
    "contracts deleted in Laravel are excluded from v_maintenance_expiry",
    leaked.length === 0,
    markedIds.size
      ? `${leaked.length} of ${markedIds.size} deleted contracts are still visible as renewals to chase`
      : "no contracts are marked deleted yet, so nothing was excluded (vacuous — see CP8)"
  );

  const failed = checks.filter((c) => !c.ok);
  return { passed: checks.length - failed.length, failed: failed.length, checks };
}

async function main() {
  const env = loadEnvLocal();
  const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
  });

  console.log("Running post-sync integrity checks...\n");
  const result = await verifySync(supabase);
  console.log(`\n${result.passed} passed, ${result.failed} failed.`);
  if (result.failed > 0) process.exit(1);
}

// Run main() only when executed directly, not when imported by a sync
// script. Compare resolved file paths rather than string-building a file://
// URL — on Windows, import.meta.url is file:///C:/... (three slashes, forward
// slashes) while process.argv[1] is C:\...\ (backslashes), so naive string
// comparison silently never matches and the script does nothing.
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((err) => {
    console.error("VERIFY FAILED:", err);
    process.exit(1);
  });
}
