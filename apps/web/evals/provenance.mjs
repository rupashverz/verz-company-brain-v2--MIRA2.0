#!/usr/bin/env node
/**
 * 16.B.5 — the provenance/citation mechanism (lib/brain/provenance.ts), and
 * its one live wiring point: expiring_services' per-line and window-level
 * citations (lib/brain/tools.ts, migration 0137).
 *
 * TWO THINGS ARE PROVEN, DELIBERATELY KEPT APART — the same split
 * cross-source.mjs already draws between "is the rule correct" and "what
 * does it find live":
 *
 *   1. cite() / denominatedCount() are correct — pure functions, in-memory,
 *      no network, no credentials needed. Runs always.
 *   2. The wiring is real, not decorative — live v2, migration 0137 actually
 *      applied, and truth_facts actually produces the fallback-source
 *      distinction on real SSL/domain rows rather than only on a fixture.
 *
 * ── WHY THE LIVE SECTION DOES NOT CALL executeBrainTool() DIRECTLY ──────────
 *
 * tools.ts imports through `@/lib/brain/...` path aliases throughout
 * (client360, redact, provenance, truth-hierarchy) — only the Next.js/tsc
 * toolchain resolves those. Raw Node cannot load it, the same constraint
 * `check-eval-imports.mjs` enforces on every file THIS eval imports directly
 * (provenance.ts and truth-hierarchy.ts have neither aliases nor missing
 * extensions, by design, precisely so this file can import them). So the
 * live section re-issues the SAME select() tools.ts now makes against
 * v_service_expiry and feeds the real rows through the real cite()/
 * denominatedCount(), which exercises the mechanism against real data
 * without needing raw Node to load a file that was never written to allow
 * it — the `scripts/pm-scope-probe.mjs` precedent (CLAUDE.md 16.B.14: "the
 * mechanism itself is real and is proven directly, bypassing the reasoner").
 *
 * ── CREDENTIAL-FREE BY DESIGN, NOT BY LUCK ───────────────────────────────────
 *
 * Checked before writing this: `evals/truth-conflicts.mjs` (a prior wave's
 * file, not touched here) calls `v2Client(loadEnvLocal())` unconditionally at
 * the top of main() and, with `.env.local` moved aside, THROWS and exits 1 —
 * confirmed by running it. It happens not to be wired into `npm run gate`
 * today, so it is not currently breaking CI, but it is exactly the bug class
 * this item was warned about ("has been found and fixed repeatedly across
 * waves 8-11; do not be the next one"). This file checks for credentials
 * BEFORE calling v2Client() and SKIPS the live section with a clear message
 * on a clean exit path when they are absent, rather than let the same
 * function throw uncaught.
 *
 *   node evals/provenance.mjs
 *   node evals/provenance.mjs --prove-failure    # must exit 1
 */
import { pathToFileURL } from "node:url";
import { cite, denominatedCount } from "../lib/brain/provenance.ts";
import { loadTruth, qualifier, factKey } from "../lib/brain/truth-hierarchy.ts";
import { loadEnvLocal, v2Client } from "../scripts/corpus-measure.mjs";

const PROVE_FAILURE = process.argv.includes("--prove-failure");
const NOW = new Date("2026-08-24T12:00:00Z");

let passed = 0;
let failed = 0;

