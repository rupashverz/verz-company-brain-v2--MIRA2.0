#!/usr/bin/env node
/**
 * MEASURE THE DE FACTO TRUTH HIERARCHY BEFORE DECLARING ONE.
 *
 * ROADMAP 16.B.4 asks for a hierarchy "declared once". The trap in an item
 * worded that way is to write a clean six-level ladder from first principles
 * and discover afterwards that the syncs implement something else — at which
 * point the declaration is a fourth prose home for the rules rather than the
 * single one. So this script counts what the code ALREADY does, on live rows,
 * and 0125 was written from its output.
 *
 * READ-ONLY. It writes nothing, and it refuses any project that is not v2.
 *
 *   node scripts/truth-measure.mjs           # human-readable
 *   node scripts/truth-measure.mjs --json    # machine-readable
 *
 * ── IT ALSO CARRIES THE MIGRATION PARSER, AND THAT IS DELIBERATE ────────────
 *
 * `evals/truth-conflicts.mjs` imports `readDeclarationFromMigration()` from
 * here. The declaration therefore has ONE reader before it is applied and ONE
 * after, and the eval can run against the migration verbatim — the shape
 * `probe-access-context.mjs` uses ("EXTRACTS the SQL from the migration rather
 * than carrying a copy"), chosen because `eval:mention-gate` hardcoding an
 * open_id is what happens otherwise. When the tables ARE applied the eval
 * asserts the two agree, so the parser cannot drift into being a second
 * declaration.
 *
 * ── THE TWO TRAPS EVERY SCRIPT HERE INHERITS ────────────────────────────────
 *
 * `.select()` stops at 1000 rows with no warning, and PostgREST returns an
 * ERROR — not a partial result — for a column that does not exist, which reads
 * exactly like an empty table. `selectAll()` from corpus-measure.mjs paginates
 * and throws on error; every count below goes through it.
 */
import { readFileSync } from "node:fs";
import { factKey } from "../lib/brain/truth-hierarchy.ts";
import { pathToFileURL } from "node:url";
import { loadEnvLocal, v2Client, selectAll } from "./corpus-measure.mjs";

const MIGRATION = new URL("../../../supabase/migrations/0125_truth_hierarchy.sql", import.meta.url);

// ---------------------------------------------------------------------------
// PARSING THE DECLARATION OUT OF THE MIGRATION
// ---------------------------------------------------------------------------

/**
 * Strip SQL comments and split a `values (...), (...)` block into tuples of
 * JS values. Small, and deliberately not a general SQL parser: it handles the
 * exact shapes 0125 uses — quoted strings with `''` escapes, bare `null`, and
 * bare integers — and throws on anything else rather than guessing.
 *
 * Guessing is the failure worth avoiding here. A parser that silently returned
 * `null` for a token it did not understand would drop a tier or an origin, and
 * a declaration missing a row answers "undeclared" for the fact it covers —
 * a hole that reads like an honest gap.
 */
function parseTuples(sql) {
  const tuples = [];
  let i = 0;
  let depth = 0;
  let current = null;
  let token = "";

  const flushToken = () => {
    const raw = token.trim();
    token = "";
    if (raw === "") return;
    if (/^null$/i.test(raw)) return current.push(null);
    if (/^-?\d+$/.test(raw)) return current.push(Number(raw));
    throw new Error(`truth-measure: unparsed SQL token ${JSON.stringify(raw)}`);
  };

  while (i < sql.length) {
    const c = sql[i];
    const c2 = sql.slice(i, i + 2);

    if (c2 === "--") {
      while (i < sql.length && sql[i] !== "\n") i++;
      continue;
    }
    if (c2 === "/*") {
      i += 2;
      while (i < sql.length && sql.slice(i, i + 2) !== "*/") i++;
      i += 2;
      continue;
    }
    if (c === "'") {
      // A string literal, `''` being an escaped quote.
      i++;
      let s = "";
      while (i < sql.length) {
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            s += "'";
            i += 2;
            continue;
          }
          i++;
          break;
        }
        s += sql[i++];
      }
      if (depth === 0) throw new Error("truth-measure: string literal outside a tuple");
      current.push(s);
      token = "";
      continue;
    }
    if (c === "(") {
      depth++;
      if (depth === 1) current = [];
      i++;
      continue;
    }
    if (c === ")") {
      if (depth === 1) {
        flushToken();
        tuples.push(current);
        current = null;
      }
      depth--;
      i++;
      continue;
    }
    if (c === "," && depth === 1) {
      flushToken();
      i++;
      continue;
    }
    if (depth === 1) token += c;
    i++;
  }
  return tuples;
}

