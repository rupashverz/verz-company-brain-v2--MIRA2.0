#!/usr/bin/env node
/**
 * §16.D.4 — a per-channel identity table, and does the live path actually
 * consult it (as opposed to a table that merely exists)?
 *
 *   node evals/channel-identity.mjs
 *   node evals/channel-identity.mjs --require-db      # fail if 0138 has not been applied
 *   node evals/channel-identity.mjs --prove-failure    # must exit 1
 *
 * ── WHY SECTION 1 IS STATIC TEXT, NOT A REIMPLEMENTATION ────────────────────
 *
 * `lib/brain/access.ts`'s decision layer (`resolveIdentityFromContext`,
 * `resolveIdentity`) did NOT change for 16.D.4 — 0113's own split ("the
 * function reports, this file decides") means which table backs the report is
 * invisible on that side by construction, so there is no new branch logic
 * there worth exercising in memory the way agent-links.mjs exercises
 * `decideAgentCall`. What IS worth proving without a database is that the
 * MIGRATION itself actually contains the properties this item promises —
 * RLS from creation, a checked (not free-text) channel_kind, the column kept
 * rather than dropped, the new table genuinely consulted by
 * resolve_access_context and not merely populated beside it. Reading the
 * migration's own text is not a weaker check than reading the database: the
 * text IS what `supabase db push` will apply, verbatim, and it is exactly
 * what channel-identity-probe's live section (inside probe-channel-resolver.mjs)
 * also applies verbatim inside a rolled-back transaction — this section and
 * that probe are reading the SAME file, never two descriptions of one rule.
 *
 * ── WHY THE LIVE SECTION EXPECTS TO SKIP TODAY, AND THAT IS A PASS ──────────
 *
 * 16.D.4 was built without running `supabase db push` — the migration is
 * proven live only inside a rolled-back transaction
 * (`npm run probe:channel-resolver`, section 7). So this eval's live section
 * will find `employee_channel_identities` genuinely absent from the deployed
 * database and SKIP, honestly, exactly like agent-links.mjs skips when 0131
 * is not yet applied. Reporting anything else today would be the CP8
 * vacuous-corroboration failure this repo has already been bitten by twice.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvLocal, v2Client } from "../scripts/corpus-measure.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "..");
const REPO = path.resolve(WEB, "..", "..");
const MIGRATION_PATH = path.join(REPO, "supabase", "migrations", "0138_employee_channel_identities.sql");
const SYNC_PATH = path.join(WEB, "scripts", "sync-lark-users.mjs");

const REQUIRE_DB = process.argv.includes("--require-db");
const PROVE_FAILURE = process.argv.includes("--prove-failure");

let pass = 0;
let fail = 0;
const notExercised = [];

function ok(name, cond, detail = "") {
  if (cond) {
    pass++;
    console.log(`  PASS  ${name}${detail ? `  — ${detail}` : ""}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}${detail ? `  — ${detail}` : ""}`);
  }
}
function section(title) {
  console.log(`\n${title}`);
  console.log("─".repeat(78));
}

console.log("\n16.D.4 — A PER-CHANNEL IDENTITY TABLE, KEYED BY EMPLOYEE, CHANNEL KIND, EXTERNAL ID\n");

// ---------------------------------------------------------------------------
// Section 1 — THE MIGRATION'S OWN TEXT, statically, credential-free
// ---------------------------------------------------------------------------
section("THE MIGRATION TEXT — what `supabase db push` will actually apply");

let migrationText = null;
try {
  migrationText = readFileSync(MIGRATION_PATH, "utf8");
} catch {
  /* handled below */
}