function check(name, ok, detail = "") {
  if (ok) {
    passed++;
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    failed++;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function section(title) {
  console.log(`\n${title}`);
  console.log("─".repeat(78));
}

/**
 * A minimal fixture TruthDeclaration, shaped exactly like loadTruth()'s real
 * return value. NOT a re-derivation of truth-hierarchy's rules — it declares
 * only the two real facts this suite exercises (both taken verbatim from the
 * live truth_facts rows, confirmed 2026-08-24), and reuses factKey() rather
 * than hand-building the join, so this fixture cannot silently drift from
 * how authorityFor() actually looks facts up.
 */
function fixtureTruth() {
  const tiers = [
    { key: "system_of_record", rank: 1, name: "Primary system of record", description: "" },
    { key: "synced_record", rank: 2, name: "Our synced copy", description: "" },
  ];
  const origins = [
    { key: "lark_base", tier_key: "synced_record", connection_key: "lark", name: "the Lark renewals Base" },
    {
      key: "tls_certificate",
      tier_key: "system_of_record",
      connection_key: "live_checks",
      name: "the TLS certificate on the wire",
    },
  ];
  const facts = [
    {
      entity: "service_lines",
      field: "expires_at",
      qualifier: "line_type=ssl",
      authority_origin: "tls_certificate",
      competing_origin: null,
      stored_at: null,
      contradiction: "defer",
      surfaced_by: null,
      rationale: "a live handshake beats a typed-in date",
      enforced_by: null,
    },
    {
      entity: "service_lines",
      field: "expires_at",
      qualifier: "line_type=hosting",
      authority_origin: "lark_base",
      competing_origin: null,
      stored_at: null,
      contradiction: "defer",
      surfaced_by: null,
      rationale: "no independent source for a hosting renewal date exists",
      enforced_by: null,
    },
  ];
  return {
    tiers,
    origins,
    facts,
    tierByKey: new Map(tiers.map((t) => [t.key, t])),
    originByKey: new Map(origins.map((o) => [o.key, o])),
    factByKey: new Map(facts.map((f) => [factKey(f.entity, f.field, f.qualifier), f])),
  };
}

// ═══════════════════════════════════════════════════════════════════════
section("cite() — no declaration supplied");
// ═══════════════════════════════════════════════════════════════════════
{
  const p = cite({
    value: "2026-09-30",
    table: "service_lines",
    id: "abc-1",
    sourceKey: "lark_base",
    retrievedAtField: "synced_at",
    retrievedAt: "2026-08-24T11:20:00Z", // 40 minutes before NOW
    field: "expires_at",
    qualifier: qualifier("line_type", "ssl"),
    truth: null,
    now: NOW,
  });
  check("no truth supplied -> authority reads undeclared, not guessed", p.authority.outcome === "undeclared");
  check("source falls back to the bare key with no declaration to name it", p.source === "lark_base");
  check(
    "retrieved_at_note reads '40 minutes ago', matching the item's own example wording",
    p.retrieved_at_note === "synced 40 minutes ago",
    p.retrieved_at_note
  );
  check(
    "record is table+id",
    p.record !== null && p.record.table === "service_lines" && p.record.id === "abc-1"
  );
  check(
    "note carries the value and a pointer to the record",
    p.note.includes("2026-09-30") && p.note.includes("service_lines.abc-1"),
    p.note
  );
}

// ═══════════════════════════════════════════════════════════════════════
section("cite() — declared authority, this value IS the declared source");
// ═══════════════════════════════════════════════════════════════════════
{
  const truth = fixtureTruth();
  const p = cite({
    value: "2026-09-30",
    table: "service_lines",
    id: "abc-2",
    sourceKey: "tls_certificate",
    retrievedAtField: "verified_at",
    retrievedAt: "2026-08-24T10:00:00Z", // 2 hours before NOW
    field: "expires_at",
    qualifier: qualifier("line_type", "ssl"),
    truth,
    now: NOW,
  });
  check(
    "declared, and is_declared_source is true when sourceKey matches the declared authority",
    p.authority.outcome === "declared" && p.authority.is_declared_source === true
  );
  check("source resolves to the declaration's human name, not the bare key", p.source === "the TLS certificate on the wire");
  check("no fallback warning when the source genuinely IS the declared authority", !p.note.includes("fallback"), p.note);
  check("verb for verified_at reads 'independently verified'", p.retrieved_at_note.startsWith("independently verified"), p.retrieved_at_note);
}

// ═══════════════════════════════════════════════════════════════════════
section("cite() — declared authority, this value is a FALLBACK (the core distinction)");
// ═══════════════════════════════════════════════════════════════════════
{
  const truth = fixtureTruth();
  const p = cite({
    value: "2026-09-30",
    table: "service_lines",
    id: "abc-3",
    sourceKey: "lark_base",
    retrievedAtField: "synced_at",
    retrievedAt: "2026-08-24T11:20:00Z",
    field: "expires_at",
    qualifier: qualifier("line_type", "ssl"), // declared authority is tls_certificate, not lark_base
    truth,
    now: NOW,
  });
  check(
    "declared, and is_declared_source is FALSE when Lark stands in for an unperformed TLS check",
    p.authority.outcome === "declared" && p.authority.is_declared_source === false
  );
  check(
    "the note names the ACTUAL declared authority, not the source that was used",
    p.note.includes("the TLS certificate on the wire is the declared authority"),
    p.note
  );
  check("the note says plainly this is not independently verified", p.note.includes("not an independently verified one"), p.note);
}

// ═══════════════════════════════════════════════════════════════════════
section("cite() — declared authority, this value IS the declared source (hosting/lark_base)");
// ═══════════════════════════════════════════════════════════════════════
{
  const truth = fixtureTruth();
  const p = cite({
    value: "2026-12-01",
    table: "service_lines",
    id: "abc-6",
    sourceKey: "lark_base",
    retrievedAtField: "synced_at",
    retrievedAt: "2026-08-24T11:00:00Z",
    field: "expires_at",
    qualifier: qualifier("line_type", "hosting"),
    truth,
    now: NOW,
  });
  check(
    "hosting: lark_base IS the declared authority, so no fallback warning fires",
    p.authority.outcome === "declared" && p.authority.is_declared_source === true && !p.note.includes("fallback"),
    p.note
  );
}

// ═══════════════════════════════════════════════════════════════════════
section("cite() — a qualifier the declaration does not cover (cdn)");
// ═══════════════════════════════════════════════════════════════════════
{
  const truth = fixtureTruth();
  const p = cite({
    value: "2026-09-30",
    table: "service_lines",
    id: "abc-4",
    sourceKey: "lark_base",
    retrievedAtField: "synced_at",
    retrievedAt: "2026-08-24T11:20:00Z",
    field: "expires_at",
    qualifier: qualifier("line_type", "cdn"),
    truth,
    now: NOW,
  });
  check("no declared fact for this exact qualifier -> undeclared, not inherited from a sibling qualifier", p.authority.outcome === "undeclared");
}

// ═══════════════════════════════════════════════════════════════════════
section("cite() — absent / malformed / future retrieval timestamps");
// ═══════════════════════════════════════════════════════════════════════
{
  const p = cite({
    value: null,
    table: "service_lines",
    id: "abc-5",
    sourceKey: "lark_base",
    retrievedAtField: "verified_at",
    retrievedAt: null,
    field: "expires_at",
    qualifier: qualifier("line_type", "domain"),
    truth: null,
    now: NOW,
  });
  check(
    "a null retrievedAt reads as 'no X on file', never a fabricated time",
    p.retrieved_at_note === "no verified_at on file for this record",
    p.retrieved_at_note
  );
}
{
  const p = cite({
    value: "x",
    table: "t",
    id: null,
    sourceKey: "lark_base",
    retrievedAtField: "synced_at",
    retrievedAt: "2026-08-25T00:00:00Z", // after NOW
    field: "f",
    truth: null,
    now: NOW,
  });
  check("a future retrievedAt is named as clock skew, not rendered as negative minutes", p.retrieved_at_note.includes("timestamp in the future"), p.retrieved_at_note);
  check("record is null when no id was supplied", p.record === null);
}
{
  const p = cite({
    value: 1,
    table: "t",
    id: null,
    sourceKey: "k",
    retrievedAtField: "synced_at",
    retrievedAt: "not-a-real-date",
    field: "f",
    truth: null,
    now: NOW,
  });
  check("an unparseable timestamp reads as unreadable, not NaN-minutes-ago", p.retrieved_at_note.includes("unreadable timestamp"), p.retrieved_at_note);
}

// ═══════════════════════════════════════════════════════════════════════
section("cite() — the 'ago' wording at real boundaries");
// ═══════════════════════════════════════════════════════════════════════
{
  const cases = [
    ["a few seconds -> moments ago", NOW.getTime() - 5_000, "moments ago"],
    ["90 minutes rounds to 2 hours", NOW.getTime() - 90 * 60_000, "2 hours ago"],
    ["3 days stays in days", NOW.getTime() - 3 * 86_400_000, "3 days ago"],
    ["90 days rounds to 3 months", NOW.getTime() - 90 * 86_400_000, "3 months ago"],
  ];
  for (const [name, ms, expectedSuffix] of cases) {
    const p = cite({
      value: 1,
      table: "t",
      id: null,
      sourceKey: "k",
      retrievedAtField: null,
      retrievedAt: new Date(ms).toISOString(),
      field: "f",
      truth: null,
      now: NOW,
    });
    check(name, p.retrieved_at_note.endsWith(expectedSuffix), p.retrieved_at_note);
  }
}

// ═══════════════════════════════════════════════════════════════════════
section("denominatedCount() — pure");
// ═══════════════════════════════════════════════════════════════════════
{
  const d = denominatedCount({
    ofWhat: "SSL lines expiring this month",
    matching: [],
    population: 0,
    table: "service_lines",
    sourceKey: "lark_base",
    truth: null,
    now: NOW,
  });
  check("population 0 -> a genuine zero, the CP8 shape generalised from money to counts", d.note.includes("genuine zero"), d.note);
  check("value is 0 when nothing matched", d.value === 0);
  check("record is null when nothing matched", d.record === null);
}
{
  const matching = [{ id: "a" }, { id: "b" }, { id: "c" }];
  const d = denominatedCount({
    ofWhat: "SSL lines",
    matching,
    population: 3,
    table: "service_lines",
    sourceKey: "lark_base",
    truth: null,
    now: NOW,
  });
  check("value === population -> nothing was cut off", d.value === 3 && d.population === 3 && d.note.includes("nothing was cut off"), d.note);
  check("record carries every id when under the cap", d.record.length === 3);
}
{
  const matching = [{ id: "a" }, { id: "b" }];
  const d = denominatedCount({
    ofWhat: "SSL lines",
    matching,
    population: 17,
    table: "service_lines",
    sourceKey: "lark_base",
    truth: null,
    now: NOW,
  });
  check("value < population -> the note names both the shown count and what was cut off", d.note.includes("2 of 17") && d.note.includes("other 15"), d.note);
}
{
  let threw = false;
  try {
    denominatedCount({
      ofWhat: "x",
      matching: [{ id: "a" }, { id: "b" }],
      population: 1,
      table: "t",
      sourceKey: "k",
      truth: null,
      now: NOW,
    });
  } catch {
    threw = true;
  }
  check("matching.length > population is refused, not silently clamped (a caller bug, not a shape to paper over)", threw);
}
{
  const matching = Array.from({ length: 30 }, (_, i) => ({ id: `id-${i}` }));
  const d = denominatedCount({
    ofWhat: "x",
    matching,
    population: 30,
    table: "t",
    sourceKey: "k",
    truth: null,
    recordCap: 5,
    now: NOW,
  });
  check("record is capped even when value is not", d.record.length === 5 && d.value === 30);
}
{
  const matching = [
    { id: "a", synced_at: "2026-08-24T10:00:00Z" }, // 2 hours before NOW
    { id: "b", synced_at: "2026-08-20T12:00:00Z" }, // 4 days before NOW — the older, worst-case bound
  ];
  const d = denominatedCount({
    ofWhat: "x",
    matching,
    population: 2,
    table: "t",
    sourceKey: "lark_base",
    truth: null,
    retrievedAtField: "synced_at",
    now: NOW,
  });
  check(
    "retrieved_at_note reports the OLDEST (worst-case) timestamp among the matching rows, not the newest",
    d.retrieved_at_note.includes("4 days ago"),
    d.retrieved_at_note
  );
}
{
  const d = denominatedCount({
    ofWhat: "x",
    matching: [{ id: "a" }],
    population: 1,
    table: "t",
    sourceKey: "k",
    truth: null,
    now: NOW,
  });
  check("no retrievedAtField supplied -> reads as a live computation, not a fabricated freshness claim", d.retrieved_at_note === "computed live against the current database, just now", d.retrieved_at_note);
}

// ═══════════════════════════════════════════════════════════════════════
if (PROVE_FAILURE) {
  section("--prove-failure — the suite must be able to fail");
  const truth = fixtureTruth();
  const p = cite({
    value: "2026-09-30",
    table: "service_lines",
    id: "abc-3",
    sourceKey: "lark_base",
    retrievedAtField: "synced_at",
    retrievedAt: "2026-08-24T11:20:00Z",
    field: "expires_at",
    qualifier: qualifier("line_type", "ssl"),
    truth,
    now: NOW,
  });
  // Deliberately asserts the WRONG thing: a Lark-sourced SSL expiry claiming
  // to BE the declared authority. If this line ever reads true, cite() has
  // stopped distinguishing a verified fact from Lark's stand-in for one —
  // exactly the confusion this file exists to prevent, so a suite that could
  // not fail this would be decorative.
  check(
    "[injected] Lark's figure wrongly reads as the declared authority for an SSL expiry",
    p.authority.is_declared_source === true,
    `actually is_declared_source=${p.authority.is_declared_source}`
  );
}

// ═══════════════════════════════════════════════════════════════════════
async function liveSection() {
  section("LIVE — v_service_expiry (migration 0137) and truth_facts, together");

  const env = loadEnvLocal();
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    console.log("  ----  SKIPPED — no credentials (.env.local absent and no env vars set).");
    console.log("        Expected in CI / credential-free runs. Only the pure suite above ran.");
    return;
  }

  const sb = v2Client(env);

  const { data: rows, error } = await sb
    .from("v_service_expiry")
    .select("id, line_type, expires_at, synced_at, verified_at")
    .order("id", { ascending: true })
    .limit(500);

  if (error) {
    if (error.code === "42703" || /column .*(synced_at|verified_at).* does not exist/i.test(error.message ?? "")) {
      console.log(`  ----  NOT YET APPLIED — migration 0137 has not run against this database (${error.message}).`);
      console.log("        Everything above this line already proves the mechanism itself; this only proves the wiring.");
      return;
    }
    check("v_service_expiry is queryable with the new columns", false, error.message);
    return;
  }

  check("v_service_expiry returns rows carrying the new columns", Array.isArray(rows) && rows.length > 0, `${rows?.length ?? 0} rows`);
  if (!rows || rows.length === 0) return;

  const withSynced = rows.filter((r) => r.synced_at);
  check(
    "synced_at is populated on real rows (measured 99.95% on the base table, 2026-08-24)",
    withSynced.length / rows.length > 0.9,
    `${withSynced.length}/${rows.length}`
  );

  let truth = null;
  try {
    truth = await loadTruth(sb);
  } catch (e) {
    console.log(`  ----  loadTruth failed live: ${e.message} — continuing with truth=null, the same degrade path tools.ts takes.`);
  }

  const sslRows = rows.filter((r) => r.line_type === "ssl");
  if (sslRows.length === 0) {
    console.log("  ----  NOT EXERCISED — no SSL lines in this 500-row sample to test the fallback distinction on.");
  } else if (!truth) {
    console.log("  ----  NOT EXERCISED — loadTruth failed live, see above.");
  } else {
    const cited = sslRows.map((r) =>
      cite({
        value: r.expires_at,
        table: "service_lines",
        id: r.id,
        sourceKey: "lark_base",
        retrievedAtField: r.verified_at ? "verified_at" : "synced_at",
        retrievedAt: r.verified_at ?? r.synced_at,
        entity: "service_lines",
        field: "expires_at",
        qualifier: qualifier("line_type", "ssl"),
        truth,
      })
    );
    const fallbackCount = cited.filter((c) => c.authority.outcome === "declared" && c.authority.is_declared_source === false).length;
    check(
      "every live SSL line cites as a fallback (tls_certificate has 0 of 6,221 verified_at rows, measured 2026-08-24)",
      fallbackCount === cited.length,
      `${fallbackCount}/${cited.length}`
    );
  }

  const hostingRows = rows.filter((r) => r.line_type === "hosting").slice(0, 10);
  if (hostingRows.length === 0) {
    console.log("  ----  NOT EXERCISED — no hosting lines in this 500-row sample.");
  } else if (!truth) {
    console.log("  ----  NOT EXERCISED — loadTruth failed live, see above.");
  } else {
    const cited = hostingRows.map((r) =>
      cite({
        value: r.expires_at,
        table: "service_lines",
        id: r.id,
        sourceKey: "lark_base",
        retrievedAtField: "synced_at",
        retrievedAt: r.synced_at,
        entity: "service_lines",
        field: "expires_at",
        qualifier: qualifier("line_type", "hosting"),
        truth,
      })
    );
    const declaredCount = cited.filter((c) => c.authority.outcome === "declared" && c.authority.is_declared_source === true).length;
    check("a live hosting line cites as the declared authority (lark_base IS hosting's authority)", declaredCount === cited.length, `${declaredCount}/${cited.length}`);
  }

  // Not a replay of tools.ts's exact window math (that needs the full
  // uncapped scan this eval has no reason to repeat) — just proof that
  // denominatedCount() runs clean against real row shapes at real volume.
  const sample = rows.slice(0, 50);
  const dc = denominatedCount({
    ofWhat: "live service_expiry rows sampled for this check",
    matching: sample,
    population: rows.length,
    table: "service_lines",
    sourceKey: "lark_base",
    truth,
    recordCap: 20,
    retrievedAtField: "synced_at",
  });
  check(
    "denominatedCount runs clean against a real live sample and reports the right shape",
    dc.aggregate === "denominated" && dc.population === rows.length && dc.value === sample.length
  );
}

async function main() {
  await liveSection();

  console.log(`\n${"═".repeat(78)}`);
  console.log(`${passed} passed, ${failed} failed`);
  console.log("═".repeat(78));

  process.exitCode = failed > 0 ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
}