/** The `insert into <table> (cols) values ... ;` block for one table. */
function extractInsert(sqlText, table) {
  const re = new RegExp(`insert\\s+into\\s+${table}\\s*\\(([^)]*)\\)\\s*values`, "i");
  const m = re.exec(sqlText);
  if (!m) throw new Error(`truth-measure: no 'insert into ${table}' found in 0125`);
  const columns = m[1]
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  // The values run to `on conflict`, which every insert in 0125 has.
  const rest = sqlText.slice(m.index + m[0].length);
  const end = rest.search(/\bon\s+conflict\b/i);
  if (end < 0) throw new Error(`truth-measure: 'insert into ${table}' has no 'on conflict' terminator`);

  const tuples = parseTuples(rest.slice(0, end));
  return tuples.map((t) => {
    if (t.length !== columns.length) {
      throw new Error(
        `truth-measure: ${table} tuple has ${t.length} values for ${columns.length} columns: ${JSON.stringify(t)}`,
      );
    }
    const row = {};
    columns.forEach((c, idx) => {
      row[c] = t[idx];
    });
    return row;
  });
}

/**
 * The declaration, read straight out of 0125, in the same shape `loadTruth()`
 * returns from the database. Lets the eval run before the migration is applied
 * — and, once it is, lets the eval assert the two agree.
 */
export function readDeclarationFromMigration(path = MIGRATION) {
  const sql = readFileSync(path, "utf8");
  const tiers = extractInsert(sql, "truth_tiers");
  const origins = extractInsert(sql, "truth_origins");
  const facts = extractInsert(sql, "truth_facts");
  // `created_at` has a default and is not in the insert; fill it so the shape
  // matches what PostgREST returns.
  for (const f of facts) if (!("enforced_by" in f)) f.enforced_by = null;
  tiers.sort((a, b) => a.rank - b.rank);
  return {
    tiers,
    origins,
    facts,
    tierByKey: new Map(tiers.map((t) => [t.key, t])),
    originByKey: new Map(origins.map((o) => [o.key, o])),
    // Was a second copy of this join, `${f.entity} ${f.field} ${f.qualifier}`
    // — the exact duplication truth-hierarchy.ts's own header warns against,
    // and the reason resolveFact() returned null for a fact this file parses
    // correctly: two joins that happened to agree until KEY_SEP corrupted one
    // of them. One function now, called from both sides.
    factByKey: new Map(facts.map((f) => [factKey(f.entity, f.field, f.qualifier), f])),
  };
}

/** True when 0125 has been applied to the target project. */
export async function declarationIsApplied(sb) {
  const { error } = await sb.from("truth_facts").select("entity").limit(1);
  return !error;
}

// ---------------------------------------------------------------------------
// THE MEASUREMENT
// ---------------------------------------------------------------------------

const DAY = 86400000;
const days = (a, b) => Math.round(Math.abs(new Date(a) - new Date(b)) / DAY);

