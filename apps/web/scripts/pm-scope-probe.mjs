#!/usr/bin/env node
/**
 * 16.B.14 — prove the SQL layer of row-level ABAC live, with two constructed
 * PMs, inside a transaction that is rolled back. The department-gate-probe.mjs
 * pattern, applied to `employee_row_scope()` / migration 0132 instead of
 * `resolve_access_context()` / 0129.
 *
 *   npm run pm-scope:probe
 *
 * ── WHAT THIS PROVES, AND WHAT IT DELIBERATELY DOES NOT ─────────────────────
 *
 * This file proves the DATABASE half: employee_row_scope() resolves the right
 * rule for the right person and nobody else, the grants and RLS are correct,
 * and a query shaped EXACTLY like getClient360's maintenance_plans query
 * narrows two constructed plans to the right one for each of two constructed
 * PMs — all over a real connection, against the real schema, inside one
 * transaction that ends in ROLLBACK.
 *
 * It does NOT call getClient360 itself. That function takes a
 * `SupabaseClient`, which talks to Postgres over PostgREST's OWN connection —
 * a different session from this script's direct `pg` connection. PostgREST
 * cannot see this transaction's uncommitted writes, so calling getClient360
 * from here would either see nothing (a false failure) or require committing
 * real rows into shared data for the gap between arm and disarm, which
 * CLAUDE.md's worktree section already names as strictly worse than a
 * rolled-back transaction. `evals/pm-row-scope.mjs` proves that half instead,
 * against the real getClient360 with mocked I/O — see its own header for why
 * that split is correct rather than a shortcut.
 *
 * ── IT WRITES NOTHING, AND POSTGRES ENFORCES THAT, NOT CARE ─────────────────
 *
 * One transaction, ending in ROLLBACK — the same shape department-gate-probe.mjs,
 * retrieval-probe.mjs and probe-sources.mjs use, for the same reason: several
 * sessions share this working tree, and an arm/observe/disarm pair would leave
 * a window in which real synthetic rows are visible to somebody else's query.
 *
 * It APPLIES `0132_project_manager_row_scope.sql` inside that transaction,
 * verbatim — not a copy of its SQL — so this proves the migration file itself,
 * not a description of it. The migration is written with `if not exists` /
 * `on conflict do nothing` throughout specifically so this still works whether
 * 0132 has already been applied for real or not.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "..");
const REPO = path.resolve(WEB, "..", "..");
const MIGRATION = path.join(REPO, "supabase", "migrations", "0132_project_manager_row_scope.sql");

const env = loadEnvLocal();
const db = v2Client(env); // exits 2 if this is not v2
const REF = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split(".")[0];

let failures = 0;
let notExercised = 0;
const check = (what, ok, detail = "") => {
  console.log(`  ${ok ? "pass" : "FAIL"}  ${what}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};
const unexercised = (what, why) => {
  console.log(`  NOT EXERCISED  ${what} — ${why}`);
  notExercised++;
};

// Same pg-resolution shape as department-gate-probe.mjs: `pg` is not a
// dependency of apps/web and must not become one, since the web app only ever
// talks PostgREST.
function loadPg() {
  for (const anchor of [path.join(REPO, ".tmp-clone", "package.json"), path.join(WEB, "package.json")]) {
    try {
      return createRequire(anchor)("pg");
    } catch {
      /* next anchor */
    }
  }
  return null;
}

async function directClient() {
  const pg = loadPg();
  if (!pg || !env.SUPABASE_DB_PASSWORD) return null;
  const url =
    `postgresql://postgres.${REF}:${encodeURIComponent(env.SUPABASE_DB_PASSWORD)}` +
    `@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres`;
  const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
  await c.connect();
  return c;
}

const rows = async (c, sql, params) => (await c.query(sql, params)).rows;
const one = async (c, sql, params) => (await rows(c, sql, params))[0];

console.log(`\nproject_manager row-scope (16.B.14)`);
console.log(`project ${REF}\n`);

const direct = await directClient();
if (!direct) {
  console.error(
    "\nNOT EXERCISED — and that is a result, not a pass.\n" +
      "No direct Postgres client is reachable (`pg` under .tmp-clone, plus\n" +
      "SUPABASE_DB_PASSWORD in .env.local), so nothing below could be run.\n"
  );
  process.exit(3);
}

// Captured before anything runs, so section 8 can tell "this migration was
// already live" apart from "this transaction leaked" — the same guard
// department-gate-probe.mjs applies to capabilities.department.maintenance.
const { error: preErr, data: preData } = await db.from("capability_row_scopes").select("id").limit(1);
const tablePreexisted = !preErr;