if (migrationText === null) {
  ok("supabase/migrations/0138_employee_channel_identities.sql exists", false, `not found at ${MIGRATION_PATH}`);
} else {
  ok("the migration file exists and is readable", true, `${migrationText.length} bytes`);

  ok(
    "creates employee_channel_identities",
    /create table if not exists employee_channel_identities/i.test(migrationText),
  );

  // The "add a row, not a column" discipline capability_row_scopes (0132) and
  // channels.kind (0029) both use: a checked enum today, an ADD CONSTRAINT
  // away from a second kind, never a free-text column that would let a typo
  // through silently.
  ok(
    "channel_kind is a CHECKED enum, not free text -- only 'lark' allowed today",
    /channel_kind\s+text\s+not\s+null\s+check\s*\(\s*channel_kind\s+in\s*\(\s*'lark'\s*\)\s*\)/i.test(migrationText),
  );

  // The two directions of uniqueness: one id per (employee, kind), and one
  // owner per (kind, id) -- carrying forward the guarantee
  // employees.lark_open_id's own UNIQUE constraint gave the single-column
  // version, in both directions rather than one.
  ok(
    "one external_id per (employee, channel_kind) -- a person cannot hold two ids on one channel",
    /unique\s*\(employee_id,\s*channel_kind\)/i.test(migrationText),
  );
  ok(
    "one owner per (channel_kind, external_id) -- an id cannot belong to two employees",
    /unique\s*\(channel_kind,\s*external_id\)/i.test(migrationText),
  );

  // verz-supabase-rls-gap: this repo's single most-repeated real incident
  // class is a table shipping RLS-less. Checked here rather than trusted from
  // the "What to build" list, because a description of a migration and the
  // migration are two different things until something reads the second one.
  ok(
    "RLS is enabled on the new table, in this migration, not left to a later sweep",
    /alter table employee_channel_identities enable row level security/i.test(migrationText),
  );

  // The identity-resolving function is locked to service_role -- Supabase's
  // own default privileges grant EXECUTE to anon/authenticated BY NAME on
  // every new function, so a revoke from PUBLIC alone would still leave this
  // one callable with the browser key (0113's own documented trap, repeated
  // ten more times per 0132's comment).
  ok(
    "employee_by_channel_identity revokes execute from anon",
    /revoke all on function public\.employee_by_channel_identity\(text, text\) from anon/i.test(migrationText),
  );
  ok(
    "employee_by_channel_identity revokes execute from authenticated",
    /revoke all on function public\.employee_by_channel_identity\(text, text\) from authenticated/i.test(migrationText),
  );

  // THE CENTRAL CLAIM: the table is not decorative. resolve_access_context
  // must actually call the new resolver -- the exact client.money /
  // model_providers.status shape (a control that looks configured and gates
  // nothing) this repo has shipped more than once.
  const fnMatch = migrationText.match(
    /create or replace function public\.resolve_access_context\([\s\S]*?\$fn\$;/
  );
  ok(
    "resolve_access_context() is redefined in this migration",
    Boolean(fnMatch),
  );
  ok(
    "...and its redefinition actually CALLS employee_by_channel_identity -- the table is consulted, not merely populated",
    Boolean(fnMatch) && /employee_by_channel_identity/.test(fnMatch[0]),
  );
  ok(
    "...while STILL matching the legacy employees.lark_open_id column -- a union, not a cutover (see the migration header for why)",
    Boolean(fnMatch) && /e\.lark_open_id\s*=\s*p_lark_open_id/.test(fnMatch[0]),
  );

  // THE COLUMN IS KEPT. Six files outside this lane's ownership read
  // employees.lark_open_id directly; dropping it here would be a schema
  // change this migration cannot see the blast radius of.
  ok(
    "employees.lark_open_id is NOT dropped in this migration",
    !/drop column.*lark_open_id|alter table employees[\s\S]*?drop\s+lark_open_id/i.test(migrationText),
  );

  // A migration that claims to prove itself and does not is the exact
  // shape 0129's own self-check guards against -- checked here too, so a
  // future edit to 0138 that deletes the do-block is caught by text alone.
  ok(
    "the migration carries its own self-check do-block (0129's own precedent for this shape)",
    /do\s*\$\$[\s\S]*raise exception '0138:/i.test(migrationText),
  );
}

console.log("");

// ---------------------------------------------------------------------------
// Section 2 — sync-lark-users.mjs actually writes the new table
// ---------------------------------------------------------------------------
section("THE SYNC — sync-lark-users.mjs dual-writes, not a second driftable copy");

let syncText = null;
try {
  syncText = readFileSync(SYNC_PATH, "utf8");
} catch {
  /* handled below */
}

if (syncText === null) {
  ok("scripts/sync-lark-users.mjs exists", false, `not found at ${SYNC_PATH}`);
} else {
  ok(
    "the sync upserts into employee_channel_identities",
    /\.from\("employee_channel_identities"\)\s*\n?\s*\.upsert\(/.test(syncText),
  );
  ok(
    "the upsert targets the (employee_id, channel_kind) conflict key -- matching the migration's own unique constraint",
    /onConflict:\s*"employee_id,channel_kind"/.test(syncText),
  );
  ok(
    "a missing table (pre-migration) degrades gracefully rather than crashing the whole sync",
    /isMissingRelation/.test(syncText) && /PGRST205/.test(syncText),
  );
  // channel_kind is hardcoded to 'lark' here on purpose -- this script only
  // ever speaks to ONE channel. A second channel kind gets its OWN sync, per
  // the migration header's "add a row, not a column" reasoning applied to
  // syncs as well as schema.
  ok(
    "every upserted row is explicitly channel_kind: 'lark'",
    /channel_kind:\s*"lark"/.test(syncText),
  );
}

console.log("");

// ---------------------------------------------------------------------------
// Section 3 — the live database
// ---------------------------------------------------------------------------
section("THE LIVE DATABASE");

const env = loadEnvLocal();
const hasCredentials = Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);
let sb = null;
let applied = hasCredentials;
if (hasCredentials) {
  sb = v2Client(env);
  // A plain select, not { count: "exact", head: true } -- agent-links.mjs's
  // own comment explains why: that option returns error: null even against a
  // table that does not exist, which would read "0138 not applied" as
  // "applied, 0 rows" and silently skip nothing.
  const { error } = await sb.from("employee_channel_identities").select("employee_id").limit(1);
  if (error) applied = false;
}

if (!applied) {
  if (!hasCredentials) {
    console.log("  SKIPPED — no Supabase credentials in this environment (expected in CI).");
  } else {
    console.log("  SKIPPED — migration 0138 has not been applied to this database.");
    console.log("  This is the expected, honest state: 16.D.4 was built and proven inside a");
    console.log("  rolled-back transaction (npm run probe:channel-resolver, section 7) without");
    console.log("  running `supabase db push`, per this lane's own instructions.");
  }
  console.log("  Nothing below was checked. This run says nothing about the live schema, and");
  console.log("  reporting it as a pass would be the vacuous corroboration CP8 names.");
  if (REQUIRE_DB) {
    console.log("  --require-db was passed, so this counts as a failure.");
    fail++;
  }
  notExercised.push(
    "every live assertion below -- table row counts, RLS, grants, resolve_access_context resolving real employees through the new table -- needs 0138 actually applied; proven instead in probe-channel-resolver.mjs section 7, inside a transaction that is rolled back so this database is never left mid-migration for other sessions sharing it"
  );
} else {
  const { data: rowsData, error: rowsErr } = await sb.from("employee_channel_identities").select("employee_id, channel_kind, external_id");
  if (rowsErr) throw new Error(`employee_channel_identities: ${rowsErr.message}`);
  const { data: employees, error: empErr } = await sb
    .from("employees")
    .select("id, lark_open_id")
    .not("lark_open_id", "is", null);
  if (empErr) throw new Error(`employees: ${empErr.message}`);

  ok(
    "employee_channel_identities holds exactly as many lark rows as employees carry a lark_open_id",
    (rowsData ?? []).filter((r) => r.channel_kind === "lark").length === (employees ?? []).length,
    `${(rowsData ?? []).length} row(s) vs ${(employees ?? []).length} employee(s)`,
  );

  const byEmployee = new Map((rowsData ?? []).map((r) => [r.employee_id, r.external_id]));
  const mismatches = (employees ?? []).filter((e) => byEmployee.get(e.id) !== e.lark_open_id);
  ok(
    "every employee's table row agrees with their employees.lark_open_id column",
    mismatches.length === 0,
    mismatches.length ? `${mismatches.length} disagree` : "",
  );

  const { data: oneReal } = await sb.from("employees").select("id, lark_open_id").not("lark_open_id", "is", null).limit(1).maybeSingle();
  if (oneReal) {
    const { data: ctx, error: rpcErr } = await sb.rpc("resolve_access_context", {
      p_lark_open_id: oneReal.lark_open_id,
      p_email: null,
      p_assistant_key: "mira",
      p_channel_key: "mira-lark",
    });
    if (rpcErr) throw new Error(`resolve_access_context: ${rpcErr.message}`);
    ok(
      "resolve_access_context, LIVE, resolves a real employee by their current lark_open_id",
      ctx?.employee?.id === oneReal.id,
      `resolved ${ctx?.employee?.id ?? "nobody"}`,
    );
  } else {
    notExercised.push("a live resolve_access_context call -- no employee carries a lark_open_id");
  }
}

// ═══════════════════════════════════════════════════════════════════════════
if (PROVE_FAILURE) {
  section("--prove-failure — the suite must be able to fail");
  // Deliberately assert the migration DROPS the column it in fact keeps, so
  // this only passes if the suite's own text check is actually broken.
  ok(
    "[injected] the migration drops employees.lark_open_id",
    migrationText !== null && /drop column.*lark_open_id/i.test(migrationText),
    "expected to be FALSE against the real file -- if this shows PASS, section 1's drop-check is not reading the file",
  );
}

console.log(`\n${pass} passed, ${fail} failed`);
if (notExercised.length) {
  console.log("\nNOT EXERCISED:");
  for (const n of notExercised) console.log(`  · ${n}`);
}
console.log("");

// process.exitCode, NEVER process.exit() -- the Windows/libuv trap this repo
// has already hit once with a Supabase keep-alive socket still closing.
process.exitCode = fail === 0 ? 0 : 1;
