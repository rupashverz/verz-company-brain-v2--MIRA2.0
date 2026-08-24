#!/usr/bin/env node
/**
 * 16.B.11 level 1 — prove the department ask-gate BITES, with a real,
 * constructed refusal, and prove it does NOT bite during the deploy window.
 *
 *   npm run department-gate:probe
 *
 * ── WHY A PROBE AND NOT ONLY AN EVAL ────────────────────────────────────────
 *
 * `department-gate-measure.mjs` says it plainly: today's 8 real
 * `employee_departments` members all ALSO reach mira via level 2, because
 * level 2 alone already grants mira to 121 of 126 people. There is no real
 * person today whose refusal this gate would cause — the seed is deliberately
 * behaviour-preserving. So this constructs the refusal that does not exist yet,
 * over a REAL employee, inside a transaction that is rolled back.
 *
 * ── IT WRITES NOTHING, AND POSTGRES ENFORCES THAT, NOT CARE ─────────────────
 *
 * Every statement runs inside ONE transaction that ends in ROLLBACK — the same
 * shape `retrieval-probe.mjs` and `probe-sources.mjs` use, for the same reason:
 * several sessions share this working tree, and an arm/observe/disarm pair
 * would leave a window in which a real person's capabilities differ from what
 * the console shows. An uncommitted transaction has no window.
 *
 * It APPLIES `0129_department_ask_gate.sql` inside that transaction, verbatim
 * — not a copy of its SQL — so the probe works before the migration is applied
 * and after it, and a syntax error or a failed self-check surfaces here rather
 * than at `supabase db push` time. Postgres DDL is transactional; the column,
 * the functions, the seeded rows and the grants all vanish on rollback.
 *
 * ── THE OTHER THING THIS PROBE EXISTS FOR: THE DEPLOY-WINDOW HAZARD ─────────
 *
 * `reaches_assistant` (0113) was safe to add because it arrived with
 * `resolve_access_context`'s FIRST version — a database without 0113 makes the
 * whole RPC call fail (42883/PGRST202), and `resolveIdentity()` already falls
 * back to `resolveIdentityLegacy` for exactly that error shape.
 * `reaches_department` (0129) is different in kind: it is a new KEY on a
 * function that already exists and already answers successfully. During the
 * gap between `supabase db push` and the matching deploy going live, the OLD
 * function keeps answering — just without this key — so a plain
 * `ctx.reaches_department !== true` would read `undefined !== true` as a
 * refusal and block every question naming an agent for the whole window.
 * Section 1 below proves the fix (`typeof ctx.reaches_department ===
 * "boolean"`, guarding the check) actually defers rather than refuses when the
 * key is absent — using TODAY'S live function, unmodified, before the
 * migration is applied at all.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
// The target assertion lives in ONE place: v2Client() exits 2 on anything that
// is not the v2 project ref.
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "..");
const REPO = path.resolve(WEB, "..", "..");
const MIGRATION = path.join(REPO, "supabase", "migrations", "0129_department_ask_gate.sql");

const env = loadEnvLocal();
const db = v2Client(env); // exits 2 if this is not v2
const REF = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split(".")[0];

// The REAL decision function, not a copy. A probe carrying its own
// reimplementation of the branch order would prove the copy correct and say
// nothing about lib/brain/access.ts — the readFixtureDates() failure.
const { resolveIdentityFromContext } = await import("../lib/brain/access.ts");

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
// probe-access-context.mjs, probe-sources.mjs and retrieval-probe.mjs each
// resolve it; the connection boilerplate is copied three times already in this
// tree, and a fourth copy of "how do I get a raw client" is not the rule this
// repo means by "one definition" — that rule is about permission logic.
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

console.log(`\ndepartment ask-gate (16.B.11 level 1)`);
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

const CHANNEL = "mira-lark";
const AGENT = "mira";

// Captured before anything runs, and compared in section 7: 0129 is now
// permanently applied (2026-08-24), so "department.maintenance exists" is no
// longer proof of a leak from this probe's own transaction — only a CHANGE
// in that fact, across this run, would be.
const { error: preCapErr, data: preCapData } = await db
  .from("capabilities")
  .select("key")
  .eq("key", "department.maintenance");
if (preCapErr) throw new Error(`capabilities: ${preCapErr.message}`);
const capabilityPreexisted = (preCapData ?? []).length > 0;

let rolledBack = false;
try {
  // -------------------------------------------------------------------------
  // 1. THE DEPLOY-WINDOW HAZARD — today's live function, unmodified
  // -------------------------------------------------------------------------
  console.log(`1. before 0129 is applied at all: does the new code refuse everyone?`);

  const [staffBefore] = await rows(
    direct,
    `select id, full_name, role_key from employees where active and role_key = 'staff' limit 1`
  );
  if (!staffBefore) {
    unexercised("the deploy-window hazard", "no active employee holds role_key = 'staff' to test with");
  } else {
    const ctxBefore = await one(
      direct,
      `select resolve_access_context($1, null, $2, $3) as ctx`,
      [null, AGENT, CHANNEL]
    );
    // Can't resolve by lark_open_id here without knowing it; email/open_id
    // shape does not matter to what this section tests — refit with the id
    // path instead, via the employee's own lark_open_id if present.
    const [full] = await rows(direct, `select lark_open_id, email from employees where id = $1`, [staffBefore.id]);
    const ctx = await one(
      direct,
      `select resolve_access_context($1, $2, $3, $4) as ctx`,
      [full.lark_open_id, full.lark_open_id ? null : full.email, AGENT, CHANNEL]
    );
    const beforeJsonb = ctx.ctx;
    // 0129 is now permanently applied (2026-08-24), so the live function DOES
    // carry the key today — observing that is a deploy confirmation now, not
    // a stand-in for "before 0129". The deploy-window case itself is
    // constructed directly, by deleting the key from a REAL response, so this
    // section keeps proving the code's own handling of absence regardless of
    // which side of a deploy the live database happens to sit on.
    check(
      "today's live resolve_access_context DOES carry reaches_department (0129 is live)",
      "reaches_department" in beforeJsonb,
      `keys: ${Object.keys(beforeJsonb).join(", ")}`
    );
    const withoutKey = { ...beforeJsonb };
    delete withoutKey.reaches_department;
    const identity = resolveIdentityFromContext(withoutKey, { assistantKey: AGENT });
    check(
      `the deploy-window case, constructed: ${staffBefore.full_name} (${staffBefore.role_key}) is not refused when the key is absent`,
      identity.allowed === true && identity.reason === undefined,
      `allowed=${identity.allowed} reason=${identity.reason ?? "-"}`
    );
  }
  console.log("");

  // -------------------------------------------------------------------------
  // 2. Apply 0129 inside a transaction that will be rolled back
  // -------------------------------------------------------------------------
  console.log(`2. applying 0129 inside a transaction that will be rolled back`);
  await direct.query("begin");
  await direct.query(readFileSync(MIGRATION, "utf8"));
  check(
    "supabase/migrations/0129_department_ask_gate.sql executes, including its own self-check do-block",
    true,
    "run verbatim, not a copy of its SQL"
  );

  // -------------------------------------------------------------------------
  // 3. Structural checks, independent of the migration's own self-check
  // -------------------------------------------------------------------------
  console.log(`\n3. structural checks`);

  const [{ proacl }] = await rows(
    direct,
    `select coalesce(proacl::text,'(default)') proacl from pg_proc where proname='employee_reaches_department'`
  );
  check(
    "employee_reaches_department: anon and authenticated cannot execute it",
    !/(^|,)anon=/.test(proacl) && !/(^|,)authenticated=/.test(proacl),
    proacl
  );

  const seeded = await rows(
    direct,
    `select role_key from role_capabilities where capability_key = 'department.maintenance' order by role_key`
  );
  const [{ n: nonSuspended }] = await rows(direct, `select count(*)::int n from roles where key <> 'suspended'`);
  check(
    `department.maintenance is granted to every non-suspended role (${nonSuspended})`,
    seeded.length === nonSuspended && !seeded.some((r) => r.role_key === "suspended"),
    seeded.map((r) => r.role_key).join(", ")
  );

  const [mira] = await rows(direct, `select key, department_key from assistants where key = 'mira'`);
  check("assistants.mira.department_key = 'maintenance'", mira?.department_key === "maintenance");

  const [{ n: nullDept }] = await rows(direct, `select count(*)::int n from assistants where department_key is null`);
  check("no assistant has a null department_key", nullDept === 0);

  // A new agent literally cannot be registered without declaring its
  // department — the same guarantee connections.scope's NOT NULL gives 0123.
  await direct.query("savepoint s_insert");
  let insertRefused = null;
  try {
    await direct.query(
      `insert into assistants (key, name, status) values ('probe_no_department', 'Probe', 'active')`
    );
  } catch (e) {
    insertRefused = String(e.message ?? e);
  }
  check(
    "registering a new agent with no department_key is refused by the schema, not by convention",
    insertRefused !== null && /null value in column "department_key"|violates not-null/i.test(insertRefused),
    insertRefused ?? "(insert succeeded, which is the defect)"
  );
  await direct.query("rollback to savepoint s_insert");
  console.log("");

  // -------------------------------------------------------------------------
  // 4. BEHAVIOUR-PRESERVING — nobody who reaches mira today loses it
  // -------------------------------------------------------------------------
  console.log(`4. behaviour-preserving on the day this lands`);
  const active = await rows(
    direct,
    `select id, full_name, role_key, is_super_admin, lark_open_id, email
       from employees where active order by full_name`
  );

  const resolveVia = async (p) => {
    const { ctx } = await one(
      direct,
      `select resolve_access_context($1, $2, $3, $4) as ctx`,
      [p.lark_open_id ?? null, p.lark_open_id ? null : p.email ?? null, AGENT, CHANNEL]
    );
    return resolveIdentityFromContext(ctx, { assistantKey: AGENT });
  };

  let checkedCount = 0;
  let regressions = 0;
  const roleAssistantRows = await rows(direct, `select role_key from role_assistants where assistant_key = 'mira'`);
  const rolesReachingMiraViaLevel2 = new Set(roleAssistantRows.map((r) => r.role_key));
  for (const p of active) {
    if (!p.lark_open_id && !p.email) continue;
    const reachedBefore = p.is_super_admin || rolesReachingMiraViaLevel2.has(p.role_key);
    if (!reachedBefore) continue; // only the population level 2 already grants
    checkedCount++;
    const identity = await resolveVia(p);
    if (!identity.allowed) {
      regressions++;
      if (regressions <= 5) console.log(`  FAIL  ${p.full_name} (${p.role_key}) — now refused: ${identity.reason}`);
    }
  }
  check(
    `all ${checkedCount} active people who reach mira via level 2 today are still allowed`,
    regressions === 0,
    regressions ? `${regressions} regressed` : ""
  );
  console.log("");

  // -------------------------------------------------------------------------
  // 5. THE REFUSAL — a real employee_departments MEMBER, denied ask-permission
  // -------------------------------------------------------------------------
  //
  // This is the exact decoupling the item names: "being in a department is
  // not the same as being allowed to ask it anything". The person stays a
  // real row-visibility member — employee_departments and
  // department_row_visible() are untouched — while being refused at the NEW
  // ask-gate via the same per-person mechanism the console already offers for
  // every other capability (employee_adjustments, effect='deny').
  console.log(`5. a real department MEMBER, denied ask-permission (constructed, real row)`);

  const [member] = await rows(
    direct,
    `select e.id, e.full_name, e.role_key, e.lark_open_id, e.email
       from employees e
       join employee_departments ed on ed.employee_id = e.id
      where e.active and ed.department_key = 'maintenance'
      order by e.full_name limit 1`
  );
  if (!member) {
    unexercised("a denied real department member", "no active employee_departments row exists");
  } else {
    const beforeIdentity = await resolveVia(member);
    check(
      `${member.full_name} reaches mira before the deny`,
      beforeIdentity.allowed === true,
      `allowed=${beforeIdentity.allowed} reason=${beforeIdentity.reason ?? "-"}`
    );

    await direct.query("savepoint s_deny");
    await direct.query(
      `insert into employee_adjustments (employee_id, capability_key, effect, reason)
       values ($1, 'department.maintenance', 'deny', 'department-gate-probe.mjs constructed case')`,
      [member.id]
    );

    const afterIdentity = await resolveVia(member);
    check(
      `${member.full_name} is now refused, reason department_not_permitted`,
      afterIdentity.allowed === false && afterIdentity.reason === "department_not_permitted",
      `allowed=${afterIdentity.allowed} reason=${afterIdentity.reason ?? "-"}`
    );

    // Row-visibility is untouched — the whole point being demonstrated.
    const stillVisible = await one(direct, `select public.department_row_visible($1, 'maintenance', null) as v`, [
      member.id,
    ]);
    check(
      `…and ${member.full_name} is STILL a row-visibility member of maintenance — the two are genuinely independent`,
      stillVisible.v === true
    );

    // A different real department member, untouched by the deny, is unaffected.
    const [other] = await rows(
      direct,
      `select e.id, e.full_name from employees e
         join employee_departments ed on ed.employee_id = e.id
        where e.active and ed.department_key = 'maintenance' and e.id <> $1
        order by e.full_name limit 1`,
      [member.id]
    );
    if (other) {
      const otherIdentity = await resolveVia(other);
      check(
        `a different department member, ${other.full_name}, is unaffected by the deny`,
        otherIdentity.allowed === true
      );
    } else {
      unexercised("an unaffected sibling department member", "only one active employee_departments row exists");
    }

    await direct.query("rollback to savepoint s_deny");
    const restored = await resolveVia(member);
    check(`the deny is gone after rollback to savepoint — ${member.full_name} reaches mira again`, restored.allowed === true);
  }
  console.log("");

  // -------------------------------------------------------------------------
  // 6. ORDERING — suspended still wins over department_not_permitted
  // -------------------------------------------------------------------------
  console.log(`6. a suspended person is told SUSPENDED, not "you may not ask Maintenance"`);
  const [suspended] = await rows(
    direct,
    `select id, full_name, lark_open_id, email from employees where active and role_key = 'suspended' limit 1`
  );
  if (!suspended) {
    unexercised("the suspended-wins-over-department ordering", "no active employee holds role_key = 'suspended'");
  } else {
    const identity = await resolveVia(suspended);
    check(
      `${suspended.full_name} (suspended) is refused as suspended, not department_not_permitted`,
      identity.allowed === false && identity.reason === "suspended",
      `allowed=${identity.allowed} reason=${identity.reason ?? "-"}`
    );
  }
  console.log("");
} finally {
  await direct.query("rollback").catch(() => {});
  rolledBack = true;
}

// ---------------------------------------------------------------------------
// 7. The database is exactly as it was found — re-read through PostgREST
// ---------------------------------------------------------------------------
console.log(`7. nothing was written`);
{
  const { error: capErr, data: capData } = await db.from("capabilities").select("key").eq("key", "department.maintenance");
  if (capErr) throw new Error(`capabilities: ${capErr.message}`);
  check("rollback executed", rolledBack);
  check(
    "department.maintenance's existence is unchanged by this run (present iff it was already present)",
    (capData ?? []).length > 0 === capabilityPreexisted,
    `preexisted=${capabilityPreexisted} now=${(capData ?? []).length > 0}`
  );

  const { error: asstErr, data: asstData } = await db.from("assistants").select("key").eq("key", "probe_no_department");
  if (asstErr) throw new Error(`assistants: ${asstErr.message}`);
  check("no probe assistant row survived", (asstData ?? []).length === 0);
}

console.log(`\n${failures === 0 ? "OK" : "FAILED"} — ${failures} failure(s), ${notExercised} not exercised\n`);

// CLOSE THE CONNECTION, THEN SET AN EXIT CODE — never `process.exit()` here.
// On Windows, calling process.exit() with the pooler's TLS socket still open
// aborts the process with a libuv assertion failure, printed AFTER every check
// has reported `pass`, which is the most confusing way available to report a
// clean run — CLAUDE.md records this exact trap from renewal-queue.mjs.
await direct.end();
process.exitCode = failures === 0 ? 0 : 1;