let rolledBack = false;
try {
  // -------------------------------------------------------------------------
  // 1. Apply 0132 inside a transaction that will be rolled back
  // -------------------------------------------------------------------------
  console.log(`1. applying 0132 inside a transaction that will be rolled back`);
  await direct.query("begin");
  await direct.query(readFileSync(MIGRATION, "utf8"));
  check(
    "supabase/migrations/0132_project_manager_row_scope.sql executes, including its own self-check do-block",
    true,
    "run verbatim, not a copy of its SQL"
  );

  // -------------------------------------------------------------------------
  // 2. Structural checks, independent of the migration's own self-check
  // -------------------------------------------------------------------------
  console.log(`\n2. structural checks`);

  const [{ proacl }] = await rows(
    direct,
    `select coalesce(proacl::text,'(default)') proacl from pg_proc where proname='employee_row_scope'`
  );
  check(
    "employee_row_scope: anon and authenticated cannot execute it",
    !/(^|,)anon=/.test(proacl) && !/(^|,)authenticated=/.test(proacl),
    proacl
  );

  const [{ relrowsecurity }] = await rows(
    direct,
    `select relrowsecurity from pg_class where relname = 'capability_row_scopes'`
  );
  check("capability_row_scopes has RLS enabled", relrowsecurity === true);

  const seed = await one(
    direct,
    `select capability_key, role_key, table_name, match_column, match_type
       from capability_row_scopes
      where capability_key = 'client.records' and role_key = 'project_manager'`
  );
  check(
    "the seeded rule has the shape evals/pm-row-scope.mjs assumes by hand",
    seed?.table_name === "maintenance_plans" && seed?.match_column === "pm_name" && seed?.match_type === "full_name_ci",
    JSON.stringify(seed)
  );

  const [{ n: idxCount }] = await rows(
    direct,
    `select count(*)::int n from pg_indexes where indexname = 'idx_capability_row_scopes_unique'`
  );
  check("the one-rule-per-(capability,role,table) unique index exists", idxCount === 1);

  // A second rule for the SAME (capability, role, table) is refused by the
  // schema, not by convention — the same guarantee 0129 proves for
  // department_key being NOT NULL on assistants.
  await direct.query("savepoint s_dupe");
  let dupeRefused = null;
  try {
    await direct.query(
      `insert into capability_row_scopes (capability_key, role_key, table_name, match_column, match_type, reason)
       values ('client.records', 'project_manager', 'maintenance_plans', 'pm_name', 'full_name_ci', 'probe duplicate')`
    );
  } catch (e) {
    dupeRefused = String(e.message ?? e);
  }
  check(
    "a second rule for the same (capability, role, table) is refused by the unique index, not by convention",
    dupeRefused !== null && /duplicate key value violates unique constraint/i.test(dupeRefused),
    dupeRefused ?? "(insert succeeded, which is the defect)"
  );
  await direct.query("rollback to savepoint s_dupe");
  console.log("");

  // -------------------------------------------------------------------------
  // 3. Two synthetic PMs and a control employee (savepoint)
  // -------------------------------------------------------------------------
  console.log(`3. two synthetic PMs and one unscoped control, real rows, rolled back`);
  await direct.query("savepoint s_employees");

  const PM_ALPHA_NAME = "Probe PM Alpha (pm-scope-probe.mjs)";
  const PM_BETA_NAME = "Probe PM Beta (pm-scope-probe.mjs)";

  const pmAlpha = await one(
    direct,
    `insert into employees (full_name, email, role_key, active)
     values ($1, 'probe-pm-alpha@example.invalid', 'project_manager', true)
     returning id, full_name`,
    [PM_ALPHA_NAME]
  );
  const pmBeta = await one(
    direct,
    `insert into employees (full_name, email, role_key, active)
     values ($1, 'probe-pm-beta@example.invalid', 'project_manager', true)
     returning id, full_name`,
    [PM_BETA_NAME]
  );
  const control = await one(
    direct,
    `insert into employees (full_name, email, role_key, active)
     values ('Probe Control (pm-scope-probe.mjs)', 'probe-control@example.invalid', 'staff', true)
     returning id, full_name`
  );
  check("two synthetic PMs and one control employee inserted", Boolean(pmAlpha?.id && pmBeta?.id && control?.id));

  const scopeRow = async (empId) =>
    rows(
      direct,
      `select match_column, match_type, match_value
         from employee_row_scope($1, 'client.records', 'maintenance_plans')`,
      [empId]
    );

  const alphaScope = await scopeRow(pmAlpha.id);
  check(
    "employee_row_scope(PM Alpha, client.records, maintenance_plans) reports exactly one rule, matching Alpha's own name",
    alphaScope.length === 1 && alphaScope[0].match_column === "pm_name" && alphaScope[0].match_value === PM_ALPHA_NAME,
    JSON.stringify(alphaScope)
  );

  const betaScope = await scopeRow(pmBeta.id);
  check(
    "employee_row_scope(PM Beta, …) reports exactly one rule, matching Beta's own name — DIFFERENT from Alpha's",
    betaScope.length === 1 && betaScope[0].match_value === PM_BETA_NAME,
    JSON.stringify(betaScope)
  );

  const controlScope = await scopeRow(control.id);
  check(
    "a role with no matching rule (staff) is unaffected: employee_row_scope reports NOTHING",
    controlScope.length === 0,
    JSON.stringify(controlScope)
  );

  // The super admin exemption — 0029's "holds everything by definition" carried
  // one level down. NOT tested by editing a real super admin's role_key:
  // 0055's guard_super_admin_role trigger refuses that exact transition
  // outright ("A super admin's role cannot be changed") — found by trying it,
  // not by reading the schema first, which is worth recording rather than
  // quietly working around. That trigger fires BEFORE UPDATE only, so a
  // synthetic employee inserted ALREADY holding both is_super_admin=true and
  // role_key='project_manager' proves the same exemption without touching any
  // real row or fighting a guard this migration should not weaken.
  await direct.query("savepoint s_superadmin");
  const synthSuperAdmin = await one(
    direct,
    `insert into employees (full_name, email, role_key, active, is_super_admin)
     values ('Probe Super Admin (pm-scope-probe.mjs)', 'probe-superadmin@example.invalid', 'project_manager', true, true)
     returning id, full_name`
  );
  const saScope = await scopeRow(synthSuperAdmin.id);
  check(
    `a super admin holding role_key='project_manager' is STILL never row-scoped (the exemption)`,
    saScope.length === 0,
    JSON.stringify(saScope)
  );
  await direct.query("rollback to savepoint s_superadmin");
  const goneSuperAdmin = await rows(direct, `select id from employees where id = $1`, [synthSuperAdmin.id]);
  check("the synthetic super admin is gone after rollback to savepoint", goneSuperAdmin.length === 0);
  console.log("");

  // -------------------------------------------------------------------------
  // 4. A client with two plans, one per PM (savepoint) — THE CORE PROOF
  // -------------------------------------------------------------------------
  console.log(`4. one client, two plans, one per PM — PM A cannot see PM B's plan`);
  await direct.query("savepoint s_data");

  const client = await one(
    direct,
    `insert into clients (name) values ('Probe Client (pm-scope-probe.mjs)') returning id`
  );
  const planAlpha = await one(
    direct,
    `insert into maintenance_plans (client_id, project_name, pm_name) values ($1, 'Alpha Project', $2) returning id, pm_name`,
    [client.id, PM_ALPHA_NAME]
  );
  const planBeta = await one(
    direct,
    `insert into maintenance_plans (client_id, project_name, pm_name) values ($1, 'Beta Project', $2) returning id, pm_name`,
    [client.id, PM_BETA_NAME]
  );
  check("one client and two maintenance_plans rows inserted, one plan per PM", Boolean(client?.id && planAlpha?.id && planBeta?.id));

  // The UNSCOPED shape — no ilike at all — is what every caller before this
  // item ran, and is exactly what client_360 still runs when no employeeId is
  // passed. Both plans, unconditionally.
  const unscoped = await rows(direct, `select id, pm_name from maintenance_plans where client_id = $1`, [client.id]);
  check("unscoped (today's shape, unchanged): both plans returned", unscoped.length === 2, `${unscoped.length} rows`);

  // THE SCOPED SHAPE — client_360's query PLUS the .ilike(match_column,
  // match_value) applyRowScope adds, reproduced literally rather than through
  // getClient360 (see the header for why getClient360 itself cannot be called
  // from this connection).
  const scopedFor = async (matchValue) =>
    rows(direct, `select id, pm_name from maintenance_plans where client_id = $1 and pm_name ilike $2`, [client.id, matchValue]);

  const alphaRows = await scopedFor(alphaScope[0].match_value);
  check(
    "PM Alpha's scoped query returns exactly Alpha's plan, not Beta's",
    alphaRows.length === 1 && alphaRows[0].pm_name === PM_ALPHA_NAME,
    `${alphaRows.length} row(s): ${alphaRows.map((r) => r.pm_name).join(", ")}`
  );

  const betaRows = await scopedFor(betaScope[0].match_value);
  check(
    "PM Beta's scoped query returns exactly Beta's plan, not Alpha's — the two PMs are genuinely isolated from each other",
    betaRows.length === 1 && betaRows[0].pm_name === PM_BETA_NAME,
    `${betaRows.length} row(s): ${betaRows.map((r) => r.pm_name).join(", ")}`
  );

  // ILIKE with no wildcard characters is a case-insensitive EXACT match, not a
  // substring — confirmed against real Postgres, not assumed from docs.
  const substringProbe = await rows(
    direct,
    `select id from maintenance_plans where client_id = $1 and pm_name ilike $2`,
    [client.id, "Alpha"]
  );
  check(
    "ILIKE with no wildcards does NOT substring-match — 'Alpha' alone matches neither full plan name",
    substringProbe.length === 0,
    `${substringProbe.length} row(s) — a substring match here would be a false-positive risk (e.g. 'Lance Lin' matching 'Lance Linus')`
  );

  await direct.query("rollback to savepoint s_data");
  const dataGone = await rows(direct, `select id from clients where id = $1`, [client.id]);
  check("the synthetic client and its plans are gone after rollback to savepoint", dataGone.length === 0);

  unexercised(
    "getClient360() itself, called live through PostgREST against this transaction's synthetic rows",
    "PostgREST runs on its own connection and cannot see this session's uncommitted writes — see the header. " +
      "The raw-SQL query above is byte-for-byte what applyRowScope adds to getClient360's own query; " +
      "evals/pm-row-scope.mjs proves getClient360 itself, unmodified, against mocked I/O instead."
  );
  console.log("");

  // -------------------------------------------------------------------------
  // 5. BEHAVIOUR-PRESERVING — every real active employee, live
  // -------------------------------------------------------------------------
  console.log(`5. behaviour-preserving over the real, live population`);
  // Excludes THIS SCRIPT's own synthetic PMs from section 3 — they are still
  // present on this connection (their savepoint was never rolled back, only
  // s_data and s_superadmin were) and are CORRECTLY scoped, being genuine
  // PMs by name. Filtering them out here is about this probe's own fixtures,
  // not a carve-out in the real rule.
  const active = await rows(
    direct,
    `select id, full_name, role_key from employees where active and email not like '%@example.invalid'`
  );
  let checkedCount = 0;
  let unexpectedlyScoped = 0;
  for (const e of active) {
    checkedCount++;
    const s = await scopeRow(e.id);
    if (s.length > 0) {
      unexpectedlyScoped++;
      if (unexpectedlyScoped <= 5) console.log(`  FAIL  ${e.full_name} (${e.role_key}) is unexpectedly row-scoped: ${JSON.stringify(s)}`);
    }
  }
  check(
    `all ${checkedCount} real active employees are UNSCOPED today (zero hold role_key='project_manager')`,
    unexpectedlyScoped === 0,
    unexpectedlyScoped ? `${unexpectedlyScoped} unexpectedly scoped` : "matches npm run pm-scope:measure"
  );
  console.log("");
} finally {
  await direct.query("rollback").catch(() => {});
  rolledBack = true;
}

