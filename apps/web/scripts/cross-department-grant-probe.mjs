#!/usr/bin/env node
/**
 * 16.F.7 — prove the cross-department GRANT bites, and that its use is
 * LOGGED, with a real, constructed scenario over real employees.
 *
 *   npm run cross-department-grant:probe
 *
 * ── WHY A PROBE AND NOT ONLY AN EVAL ────────────────────────────────────────
 *
 * Measured live 2026-08-25: exactly one department exists ('maintenance'),
 * so there is no real Sales-into-Maintenance question to observe today, the
 * same absence `department-gate-probe.mjs` already documented for 16.B.11's
 * ask-gate. Worse for THIS item specifically: zero `knowledge_documents` rows
 * are currently both department-owned AND unpublished — every real row a
 * department-scoped source has ever produced has since been published
 * company-wide. So there is not even a REAL row today whose visibility the
 * grant this migration adds would change for anyone. Both the grant and the
 * row it would reveal are constructed here, inside a transaction that is
 * rolled back — the same discipline `mistakes-probe.mjs` used the
 * immediately preceding wave to prove a view's shape against real rows
 * without leaving anything behind.
 *
 * ── IT WRITES NOTHING, AND POSTGRES ENFORCES THAT, NOT CARE ─────────────────
 *
 * Every statement runs inside ONE transaction that ends in ROLLBACK — the
 * same shape `department-gate-probe.mjs`, `retrieval-probe.mjs` and
 * `probe-sources.mjs` use, for the same reason: several sessions share this
 * working tree, and an arm/observe/disarm pair would leave a window in which
 * a real person's capabilities differ from what the console shows. An
 * uncommitted transaction has no window.
 *
 * It APPLIES `0146_cross_department_grants.sql` inside that transaction,
 * verbatim — not a copy of its SQL — so the probe works before the migration
 * is applied (today) and after it, and a syntax error or a failed self-check
 * surfaces here rather than at `supabase db push` time. Postgres DDL is
 * transactional; the capability row, the three functions and their grants
 * all vanish on rollback.
 *
 * ── WHAT "GRANTED AND LOGGED" MEANS HERE, END TO END ────────────────────────
 *
 *   1. A real, active, non-super-admin employee who is NOT a member of
 *      `employee_departments` for 'maintenance' — 117 of 125 candidates
 *      measured live, so this is not a hard population to find.
 *   2. BEFORE any grant: department_row_visible() is false for them, and a
 *      constructed unpublished maintenance-owned knowledge_documents row is
 *      invisible to search_knowledge() when asked on their behalf.
 *   3. GRANT: one `employee_adjustments` row, `department.read.maintenance`,
 *      effect='grant' — the console's EXISTING grant/deny mechanism, no new
 *      table.
 *   4. AFTER: department_row_visible() is true, employee_department_keys()
 *      includes 'maintenance', employee_cross_department_grants() names it
 *      as the reason, and search_knowledge() now returns the row — proving
 *      the grant composes with the REAL retrieval path (0126), not a copy of
 *      it.
 *   5. LOGGED: log_cross_department_access() is called and a real
 *      `audit_logs` row appears, written through `admin_record_audit()`
 *      (0076) — not a second insert path.
 *   6. DENY wins: flipping the SAME capability to effect='deny' (the
 *      resolver's own documented contract, `employee_capabilities()`, 0029)
 *      revokes the grant's effect immediately, proving this capability
 *      obeys "deny always wins" rather than merely being described that way.
 *   7. A control employee who was never granted anything stays refused
 *      throughout — guards against a vacuous pass (CP8's own caution: an
 *      empty-row check that never had a chance to fail is not a check).
 *
 * ── THE HONEST LIMIT, NAMED RATHER THAN SILENTLY LEFT ───────────────────────
 *
 * This proves the MECHANISM against the real database and the real
 * search_knowledge() function. It does NOT prove anything about MIRA's live
 * answering path, because nothing on that path passes an employee id into
 * search_knowledge() today — 0126 and 16.B.14.8 already named that gap and
 * this item inherits it rather than closing it. See 0146's own header.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
// The target assertion lives in ONE place: v2Client() exits 2 on anything
// that is not the v2 project ref.
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "..");
const REPO = path.resolve(WEB, "..", "..");
const MIGRATION = path.join(REPO, "supabase", "migrations", "0146_cross_department_grants.sql");

const env = loadEnvLocal();
const db = v2Client(env); // exits 2 if this is not v2
const REF = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split(".")[0];

// The REAL decision logic, not a copy — the one pure function this item adds.
// getCrossDepartmentGrants/logCrossDepartmentAccess make their own Supabase
// (PostgREST) calls and cannot see this probe's uncommitted transaction, so
// they are exercised via raw SQL below instead, the same reason
// department-gate-probe.mjs calls resolve_access_context by hand rather than
// through resolveIdentity().
const { isCrossDepartmentGrantAccess } = await import("../lib/brain/department-grants.ts");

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

// ---------------------------------------------------------------------------
// A direct Postgres client. `pg` is not a dependency of apps/web and must not
// become one — the web app talks PostgREST and nothing else. Resolved the way
// probe-access-context.mjs, probe-sources.mjs, retrieval-probe.mjs and
// department-gate-probe.mjs each resolve it; the connection boilerplate is
// copied enough times already in this tree that a fourth or fifth copy of
// "how do I get a raw client" is not the rule this repo means by "one
// definition" — that rule is about permission logic, not plumbing.
// ---------------------------------------------------------------------------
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

console.log(`\ncross-department grant (16.F.7)`);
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

// Captured before anything runs, and compared at the end — mirrors
// department-gate-probe.mjs section 7 exactly.
const { error: preCapErr, data: preCapData } = await db
  .from("capabilities")
  .select("key")
  .eq("key", "department.read.maintenance");
if (preCapErr) throw new Error(`capabilities: ${preCapErr.message}`);
const capabilityPreexisted = (preCapData ?? []).length > 0;

let rolledBack = false;
try {
  // -------------------------------------------------------------------------
  // 0. The pure function first — no database involved
  // -------------------------------------------------------------------------
  console.log(`0. isCrossDepartmentGrantAccess() truth table (pure, no DB)`);
  check("no department_key -> never a crossing", isCrossDepartmentGrantAccess(null, null, new Set(["maintenance"])) === false);
  check(
    "published (shared_at set) -> never a crossing, even with the grant",
    isCrossDepartmentGrantAccess("maintenance", "2026-01-01T00:00:00Z", new Set(["maintenance"])) === false
  );
  check(
    "unpublished + owned by a department NOT in the grant set -> not a crossing (membership case, or no access at all)",
    isCrossDepartmentGrantAccess("maintenance", null, new Set()) === false
  );
  check(
    "unpublished + owned by a department IN the grant set -> a crossing",
    isCrossDepartmentGrantAccess("maintenance", null, new Set(["maintenance"])) === true
  );
  console.log("");

  // -------------------------------------------------------------------------
  // 1. Apply 0146 inside a transaction that will be rolled back
  // -------------------------------------------------------------------------
  console.log(`1. applying 0146 inside a transaction that will be rolled back`);
  await direct.query("begin");
  await direct.query(readFileSync(MIGRATION, "utf8"));
  check(
    "supabase/migrations/0146_cross_department_grants.sql executes, including its own self-check do-block",
    true,
    "run verbatim, not a copy of its SQL"
  );
  console.log("");

  // -------------------------------------------------------------------------
  // 2. Structural checks, independent of the migration's own self-check
  // -------------------------------------------------------------------------
  console.log(`2. structural checks`);

  const seeded = await rows(
    direct,
    `select role_key from role_capabilities where capability_key = 'department.read.maintenance'`
  );
  check("department.read.maintenance is granted to ZERO roles by default", seeded.length === 0, `${seeded.length} row(s)`);

  for (const fn of [
    "employee_department_keys",
    "employee_cross_department_grants",
    "log_cross_department_access",
  ]) {
    const [{ proacl }] = await rows(direct, `select coalesce(proacl::text,'(default)') proacl from pg_proc where proname=$1`, [
      fn,
    ]);
    check(`${fn}: anon and authenticated cannot execute it`, !/(^|,)anon=/.test(proacl) && !/(^|,)authenticated=/.test(proacl), proacl);
  }
  console.log("");

  // -------------------------------------------------------------------------
  // 3. Cast: a real outsider, a real control, and a constructed unpublished
  //    maintenance-owned document
  // -------------------------------------------------------------------------
  console.log(`3. casting real employees and constructing the row nothing real provides today`);

  const [outsider, control] = await rows(
    direct,
    `select e.id, e.full_name, e.role_key
       from employees e
      where e.active and not e.is_super_admin and e.role_key <> 'suspended'
        and not exists (
          select 1 from employee_departments ed
           where ed.employee_id = e.id and ed.department_key = 'maintenance'
        )
      order by e.full_name
      limit 2`
  );
  if (!outsider || !control) {
    unexercised(
      "the whole scenario",
      `fewer than 2 active, non-suspended, non-super-admin employees outside employee_departments exist (found ${
        [outsider, control].filter(Boolean).length
      })`
    );
  } else {
    check(`outsider cast: ${outsider.full_name} (${outsider.role_key}), not a maintenance member`, true);
    check(`control cast: ${control.full_name} (${control.role_key}), not a maintenance member, never granted`, true);

    const probeTitle = "PROBE cross-department-grant-probe.mjs (rolled back, never committed)";
    const [doc] = await rows(
      direct,
      `insert into knowledge_documents (doc_type, title, content, source, department_key, shared_at)
       values ('sop', $1, 'zzcrossdeptprobezz unpublished maintenance-owned content for 16.F.7 proof', 'manual', 'maintenance', null)
       returning id`,
      [probeTitle]
    );
    check("constructed doc inserted: department_key='maintenance', shared_at=null (unpublished)", Boolean(doc?.id));

    // ---------------------------------------------------------------------
    // 4. BEFORE any grant
    // ---------------------------------------------------------------------
    console.log(`\n4. before any grant`);
    const visBefore = await one(direct, `select department_row_visible($1, 'maintenance', null) as v`, [outsider.id]);
    check(`department_row_visible(outsider, 'maintenance', null) = false`, visBefore.v === false);

    const grantsBefore = await rows(direct, `select department_key from employee_cross_department_grants($1)`, [
      outsider.id,
    ]);
    check("employee_cross_department_grants(outsider) is empty", grantsBefore.length === 0, `${grantsBefore.length} row(s)`);

    const hitsBefore = await rows(direct, `select document_id from search_knowledge('zzcrossdeptprobezz', 5, $1)`, [
      outsider.id,
    ]);
    check(
      "search_knowledge(..., p_employee_id=outsider) does NOT return the constructed doc before the grant",
      !hitsBefore.some((h) => h.document_id === doc.id)
    );

    // ---------------------------------------------------------------------
    // 5. THE GRANT — one employee_adjustments row, the console's own
    //    mechanism, no new table
    // ---------------------------------------------------------------------
    console.log(`\n5. the grant — one employee_adjustments row`);
    await direct.query("savepoint s_grant");
    await direct.query(
      `insert into employee_adjustments (employee_id, capability_key, effect, reason)
       values ($1, 'department.read.maintenance', 'grant', 'cross-department-grant-probe.mjs constructed case')`,
      [outsider.id]
    );

    const visAfter = await one(direct, `select department_row_visible($1, 'maintenance', null) as v`, [outsider.id]);
    check("department_row_visible(outsider, 'maintenance', null) = true, after the grant", visAfter.v === true);

    const deptKeysAfter = await rows(direct, `select department_key from employee_department_keys($1)`, [outsider.id]);
    check(
      "employee_department_keys(outsider) now includes 'maintenance'",
      deptKeysAfter.some((r) => r.department_key === "maintenance")
    );

    const grantsAfter = await rows(direct, `select department_key from employee_cross_department_grants($1)`, [
      outsider.id,
    ]);
    check(
      "employee_cross_department_grants(outsider) = {'maintenance'} — the grant-only set names the reason",
      grantsAfter.length === 1 && grantsAfter[0].department_key === "maintenance",
      JSON.stringify(grantsAfter)
    );

    const hitsAfter = await rows(direct, `select document_id from search_knowledge('zzcrossdeptprobezz', 5, $1)`, [
      outsider.id,
    ]);
    check(
      "search_knowledge(..., p_employee_id=outsider) NOW returns the constructed doc — composes with the REAL retrieval path (0126), not a copy of it",
      hitsAfter.some((h) => h.document_id === doc.id)
    );

    // ---------------------------------------------------------------------
    // 6. LOGGED — a real audit_logs row, through admin_record_audit()
    // ---------------------------------------------------------------------
    console.log(`\n6. logged — a real audit_logs row`);
    const logged = await one(
      direct,
      `select log_cross_department_access($1, 'maintenance', 'knowledge_documents', $2, 'probe-channel') as id`,
      [outsider.id, doc.id]
    );
    check("log_cross_department_access() returns an id", Boolean(logged.id));

    const [auditRow] = await rows(direct, `select * from audit_logs where id = $1`, [logged.id]);
    check("the audit_logs row exists", Boolean(auditRow));
    check("actor_type = 'employee'", auditRow?.actor_type === "employee");
    check("actor_id = the outsider's employee id", auditRow?.actor_id === outsider.id);
    check("entity_table = 'knowledge_documents'", auditRow?.entity_table === "knowledge_documents");
    check("entity_id = the constructed document's id", auditRow?.entity_id === doc.id);
    check("action = 'cross_department_access'", auditRow?.action === "cross_department_access");
    check("before and after are both null — this is a read, nothing mutated", auditRow?.before === null && auditRow?.after === null);
    check(
      "metadata.department_key = 'maintenance'",
      auditRow?.metadata?.department_key === "maintenance",
      JSON.stringify(auditRow?.metadata)
    );

    // ---------------------------------------------------------------------
    // 7. DENY WINS — the resolver's own contract, not re-implemented here
    // ---------------------------------------------------------------------
    console.log(`\n7. deny wins (employee_capabilities()'s own contract, 0029 — exercised, not assumed)`);
    await direct.query("savepoint s_deny");
    await direct.query(
      `delete from employee_adjustments where employee_id = $1 and capability_key = 'department.read.maintenance'`,
      [outsider.id]
    );
    await direct.query(
      `insert into employee_adjustments (employee_id, capability_key, effect, reason)
       values ($1, 'department.read.maintenance', 'deny', 'cross-department-grant-probe.mjs deny case')`,
      [outsider.id]
    );

    const visDenied = await one(direct, `select department_row_visible($1, 'maintenance', null) as v`, [outsider.id]);
    check("department_row_visible(outsider, 'maintenance', null) = false again, once denied", visDenied.v === false);

    const grantsDenied = await rows(direct, `select department_key from employee_cross_department_grants($1)`, [
      outsider.id,
    ]);
    check("employee_cross_department_grants(outsider) is empty again, once denied", grantsDenied.length === 0);

    await direct.query("rollback to savepoint s_deny");
    console.log("");

    // ---------------------------------------------------------------------
    // 8. CONTROL — never granted, refused throughout (guards a vacuous pass)
    // ---------------------------------------------------------------------
    console.log(`8. control: ${control.full_name}, never granted anything, refused throughout`);
    const controlVis = await one(direct, `select department_row_visible($1, 'maintenance', null) as v`, [control.id]);
    check(`department_row_visible(control, 'maintenance', null) = false`, controlVis.v === false);
    const controlHits = await rows(direct, `select document_id from search_knowledge('zzcrossdeptprobezz', 5, $1)`, [
      control.id,
    ]);
    check("search_knowledge(..., p_employee_id=control) never returns the constructed doc", !controlHits.some((h) => h.document_id === doc.id));

    await direct.query("rollback to savepoint s_grant");
    const restored = await one(direct, `select department_row_visible($1, 'maintenance', null) as v`, [outsider.id]);
    check("after rollback to savepoint, outsider is back to false — nothing about this scenario persists mid-run", restored.v === false);
  }
} finally {
  await direct.query("rollback").catch(() => {});
  rolledBack = true;
}

// ---------------------------------------------------------------------------
// 9. The database is exactly as it was found — re-read through PostgREST
// ---------------------------------------------------------------------------
console.log(`\n9. nothing was written`);
{
  const { error: capErr, data: capData } = await db
    .from("capabilities")
    .select("key")
    .eq("key", "department.read.maintenance");
  if (capErr) throw new Error(`capabilities: ${capErr.message}`);
  check("rollback executed", rolledBack);
  check(
    "department.read.maintenance's existence is unchanged by this run (present iff it was already present)",
    (capData ?? []).length > 0 === capabilityPreexisted,
    `preexisted=${capabilityPreexisted} now=${(capData ?? []).length > 0}`
  );

  const { error: docErr, data: docData } = await db
    .from("knowledge_documents")
    .select("id")
    .ilike("title", "PROBE cross-department-grant-probe.mjs%");
  if (docErr) throw new Error(`knowledge_documents: ${docErr.message}`);
  check("no probe document survived", (docData ?? []).length === 0);

  const { error: auditErr, data: auditData } = await db
    .from("audit_logs")
    .select("id")
    .eq("action", "cross_department_access")
    .contains("metadata", { channel_key: "probe-channel" });
  if (auditErr) throw new Error(`audit_logs: ${auditErr.message}`);
  check("no probe audit_logs row survived", (auditData ?? []).length === 0);
}

console.log(`\n${failures === 0 ? "OK" : "FAILED"} — ${failures} failure(s), ${notExercised} not exercised\n`);

// CLOSE THE CONNECTION, THEN SET AN EXIT CODE — never `process.exit()` here.
// On Windows, calling process.exit() with the pooler's TLS socket still open
// aborts the process with a libuv assertion failure, printed AFTER every
// check has reported `pass`, which is the most confusing way available to
// report a clean run — CLAUDE.md records this exact trap from
// renewal-queue.mjs, and department-gate-probe.mjs already builds around it.
await direct.end();
process.exitCode = failures === 0 ? 0 : 1;