export async function measureTruth(sb) {
  const out = {};

  // ── The five human-beats-sync mechanisms ────────────────────────────────
  const aliases = await selectAll(sb, "client_aliases", "alias, client_id", "alias");
  const clients = await selectAll(sb, "clients", "id, name", "id");
  const norm = (s) => (s || "").trim().toLowerCase();
  const idsByName = new Map();
  for (const c of clients) {
    const k = norm(c.name);
    if (!idsByName.has(k)) idsByName.set(k, []);
    idsByName.get(k).push(c.id);
  }
  let aliasStale = 0;
  const staleExamples = [];
  const byId = new Map(clients.map((c) => [c.id, c.name]));
  for (const a of aliases) {
    const ids = idsByName.get(norm(a.alias));
    if (ids && !ids.includes(a.client_id)) {
      aliasStale++;
      if (staleExamples.length < 5) staleExamples.push({ alias: a.alias, routed_to: byId.get(a.client_id) });
    }
  }

  const employees = await selectAll(sb, "employees", "id, active, active_locked", "id");
  const queue = await selectAll(sb, "renewal_queue", "id, outcome, outcome_source, status", "id");
  const knowledge = await selectAll(sb, "knowledge_documents", "id, source, shared_at", "id");

  out.humanBeatsSync = {
    client_aliases: aliases.length,
    client_aliases_stale: aliasStale,
    client_aliases_stale_examples: staleExamples,
    employees_active_locked: employees.filter((e) => e.active_locked).length,
    employees_total: employees.length,
    renewal_outcomes_console: queue.filter((q) => q.outcome_source === "console").length,
    renewal_outcomes_lark_note: queue.filter((q) => q.outcome_source === "lark_note").length,
    knowledge_published: knowledge.filter((k) => k.shared_at).length,
    knowledge_total: knowledge.length,
  };

  // ── The verification layer that has never held a value ──────────────────
  const lines = await selectAll(
    sb,
    "service_lines",
    "id, website_id, line_type, expires_at, status, renew_note, registrar_expires_at, tls_expires_at, verified_at, source_deleted_at",
    "id",
  );
  const live = lines.filter((l) => !l.source_deleted_at);
  out.verificationLayer = {
    service_lines_total: lines.length,
    live: live.length,
    verified_at_populated: lines.filter((l) => l.verified_at).length,
    tls_expires_at_populated: lines.filter((l) => l.tls_expires_at).length,
    registrar_expires_at_populated: lines.filter((l) => l.registrar_expires_at).length,
    by_line_type: live.reduce((acc, l) => {
      acc[l.line_type || "(null)"] = (acc[l.line_type || "(null)"] || 0) + 1;
      return acc;
    }, {}),
  };

  // ── Equal rank: one source contradicting itself ─────────────────────────
  const groups = new Map();
  for (const l of live) {
    if (!l.website_id || !l.expires_at) continue;
    const k = `${l.website_id}|${l.line_type || ""}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(l);
  }
  let multi = 0;
  let disagree = 0;
  let agree = 0;
  const conflictSample = [];
  for (const [k, rows] of groups) {
    if (rows.length < 2) continue;
    multi++;
    const distinct = [...new Set(rows.map((r) => r.expires_at.slice(0, 10)))];
    if (distinct.length > 1) {
      disagree++;
      if (conflictSample.length < 5) {
        conflictSample.push({ group: k, line_type: rows[0].line_type, dates: distinct });
      }
    } else {
      agree++;
    }
  }
  out.equalRank = {
    groups_with_more_than_one_dated_line: multi,
    disagree,
    agree,
    sample: conflictSample,
  };

  // ── The 217-day false alarm, from real rows ─────────────────────────────
  const checks = await selectAll(sb, "site_checks", "domain, cert_valid_to, recorded_expiry, finding, cert_issuer", "domain");
  out.certVsRecord = checks
    .filter((c) => c.cert_valid_to && c.recorded_expiry)
    .map((c) => ({
      domain: c.domain,
      cert_valid_to: c.cert_valid_to,
      recorded_expiry: c.recorded_expiry,
      gap_days: days(c.cert_valid_to, c.recorded_expiry),
      // 0005's v_expiry_discrepancies threshold, applied to the pair
      // site_checks actually stores.
      would_v_expiry_discrepancies_flag: days(c.cert_valid_to, c.recorded_expiry) > 7,
      finding: c.finding,
      issuer: c.cert_issuer,
    }));

  // ── Cross-source overlap: how much of the book two systems both describe ─
  const plans = await selectAll(sb, "maintenance_plans", "id, website_id, man_hours, used_man_hours, bal_man_hours, source_deleted_at", "id");
  const livePlans = plans.filter((p) => !p.source_deleted_at);
  const larkSites = new Set(live.map((l) => l.website_id).filter(Boolean));
  const laravelSites = new Set(livePlans.map((p) => p.website_id).filter(Boolean));
  let bothSystems = 0;
  for (const s of larkSites) if (laravelSites.has(s)) bothSystems++;

  const contracted = livePlans.filter((p) => p.man_hours != null && Number(p.man_hours) > 0);
  const logged = contracted.filter((p) => Number(p.used_man_hours || 0) + Number(p.bal_man_hours || 0) > 0);
  const hoursDrift = logged.filter(
    (p) => Math.abs(Number(p.used_man_hours || 0) + Number(p.bal_man_hours || 0) - Number(p.man_hours)) > 0.001,
  );
  out.crossSource = {
    websites_with_a_live_lark_line: larkSites.size,
    websites_with_a_live_laravel_plan: laravelSites.size,
    websites_known_to_both: bothSystems,
    plans_with_contracted_hours: contracted.length,
    plans_with_any_usage_logged: logged.length,
    plans_where_used_plus_bal_disagrees: hoursDrift.length,
    hours_drift_ids: hoursDrift.map((p) => p.id),
  };

  // ── Grading: tier 1 against tier 6 in one table ─────────────────────────
  const exp = await selectAll(sb, "corpus_expectations", "id, grade_source", "id");
  out.grading = exp.reduce((acc, e) => {
    acc[e.grade_source] = (acc[e.grade_source] || 0) + 1;
    return acc;
  }, {});

  // ── Contacts: two syncs, two identity keys ──────────────────────────────
  const contacts = await selectAll(sb, "contacts", "id, client_id, email, full_name", "id");
  const withEmail = contacts.filter((c) => c.email);
  const byClientEmail = new Set(withEmail.map((c) => `${c.client_id}|${(c.email || "").toLowerCase()}`));
  out.contacts = {
    total: contacts.length,
    with_email: withEmail.length,
    without_email: contacts.length - withEmail.length,
    distinct_client_email_pairs: byClientEmail.size,
    duplicate_client_email_pairs: withEmail.length - byClientEmail.size,
  };

  return out;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function report(decl, m, applied) {
  const line = (s = "") => console.log(s);

  line("═".repeat(78));
  line("TRUTH HIERARCHY — 16.B.4");
  line("═".repeat(78));
  line();
  line(`declaration read from: ${applied ? "the DATABASE (0125 applied)" : "0125 (NOT YET APPLIED)"}`);
  line(`  ${decl.tiers.length} tiers · ${decl.origins.length} origins · ${decl.facts.length} facts`);
  line();

  // The holes go first. A declaration that hides its unimplemented rules reads
  // as complete, which is the defect this whole item is about.
  const holes = decl.facts.filter((f) => !f.enforced_by);
  line("── UNENFORCED — declared, and nothing implements it ".padEnd(78, "─"));
  if (holes.length === 0) line("  (none)");
  for (const f of holes) {
    line(`  ${f.entity}.${f.field}[${f.qualifier}]  authority=${f.authority_origin}  rule=${f.contradiction}`);
  }
  line();

  line("── THE LADDER ".padEnd(78, "─"));
  for (const t of decl.tiers) line(`  ${t.rank}. ${t.key.padEnd(20)} ${t.name}`);
  line();

  line("── HUMAN BEATS SYNC — five mechanisms, one rule ".padEnd(78, "─"));
  const h = m.humanBeatsSync;
  line(`  client_aliases                    ${h.client_aliases} rows   EXERCISED`);
  line(`    of which STALE (a later human decision moved the company away): ${h.client_aliases_stale}`);
  for (const e of h.client_aliases_stale_examples) {
    line(`      "${e.alias}" still routes to "${e.routed_to}"`);
  }
  line(`  employees.active_locked           ${h.employees_active_locked} of ${h.employees_total}   NOT EXERCISED`);
  line(`  renewal_queue outcome_source      console=${h.renewal_outcomes_console} lark_note=${h.renewal_outcomes_lark_note}   NOT EXERCISED`);
  line(`  knowledge_documents.shared_at     ${h.knowledge_published} of ${h.knowledge_total} published (protected by OMISSION from the sync payload)`);
  line();

  line("── THE VERIFICATION LAYER 0005 DECLARED AND NOBODY FILLED ".padEnd(78, "─"));
  const v = m.verificationLayer;
  line(`  service_lines                     ${v.service_lines_total} rows (${v.live} live)`);
  line(`  verified_at populated             ${v.verified_at_populated}`);
  line(`  tls_expires_at populated          ${v.tls_expires_at_populated}`);
  line(`  registrar_expires_at populated    ${v.registrar_expires_at_populated}`);
  line(`  live lines by type                ${JSON.stringify(v.by_line_type)}`);
  line();

  line("── expires_at IS NOT ONE FACT — the 7-day threshold against a 90-day cert ".padEnd(78, "─"));
  if (m.certVsRecord.length === 0) line("  (no site_checks row holds both a cert date and a recorded date)");
  for (const c of m.certVsRecord) {
    line(
      `  ${c.domain.padEnd(30)} cert ${c.cert_valid_to} vs record ${c.recorded_expiry} = ${String(c.gap_days).padStart(4)}d` +
        `  ${c.would_v_expiry_discrepancies_flag ? "WOULD BE FLAGGED" : "ok"}   (finding: ${c.finding}, ${c.issuer})`,
    );
  }
  line();

  line("── EQUAL RANK — one source contradicting itself ".padEnd(78, "─"));
  const e = m.equalRank;
  line(`  (website, line_type) groups with >1 dated live line   ${e.groups_with_more_than_one_dated_line}`);
  line(`    dates DISAGREE -> escalate                          ${e.disagree}`);
  line(`    dates agree    -> resolve                           ${e.agree}`);
  for (const s of e.sample) line(`      ${s.line_type}: ${s.dates.join(" vs ")}`);
  line();

  line("── CROSS-SOURCE ".padEnd(78, "─"));
  const x = m.crossSource;
  line(`  websites with a live Lark line                        ${x.websites_with_a_live_lark_line}`);
  line(`  websites with a live Laravel plan                     ${x.websites_with_a_live_laravel_plan}`);
  line(`  websites BOTH systems describe                        ${x.websites_known_to_both}`);
  line(`  plans with contracted hours                           ${x.plans_with_contracted_hours}`);
  line(`    with any usage logged at all                        ${x.plans_with_any_usage_logged}`);
  line(`    where used+bal genuinely disagrees (equal rank)      ${x.plans_where_used_plus_bal_disagrees}`);
  line();

  line("── GRADING — tier 1 against tier 6 in one table ".padEnd(78, "─"));
  line(`  ${JSON.stringify(m.grading)}`);
  line();

  line("── CONTACTS — two syncs, two identity keys ".padEnd(78, "─"));
  line(`  ${JSON.stringify(m.contacts)}`);
  line();
}

async function main() {
  const json = process.argv.includes("--json");
  const env = loadEnvLocal();
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    console.error(
      "truth-measure: no Supabase credentials in this environment " +
        "(NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set). " +
        "This script has no offline mode — every section reads live rows — so add .env.local and re-run.",
    );
    process.exitCode = 1;
    return;
  }
  const sb = v2Client(env);

  const applied = await declarationIsApplied(sb);
  const decl = applied
    ? await (await import("../lib/brain/truth-hierarchy.ts")).loadTruth(sb)
    : readDeclarationFromMigration();

  const m = await measureTruth(sb);

  if (json) {
    console.log(
      JSON.stringify(
        { applied, tiers: decl.tiers, origins: decl.origins, facts: decl.facts, measured: m },
        null,
        2,
      ),
    );
    return;
  }
  report(decl, m, applied);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