// ---------------------------------------------------------------------------
// 6. The database is exactly as it was found — re-read through PostgREST
// ---------------------------------------------------------------------------
console.log(`6. nothing was written`);
{
  check("rollback executed", rolledBack);

  const { error: postErr } = await db.from("capability_row_scopes").select("id").limit(1);
  const tableNowExists = !postErr;
  check(
    "capability_row_scopes' existence is unchanged by this run (present iff it was already present)",
    tableNowExists === tablePreexisted,
    `preexisted=${tablePreexisted} now=${tableNowExists}`
  );

  const { data: leakedEmployees, error: empErr } = await db
    .from("employees")
    .select("id")
    .in("email", [
      "probe-pm-alpha@example.invalid",
      "probe-pm-beta@example.invalid",
      "probe-control@example.invalid",
      "probe-superadmin@example.invalid",
    ]);
  if (empErr) throw new Error(`employees: ${empErr.message}`);
  check("no synthetic PM/control employee row survived", (leakedEmployees ?? []).length === 0);

  const { data: leakedClients, error: cliErr } = await db
    .from("clients")
    .select("id")
    .eq("name", "Probe Client (pm-scope-probe.mjs)");
  if (cliErr) throw new Error(`clients: ${cliErr.message}`);
  check("no synthetic client row survived", (leakedClients ?? []).length === 0);

  void preData; // captured only for tablePreexisted's derivation above
}

console.log(`\n${failures === 0 ? "OK" : "FAILED"} — ${failures} failure(s), ${notExercised} not exercised\n`);

// CLOSE THE CONNECTION, THEN SET AN EXIT CODE — never `process.exit()` here.
// On Windows, calling process.exit() with the pooler's TLS socket still open
// aborts the process with a libuv assertion failure, printed AFTER every check
// has reported `pass`, which is the most confusing way available to report a
// clean run — CLAUDE.md records this exact trap from renewal-queue.mjs.
await direct.end();
process.exitCode = failures === 0 ? 0 : 1;
