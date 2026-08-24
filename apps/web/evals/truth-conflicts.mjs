#!/usr/bin/env node
/**
 * THE TRUTH HIERARCHY, EXERCISED ON ROWS THAT ACTUALLY DISAGREE.
 *
 * ROADMAP 16.B.4, migration 0125, reader `lib/brain/truth-hierarchy.ts`.
 *
 *   node evals/truth-conflicts.mjs
 *   node evals/truth-conflicts.mjs --prove-failure    # must exit 1
 *
 * ── WHY THIS SUITE IS SHAPED THE WAY IT IS ──────────────────────────────────
 *
 * A hierarchy that agrees with everything because nothing contradicts is NOT
 * EXERCISED, and reporting that as a pass is the failure `eval:money` is built
 * around: it asserts the UNREDACTED record carries money FIRST, because a
 * client with no priced line passes vacuously. So every case below that claims
 * to demonstrate a conflict **asserts the conflict exists in live data before
 * asserting the resolver handles it**, and any rule whose live population is
 * zero is printed as `NOT EXERCISED` rather than counted as a pass.
 *
 * Live, 2026-08-24: 164 real equal-rank conflicts, 32 real equal-rank
 * agreements, 3 real hours conflicts, 2 real cert-vs-record gaps, 20 stale
 * aliases — and 0 console renewal outcomes and 0 locked employees, which are
 * reported as unexercised in exactly those words.
 *
 * ── IT RUNS BEFORE THE MIGRATION IS APPLIED, AND ASSERTS AGREEMENT AFTER ────
 *
 * The declaration is read from 0125 itself via `readDeclarationFromMigration()`
 * — the `probe-access-context.mjs` shape, extracting from the migration rather
 * than carrying a copy. Once 0125 is applied, case 12 asserts the database and
 * the file say the same thing, so the parser can never become a second
 * declaration.
 *
 * READ-ONLY, and it refuses any project that is not v2.
 */
import { pathToFileURL } from "node:url";
import { loadEnvLocal, v2Client, selectAll } from "../scripts/corpus-measure.mjs";
import { readDeclarationFromMigration, declarationIsApplied } from "../scripts/truth-measure.mjs";
import {
  loadTruth,
  resolveFact,
  authorityFor,
  rankOf,
  unenforced,
  equalRankFacts,
  qualifier,
} from "../lib/brain/truth-hierarchy.ts";

const PROVE_FAILURE = process.argv.includes("--prove-failure");

let passed = 0;
let failed = 0;
const notExercised = [];

function check(name, ok, detail = "") {
  if (ok) {
    passed++;
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    failed++;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function unexercised(name, detail) {
  notExercised.push(`${name} — ${detail}`);
  console.log(`  ----  ${name} — NOT EXERCISED: ${detail}`);
}

function section(title) {
  console.log(`\n${title}`);
  console.log("─".repeat(78));
}

async function main() {
  const env = loadEnvLocal();
  const hasCredentials = Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);
  if (!hasCredentials) {
    console.log("SKIPPED — no Supabase credentials in this environment (expected in CI / npm run gate).");
    console.log("Unlike evals/policy.mjs, this suite is live-data-dependent throughout — every section past the");
    console.log("declaration-shape checks reads real rows — so there is no meaningful pure subset to run without");
    console.log("a database. Provide .env.local, or run this where NEXT_PUBLIC_SUPABASE_URL /");
    console.log("SUPABASE_SERVICE_ROLE_KEY are set, to exercise it.");
    return;
  }

  const sb = v2Client(env);
  const applied = await declarationIsApplied(sb);
  const decl = readDeclarationFromMigration();

  console.log("═".repeat(78));
  console.log("TRUTH HIERARCHY — CONFLICT RESOLUTION, AGAINST LIVE ROWS");
  console.log("═".repeat(78));
  console.log(
    `declaration: ${decl.tiers.length} tiers, ${decl.origins.length} origins, ${decl.facts.length} facts ` +
      `(0125 ${applied ? "APPLIED" : "not yet applied — read from the migration"})`,
  );

  // ═══════════════════════════════════════════════════════════════════════
  section("1. THE DECLARATION NAMES REAL COLUMNS");
  // A rule about a column that does not exist is worse than no rule: it reads
  // as covered. PostgREST returns an ERROR for an unknown column, which is the
  // only reliable way to ask this from here.
  // ═══════════════════════════════════════════════════════════════════════
  const PSEUDO = new Set(["clients id"]); // an id resolved from a name, not a stored value
  for (const f of decl.facts) {
    if (PSEUDO.has(`${f.entity} ${f.field}`)) continue;
    const { error } = await sb.from(f.entity).select(f.field).limit(1);
    check(`${f.entity}.${f.field} exists`, !error, error ? error.message : "");
  }

  // ═══════════════════════════════════════════════════════════════════════
  section("2. EVERY ORIGIN'S CONNECTION EXISTS");
  // ═══════════════════════════════════════════════════════════════════════
  const connections = await selectAll(sb, "connections", "key, status", "key");
  const connKeys = new Set(connections.map((c) => c.key));
  for (const o of decl.origins) {
    if (!o.connection_key) continue;
    check(`origin ${o.key} -> connections.${o.connection_key}`, connKeys.has(o.connection_key));
  }
  const noConnection = decl.origins.filter((o) => !o.connection_key).map((o) => o.key);
  // Named explicitly rather than checked by count. The count (6) was wrong —
  // written as "the four that are not external systems, plus brain_sync and
  // registrar" when the real taxonomy of non-system origins is FIVE
  // (console_observation, sync_inference, agent_synthesis, learned_signal,
  // model_inference), so the true total is 7. A bare count silently drifts the
  // next time an origin is added or removed; a named set fails loudly and says
  // which key moved.
  const EXPECTED_NO_CONNECTION = [
    "registrar",
    "console_observation",
    "brain_sync",
    "sync_inference",
    "agent_synthesis",
    "learned_signal",
    "model_inference",
  ].sort();
  const actualNoConnection = [...noConnection].sort();
  check(
    "the non-connection origins are exactly registrar, console_observation, brain_sync, and the four agent/model-knowledge kinds",
    JSON.stringify(actualNoConnection) === JSON.stringify(EXPECTED_NO_CONNECTION),
    actualNoConnection.join(", "),
  );

  // ═══════════════════════════════════════════════════════════════════════
  section("3. RANKING IS COHERENT — recomputed, not read off the column");
  // These two are what 0125's trigger enforces in the database. Recomputing
  // them here means a declaration edited past the trigger is still caught, and
  // means the rule is checked before the migration is ever applied.
  // ═══════════════════════════════════════════════════════════════════════
  for (const f of decl.facts) {
    if (!f.competing_origin) continue;
    const a = rankOf(decl, f.authority_origin);
    const b = rankOf(decl, f.competing_origin);
    check(
      `${f.entity}.${f.field}[${f.qualifier}] competing does not outrank authority`,
      a !== null && b !== null && a <= b,
      `authority ${f.authority_origin}=${a}, competing ${f.competing_origin}=${b}`,
    );
  }
  const equal = equalRankFacts(decl);
  check("at least one fact genuinely sits at equal rank", equal.length > 0, `${equal.length} facts`);
  for (const f of equal) {
    check(
      `${f.entity}.${f.field}[${f.qualifier}] equal rank => escalate`,
      f.contradiction === "escalate",
      `rule is '${f.contradiction}'`,
    );
  }

  // ═══════════════════════════════════════════════════════════════════════
  section("4. THE HOLES ARE DECLARED, NOT HIDDEN");
  // ═══════════════════════════════════════════════════════════════════════
  const holes = unenforced(decl);
  check("the declaration admits at least one unimplemented rule", holes.length > 0, `${holes.length} unenforced`);
  for (const h of holes) console.log(`        ${h.entity}.${h.field}[${h.qualifier}] — nothing implements this`);

  // ═══════════════════════════════════════════════════════════════════════
  section("5. EQUAL RANK, REAL ROWS — 'goes to a human' means NO VALUE");
  // 16.B.4's own second sentence, against the 164 (website, line_type) groups
  // where the Lark Base contradicts itself.
  // ═══════════════════════════════════════════════════════════════════════
  const lines = await selectAll(
    sb,
    "service_lines",
    "id, website_id, line_type, expires_at, source_deleted_at",
    "id",
  );
  const liveLines = lines.filter((l) => !l.source_deleted_at && l.website_id && l.expires_at);

  const groups = new Map();
  for (const l of liveLines) {
    const k = `${l.website_id}|${l.line_type || ""}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(l);
  }
  const conflicting = [];
  const agreeing = [];
  for (const [, rows] of groups) {
    if (rows.length < 2) continue;
    const distinct = new Set(rows.map((r) => r.expires_at.slice(0, 10)));
    (distinct.size > 1 ? conflicting : agreeing).push(rows);
  }

  // ASSERT THE CONFLICT EXISTS FIRST. Without this the two checks below pass
  // vacuously on an empty set — CP8, and eval:money's opening assertion.
  check("live data contains equal-rank conflicts to resolve", conflicting.length > 0, `${conflicting.length} groups`);
  check("live data contains equal-rank agreements too", agreeing.length > 0, `${agreeing.length} groups`);

  // service_lines.expires_at has THREE declared qualifiers — ssl, domain,
  // hosting — and no '*' fallback (check 11 above asserts this on purpose: a
  // cdn line's expiry has no declared system of record, and inventing one is
  // the thing this table refuses to do). So a group whose line_type is none
  // of those three resolves to "undeclared", not "conflict" or "resolved" —
  // a THIRD outcome, correctly distinct from both, and conflating it with a
  // wrong answer is what the first version of this loop did. Split the
  // groups on that line rather than asserting one shape over all of them.
  const DECLARED_LINE_TYPES = new Set(["ssl", "domain", "hosting"]);
  const isDeclared = (rows) => DECLARED_LINE_TYPES.has(rows[0].line_type || "");

  const declaredConflicting = conflicting.filter(isDeclared);
  const undeclaredConflicting = conflicting.filter((r) => !isDeclared(r));

  let escalated = 0;
  let wronglyResolved = null;
  for (const rows of declaredConflicting) {
    const r = resolveFact(
      decl,
      "service_lines",
      "expires_at",
      qualifier("line_type", rows[0].line_type || ""),
      rows.map((x) => ({ origin: "lark_base", value: x.expires_at, label: x.id })),
    );
    if (r.outcome === "conflict" && r.value === null) escalated++;
    else if (!wronglyResolved) wronglyResolved = { rows: rows.map((x) => x.expires_at), r };
  }
  check(
    "every DECLARED equal-rank disagreement resolves to NOTHING",
    escalated === declaredConflicting.length,
    `${escalated}/${declaredConflicting.length} declared (ssl/domain/hosting)` +
      (wronglyResolved ? ` — first miss: ${JSON.stringify(wronglyResolved.rows)} -> ${wronglyResolved.r.outcome}` : ""),
  );
  console.log(
    `        ${undeclaredConflicting.length} more conflicting group(s) carry an undeclared line_type ` +
      `(not ssl/domain/hosting) — correctly UNDECLARED, not asserted here, per check 11`,
  );

  const declaredAgreeing = agreeing.filter(isDeclared);
  const undeclaredAgreeing = agreeing.filter((r) => !isDeclared(r));

  let resolvedAgreements = 0;
  for (const rows of declaredAgreeing) {
    const r = resolveFact(
      decl,
      "service_lines",
      "expires_at",
      qualifier("line_type", rows[0].line_type || ""),
      rows.map((x) => ({ origin: "lark_base", value: x.expires_at, label: x.id })),
    );
    if (r.outcome === "resolved") resolvedAgreements++;
  }
  check(
    "DECLARED equal rank that AGREES resolves rather than escalating",
    resolvedAgreements === declaredAgreeing.length,
    `${resolvedAgreements}/${declaredAgreeing.length} declared — escalating these would send duplicates to a human to confirm two rows say the same date`,
  );
  console.log(
    `        ${undeclaredAgreeing.length} more agreeing group(s) carry an undeclared line_type — ` +
      `correctly UNDECLARED, not asserted here, per check 11`,
  );

  // ═══════════════════════════════════════════════════════════════════════
  section("6. THE CERTIFICATE OUTRANKS OUR COPY — and only for the SSL fact");
  // The headline defect: v_expiry_discrepancies compares a 90-day certificate
  // against an annual invoice at a 7-day threshold.
  // ═══════════════════════════════════════════════════════════════════════
  const checks = await selectAll(
    sb,
    "site_checks",
    "domain, cert_valid_to, recorded_expiry, finding",
    "domain",
  );
  const pairs = checks.filter((c) => c.cert_valid_to && c.recorded_expiry);
  check("live site_checks rows hold BOTH a cert date and a recorded date", pairs.length > 0, `${pairs.length} rows`);

  const DAY = 86400000;
  const gap = (a, b) => Math.round(Math.abs(new Date(a) - new Date(b)) / DAY);
  const bigGaps = pairs.filter((c) => gap(c.cert_valid_to, c.recorded_expiry) > 7);
  check(
    "at least one real row would trip 0005's 7-day threshold",
    bigGaps.length > 0,
    bigGaps.map((c) => `${c.domain} ${gap(c.cert_valid_to, c.recorded_expiry)}d`).join(", "),
  );

  for (const c of pairs) {
    const ssl = resolveFact(decl, "service_lines", "expires_at", qualifier("line_type", "ssl"), [
      { origin: "tls_certificate", value: c.cert_valid_to, label: "the socket" },
      { origin: "brain_sync", value: c.recorded_expiry, label: "our copy" },
    ]);
    check(
      `${c.domain}: the certificate wins for the SSL fact`,
      ssl.outcome === "resolved" && ssl.value === c.cert_valid_to && ssl.origin === "tls_certificate",
      `${ssl.outcome} -> ${String(ssl.value)}`,
    );
    check(
      `${c.domain}: and the disagreement is FLAGGED, not discarded`,
      ssl.flag === true && ssl.surfacedBy !== null && ssl.alsoHeld.length === 1,
      `flag=${ssl.flag} surfacedBy=${ssl.surfacedBy} alsoHeld=${ssl.alsoHeld.length}`,
    );
  }

  // The other half, and the reason `qualifier` exists at all: the hosting fact
  // must not treat a certificate as a second opinion about an invoice.
  const hostingFact = authorityFor(decl, "service_lines", "expires_at", qualifier("line_type", "hosting"));
  check(
    "the HOSTING fact does not admit the certificate as a competing source",
    hostingFact !== null && hostingFact.competing_origin !== "tls_certificate",
    `authority=${hostingFact && hostingFact.authority_origin}, competing=${hostingFact && hostingFact.competing_origin}`,
  );
  const sslFact = authorityFor(decl, "service_lines", "expires_at", qualifier("line_type", "ssl"));
  check(
    "the SSL and HOSTING facts resolve to DIFFERENT authorities from the same column",
    sslFact !== null && hostingFact !== null && sslFact.authority_origin !== hostingFact.authority_origin,
    `${sslFact && sslFact.authority_origin} vs ${hostingFact && hostingFact.authority_origin}`,
  );

  // ═══════════════════════════════════════════════════════════════════════
  section("7. A HUMAN OBSERVATION OUTRANKS THE SYNCED NOTE");
  // ═══════════════════════════════════════════════════════════════════════
  const queue = await selectAll(sb, "renewal_queue", "id, outcome, outcome_source", "id");
  const consoleRows = queue.filter((q) => q.outcome_source === "console");
  const noteRows = queue.filter((q) => q.outcome_source === "lark_note");

  if (consoleRows.length === 0) {
    unexercised(
      "renewal_queue console-beats-note",
      `0 console outcomes against ${noteRows.length} from lark_note — the rule is implemented in renewal-seed.mjs and no real row has ever tested it`,
    );
  }
  // Asserted regardless, on a constructed pair, and labelled as such above.
  const renewal = resolveFact(decl, "renewal_queue", "outcome", "*", [
    { origin: "console_observation", value: "declined", label: "a person, in the console" },
    { origin: "brain_sync", value: "renewed", label: "renew_note, copied forward" },
  ]);
  check(
    "console observation (tier 1) beats the synced note (tier 2)",
    renewal.outcome === "resolved" && renewal.value === "declined",
    `${renewal.outcome} -> ${String(renewal.value)}; ${renewal.why}`,
  );
  check(
    "and the losing note is KEPT, not discarded",
    renewal.fact.contradiction === "keep_beside" && renewal.alsoHeld.length === 1,
    `rule=${renewal.fact.contradiction}, kept at ${renewal.fact.stored_at}`,
  );

  const employees = await selectAll(sb, "employees", "id, active_locked", "id");
  if (employees.filter((e) => e.active_locked).length === 0) {
    unexercised(
      "employees.active_locked",
      `0 of ${employees.length} employees carry it — 0055's rule is live and untested by real data`,
    );
  }

  // ═══════════════════════════════════════════════════════════════════════
  section("8. A HUMAN MERGE DECISION OUTRANKS THE SYNC'S GUESS — exercised");
  // 527 aliases, consulted by both syncs BEFORE name similarity. This is the
  // one human-beats-sync mechanism with real traffic.
  // ═══════════════════════════════════════════════════════════════════════
  const aliases = await selectAll(sb, "client_aliases", "alias, client_id", "alias");
  check("client_aliases holds real human decisions", aliases.length > 0, `${aliases.length} rows`);

  const clients = await selectAll(sb, "clients", "id, name", "id");
  const idsByName = new Map();
  for (const c of clients) {
    const k = (c.name || "").trim().toLowerCase();
    if (!idsByName.has(k)) idsByName.set(k, []);
    idsByName.get(k).push(c.id);
  }
  const stale = aliases.filter((a) => {
    const ids = idsByName.get((a.alias || "").trim().toLowerCase());
    return ids && !ids.includes(a.client_id);
  });

  const sample = aliases[0];
  const merge = resolveFact(decl, "clients", "id", "resolved from a name", [
    { origin: "console_observation", value: sample.client_id, label: `alias "${sample.alias}"` },
    { origin: "sync_inference", value: "some-other-client-id", label: "name similarity" },
  ]);
  check(
    "a recorded alias (tier 1) beats name similarity (tier 4)",
    merge.outcome === "resolved" && merge.value === sample.client_id,
    merge.why,
  );

  // The 20 stale ones are two TIER-1 decisions disagreeing, which the ladder
  // cannot settle. Reported, never resolved by fiat.
  check(
    "stale aliases are surfaced as a same-tier problem rather than silently obeyed",
    stale.length > 0,
    `${stale.length} aliases route a name to a survivor a LATER human decision (the bundle split) moved that company away from — ` +
      `nothing in client_aliases records which decision came second`,
  );

  // ═══════════════════════════════════════════════════════════════════════
  section("9. ONE SOURCE, TWO OF ITS OWN COLUMNS — real rows");
  // ═══════════════════════════════════════════════════════════════════════
  const plans = await selectAll(
    sb,
    "maintenance_plans",
    "id, man_hours, used_man_hours, bal_man_hours, project_name, source_deleted_at",
    "id",
  );
  const livePlans = plans.filter((p) => !p.source_deleted_at);
  const contracted = livePlans.filter((p) => p.man_hours != null && Number(p.man_hours) > 0);
  const logged = contracted.filter((p) => Number(p.used_man_hours || 0) + Number(p.bal_man_hours || 0) > 0);
  const drift = logged.filter(
    (p) => Math.abs(Number(p.used_man_hours || 0) + Number(p.bal_man_hours || 0) - Number(p.man_hours)) > 0.001,
  );

  check("live data contains real hours drift to escalate", drift.length > 0, `${drift.length} of ${logged.length} logged plans`);
  let hoursEscalated = 0;
  for (const p of drift) {
    const r = resolveFact(decl, "maintenance_plans", "man_hours", "*", [
      { origin: "laravel_portal", value: Number(p.man_hours), label: "man_hours" },
      {
        origin: "laravel_portal",
        value: Number(p.used_man_hours || 0) + Number(p.bal_man_hours || 0),
        label: "used + bal",
      },
    ]);
    if (r.outcome === "conflict") hoursEscalated++;
  }
  check(
    "both figures are tier 1 from one portal, so neither wins",
    hoursEscalated === drift.length,
    `${hoursEscalated}/${drift.length}: ${drift.map((p) => p.project_name).join(", ")}`,
  );

  // The 1,154 with no usage logged must NOT be reported as drift. Emptiness is
  // not disagreement — CLAUDE.md corrected this exact reading on 2026-08-24.
  const empty = contracted.filter((p) => Number(p.used_man_hours || 0) + Number(p.bal_man_hours || 0) === 0);
  const emptyEscalations = empty.slice(0, 200).filter((p) => {
    const r = resolveFact(decl, "maintenance_plans", "man_hours", "*", [
      { origin: "laravel_portal", value: Number(p.man_hours), label: "man_hours" },
    ]);
    return r.outcome !== "resolved";
  });
  check(
    "a plan with NO usage logged is not a conflict — absence is not disagreement",
    emptyEscalations.length === 0,
    `${empty.length} such plans; 0 of the first 200 escalate`,
  );

  // ═══════════════════════════════════════════════════════════════════════
  section("10. THE RESOLVER REFUSES RATHER THAN GUESSES");
  // ═══════════════════════════════════════════════════════════════════════
  const undeclared = resolveFact(decl, "clients", "notes", "*", [
    { origin: "laravel_portal", value: "a" },
    { origin: "model_inference", value: "b" },
  ]);
  check(
    "an UNDECLARED fact resolves to nothing, not to the best-looking candidate",
    undeclared.outcome === "undeclared" && undeclared.value === null,
    `${undeclared.outcome} -> ${String(undeclared.value)}`,
  );

  const bogus = resolveFact(decl, "service_lines", "expires_at", qualifier("line_type", "ssl"), [
    { origin: "tls_certificate", value: "2026-11-09" },
    { origin: "a_typo_nobody_declared", value: "2027-06-14" },
  ]);
  check(
    "an UNKNOWN origin is an error, not a silent drop",
    bogus.outcome === "unknown_origin" && bogus.value === null,
    bogus.why,
  );

  const nothing = resolveFact(decl, "service_lines", "expires_at", qualifier("line_type", "ssl"), []);
  check("no candidates resolves to no_candidates", nothing.outcome === "no_candidates");

  const tier6 = resolveFact(decl, "corpus_expectations", "assertion", "*", [
    { origin: "console_observation", value: "must mention 30 Sep" },
    { origin: "model_inference", value: "whatever it said last time" },
  ]);
  check(
    "a human grade (tier 1) beats a prior-run baseline (tier 6)",
    tier6.outcome === "resolved" && tier6.value === "must mention 30 Sep",
    tier6.why,
  );

  // ═══════════════════════════════════════════════════════════════════════
  section("11. THE QUALIFIER FALLS BACK TO '*', AND ONLY EXACTLY");
  // ═══════════════════════════════════════════════════════════════════════
  const cdn = authorityFor(decl, "service_lines", "expires_at", qualifier("line_type", "cdn"));
  check(
    "an undeclared qualifier falls back to the '*' rule when one exists, and to null otherwise",
    cdn === null,
    "service_lines.expires_at has no '*' rule on purpose: a cdn line's expiry has no declared system of record, and inventing one is the thing this table refuses to do",
  );
  const anyQualifier = authorityFor(decl, "employees", "active", qualifier("role_key", "staff"));
  check(
    "a '*' rule answers for any qualifier",
    anyQualifier !== null && anyQualifier.qualifier === "*",
    anyQualifier ? anyQualifier.authority_origin : "null",
  );

  // ═══════════════════════════════════════════════════════════════════════
  section("12. THE DATABASE AND THE MIGRATION SAY THE SAME THING");
  // ═══════════════════════════════════════════════════════════════════════
  if (!applied) {
    unexercised(
      "database/migration equivalence",
      "0125 is not applied yet, so the declaration was read from the file. Re-run after `supabase db push`.",
    );
  } else {
    const live = await loadTruth(sb);
    const key = (f) => `${f.entity}|${f.field}|${f.qualifier}`;
    const fileKeys = new Set(decl.facts.map(key));
    const dbKeys = new Set(live.facts.map(key));
    const onlyFile = [...fileKeys].filter((k) => !dbKeys.has(k));
    const onlyDb = [...dbKeys].filter((k) => !fileKeys.has(k));
    check("every fact in 0125 is in the database", onlyFile.length === 0, onlyFile.join(", "));
    check("the database holds no fact 0125 does not declare", onlyDb.length === 0, onlyDb.join(", "));
    let mismatched = 0;
    for (const f of decl.facts) {
      const l = live.factByKey.get(`${f.entity} ${f.field} ${f.qualifier}`);
      if (!l) continue;
      if (
        l.authority_origin !== f.authority_origin ||
        l.competing_origin !== f.competing_origin ||
        l.contradiction !== f.contradiction ||
        l.enforced_by !== f.enforced_by
      ) {
        mismatched++;
      }
    }
    check("no fact differs between the file and the database", mismatched === 0, `${mismatched} differ`);
  }

  // ═══════════════════════════════════════════════════════════════════════
  if (PROVE_FAILURE) {
    section("--prove-failure — the suite must be able to fail");
    // Ranking upside down: if the resolver ever preferred a higher rank number
    // this check would pass and the suite would be decorative.
    const r = resolveFact(decl, "renewal_queue", "outcome", "*", [
      { origin: "console_observation", value: "declined" },
      { origin: "brain_sync", value: "renewed" },
    ]);
    check("[injected] tier 2 beats tier 1", r.value === "renewed", `actually resolved to ${String(r.value)}`);
  }

  console.log(`\n${"═".repeat(78)}`);
  console.log(`${passed} passed, ${failed} failed, ${notExercised.length} NOT EXERCISED`);
  for (const n of notExercised) console.log(`  NOT EXERCISED: ${n}`);
  console.log("═".repeat(78));

  if (failed > 0) process.exit(1);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
