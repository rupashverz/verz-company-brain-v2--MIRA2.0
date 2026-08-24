#!/usr/bin/env node
/**
 * §16.B.3 — prove the action risk-tier gate BITES, with a real, constructed
 * ACT-tier and HIGH-RISK-tier action, and prove a READ/RECOMMEND-tier action
 * passes through unaffected.
 *
 *   npm run action-risk-tiers:probe
 *
 * ── WHY A PROBE AND NOT ONLY AN EVAL ────────────────────────────────────────
 *
 * Measured live below: `ai_actions` has 0 rows. There is no real medium- or
 * high-risk action anywhere in this codebase for this gate to have refused —
 * the same position 16.B.11's department-gate-probe.mjs was in ("there is no
 * real person today whose refusal this gate would cause") and 16.B.13's
 * agent-links-probe.mjs was in ("there is no real second agent yet"). So this
 * constructs the subject that does not exist yet, over the REAL policy row,
 * inside a transaction that is rolled back.
 *
 * ── IT WRITES NOTHING, AND POSTGRES ENFORCES THAT, NOT CARE ─────────────────
 *
 * Every statement runs inside ONE transaction that ends in ROLLBACK — the
 * same shape department-gate-probe.mjs and agent-links-probe.mjs use, for the
 * same reason: several sessions share this working tree (wave 11 is three
 * concurrent lanes), and an arm/observe/disarm pair would leave a window in
 * which the real `policies` table differs from what the console shows. An
 * uncommitted transaction has no such window.
 *
 * It APPLIES `0135_action_risk_tiers.sql` inside that transaction, verbatim —
 * not a copy of its SQL — so this probe works whether 0135 has already been
 * pushed to this database or not (its own DDL is drop-if-exists/re-add and its
 * seed is on-conflict-do-nothing, so re-applying it is safe either way), and a
 * syntax error or a failed self-check surfaces here rather than at
 * `supabase db push` time.
 *
 * ── WHY THE DECISION IS REACHED THROUGH evaluateActionRiskPolicies, NOT
 *    checkActionRiskPolicies ──────────────────────────────────────────────
 *
 * checkActionRiskPolicies (the I/O half) talks to `policies` through a
 * PostgREST client, which cannot see this probe's UNCOMMITTED transaction at
 * all — the identical constraint department-gate-probe.mjs documents for
 * `resolveIdentity` and agent-links-probe.mjs documents for `resolveAgentCall`.
 * So this probe fetches the active `ai_action` policy rows via raw SQL on the
 * SAME transaction and feeds them through the REAL pure function,
 * `evaluateActionRiskPolicies` — imported, never copied. A probe carrying its
 * own reimplementation of "which tier needs approval" would prove the copy
 * correct and say nothing about lib/brain/policy.ts.
 *
 * ── WHAT THIS DOES NOT PROVE ─────────────────────────────────────────────────
 *
 * checkActionRiskPolicies's own PostgREST round trip (the I/O half) is
 * exercised only against MOCKED responses, in evals/action-risk-tiers.mjs
 * section 2 — this probe cannot reach it without committing something, which
 * it exists specifically not to do. And there is still no live call site
 * anywhere in this codebase that would invoke either function on a real
 * request — see policy.ts's §16.B.3 header for exactly why, and where the
 * real call site will eventually be.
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
const MIGRATION = path.join(REPO, "supabase", "migrations", "0135_action_risk_tiers.sql");

const env = loadEnvLocal();
const db = v2Client(env); // exits 2 if this is not v2
const REF = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split(".")[0];

// The REAL decision function, not a copy.
const { evaluateActionRiskPolicies } = await import("../lib/brain/policy.ts");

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
// become one — the web app talks PostgREST and nothing else. Resolved the
// same way department-gate-probe.mjs, agent-links-probe.mjs, probe-sources.mjs
// and retrieval-probe.mjs each already resolve it — copied boilerplate on
// purpose; this repo's own rule about "one definition" is about permission
// LOGIC, not this connection plumbing.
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

console.log(`\naction risk-tier gate (16.B.3)`);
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

// Captured before anything runs, via the SAME raw connection, outside any
// transaction — the baseline this probe's final section compares itself
// against, whichever side of `supabase db push` the live database happens to
// sit on.
const beforeScope = await one(
  direct,
  `select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'policies_scope_check' and conrelid = 'policies'::regclass`
);
const alreadyLive = Boolean(beforeScope?.def?.includes("ai_action"));
console.log(`0135 already applied to this database: ${alreadyLive}`);
console.log(`  policies_scope_check today: ${beforeScope?.def ?? "(missing)"}\n`);

let rolledBack = false;
try {
  // -------------------------------------------------------------------------
  // 1. Apply 0135 inside a transaction that will be rolled back
  // -------------------------------------------------------------------------
  console.log(`1. applying 0135 inside a transaction that will be rolled back`);
  await direct.query("begin");
  await direct.query(readFileSync(MIGRATION, "utf8"));
  check(
    "supabase/migrations/0135_action_risk_tiers.sql executes, including its own self-check do-block",
    true,
    "run verbatim, not a copy of its SQL — safe to re-apply whether or not it was already live (drop-if-exists/re-add, on-conflict-do-nothing)"
  );
  console.log("");

  // -------------------------------------------------------------------------
  // 2. Structural checks, independent of the migration's own self-check
  // -------------------------------------------------------------------------
  console.log(`2. structural checks`);

  const scopeDef = await one(
    direct,
    `select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'policies_scope_check' and conrelid = 'policies'::regclass`
  );
  check(
    "policies_scope_check now accepts both tool_call and ai_action",
    scopeDef?.def?.includes("tool_call") && scopeDef?.def?.includes("ai_action"),
    scopeDef?.def
  );

  const condDef = await one(
    direct,
    `select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'policies_condition_type_check' and conrelid = 'policies'::regclass`
  );
  check(
    "policies_condition_type_check now accepts both tool_not_in_allowed_set and risk_tier_requires_approval",
    condDef?.def?.includes("tool_not_in_allowed_set") && condDef?.def?.includes("risk_tier_requires_approval"),
    condDef?.def
  );

  const tierDef = await one(
    direct,
    `select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'ai_actions_risk_tier_check' and conrelid = 'ai_actions'::regclass`
  );
  check(
    "ai_actions_risk_tier_check exists and names exactly low/medium/high",
    tierDef?.def?.includes("low") && tierDef?.def?.includes("medium") && tierDef?.def?.includes("high"),
    tierDef?.def
  );

  const seeded = await one(direct, `select * from policies where policy_key = 'medium_high_risk_actions_require_approval'`);
  check(
    "the seeded ai_action row exists, shaped as policy.ts expects",
    seeded?.scope === "ai_action" && seeded?.condition_type === "risk_tier_requires_approval" && seeded?.action === "require_approval" && seeded?.active === true,
    JSON.stringify(seeded)
  );

  // The schema itself refuses a risk_tier outside the vocabulary — not a
  // convention some future caller has to remember. Same shape
  // department-gate-probe.mjs uses to prove assistants.department_key is
  // NOT NULL by the schema, not by review discipline.
  await direct.query("savepoint s_bad_tier");
  let badTierRefused = null;
  try {
    await direct.query(`insert into ai_actions (action_type, risk_tier) values ('probe_bad_tier', 'critical')`);
  } catch (e) {
    badTierRefused = String(e.message ?? e);
  }
  check(
    "inserting an ai_actions row with risk_tier='critical' is refused by the schema, not by convention",
    badTierRefused !== null && /ai_actions_risk_tier_check/i.test(badTierRefused),
    badTierRefused ?? "(insert succeeded, which is the defect)"
  );
  await direct.query("rollback to savepoint s_bad_tier");
  console.log("");

  // -------------------------------------------------------------------------
  // 3. THE CORE PROOF — a constructed medium/high-risk action, gated; a
  //    constructed low-risk (READ/RECOMMEND-tier) action, unaffected
  // -------------------------------------------------------------------------
  console.log(`3. the real seeded row, the real reader, constructed subjects`);

  const activeAiActionPolicies = await rows(
    direct,
    `select policy_key, scope, condition_type, condition, action, reason, active from policies where scope = 'ai_action' and active`
  );
  check("exactly one active ai_action policy row, read via this transaction's own connection", activeAiActionPolicies.length === 1, `${activeAiActionPolicies.length} found`);

  const highPending = evaluateActionRiskPolicies(activeAiActionPolicies, { riskTier: "high", status: "pending" });
  check(
    "HIGH-RISK, no approval: gated (require_approval)",
    highPending.verdict === "require_approval" && highPending.policyKey === "medium_high_risk_actions_require_approval",
    JSON.stringify(highPending)
  );

  const mediumNoStatus = evaluateActionRiskPolicies(activeAiActionPolicies, { riskTier: "medium" });
  check(
    "ACT-tier (medium), no status at all: gated the same way",
    mediumNoStatus.verdict === "require_approval",
    JSON.stringify(mediumNoStatus)
  );

  const highApproved = evaluateActionRiskPolicies(activeAiActionPolicies, { riskTier: "high", status: "approved" });
  check(
    "the SAME HIGH-RISK action, status=approved: cleared — approval un-gates it, tier alone never permanently blocks it",
    highApproved.verdict === "allow",
    JSON.stringify(highApproved)
  );

  const lowPending = evaluateActionRiskPolicies(activeAiActionPolicies, { riskTier: "low", status: "pending" });
  check(
    "READ/RECOMMEND-tier (low) action passes through UNAFFECTED, even with no approval",
    lowPending.verdict === "allow",
    JSON.stringify(lowPending)
  );
  console.log("");

  // -------------------------------------------------------------------------
  // 4. A REAL ai_actions ROW, inserted and gated end to end
  // -------------------------------------------------------------------------
  console.log(`4. a real ai_actions row (constructed, real employee, real FK), gated end to end`);

  const [approver] = await rows(direct, `select id, full_name from employees where active order by full_name limit 1`);
  if (!approver) {
    unexercised("a real ai_actions row with a real approver", "no active employee exists to reference");
  } else {
    await direct.query("savepoint s_action");
    const inserted = await one(
      direct,
      `insert into ai_actions (action_type, risk_tier, requires_approval, status)
       values ('probe_restart_service', 'high', true, 'pending')
       returning id, risk_tier, status, approved_by_employee_id`
    );
    check("a high-risk ai_actions row inserts cleanly (risk_tier passes the new CHECK constraint)", Boolean(inserted?.id), JSON.stringify(inserted));

    const pendingDecision = evaluateActionRiskPolicies(activeAiActionPolicies, { riskTier: inserted.risk_tier, status: inserted.status });
    check(
      "...and the real row, unapproved, is gated by the real policy reader",
      pendingDecision.verdict === "require_approval",
      JSON.stringify(pendingDecision)
    );

    await direct.query(
      `update ai_actions set status = 'approved', approved_by_employee_id = $1, approved_at = now() where id = $2`,
      [approver.id, inserted.id]
    );
    const afterApproval = await one(direct, `select risk_tier, status, approved_by_employee_id from ai_actions where id = $1`, [inserted.id]);
    const approvedDecision = evaluateActionRiskPolicies(activeAiActionPolicies, { riskTier: afterApproval.risk_tier, status: afterApproval.status });
    check(
      `...and once ${approver.full_name} (a real employee) approves it, the identical row clears the gate`,
      approvedDecision.verdict === "allow" && afterApproval.approved_by_employee_id === approver.id,
      JSON.stringify({ afterApproval, approvedDecision })
    );

    await direct.query("rollback to savepoint s_action");
    const gone = await rows(direct, `select id from ai_actions where id = $1`, [inserted.id]);
    check("the constructed row is gone after rollback to savepoint", gone.length === 0);
  }
  console.log("");
} finally {
  await direct.query("rollback").catch(() => {});
  rolledBack = true;
}

// ---------------------------------------------------------------------------
// 5. The database is exactly as it was found — checked two ways
// ---------------------------------------------------------------------------
console.log(`5. nothing was written`);
{
  check("rollback executed", rolledBack);

  const afterScope = await one(
    direct,
    `select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'policies_scope_check' and conrelid = 'policies'::regclass`
  );
  check(
    "policies_scope_check (raw pg, same connection) is identical before and after — the transaction's DDL did not survive",
    afterScope?.def === beforeScope?.def,
    `before=${beforeScope?.def} after=${afterScope?.def}`
  );

  const { count: aiActionsCount, error: aaErr } = await db.from("ai_actions").select("id", { count: "exact", head: true });
  if (aaErr) throw new Error(`ai_actions: ${aaErr.message}`);
  check("ai_actions still has 0 rows via PostgREST — the probe's own inserted row did not survive", aiActionsCount === 0, `count=${aiActionsCount}`);

  const { data: probeRows, error: pErr } = await db.from("ai_actions").select("id").eq("action_type", "probe_restart_service");
  if (pErr) throw new Error(`ai_actions probe check: ${pErr.message}`);
  check("no probe_restart_service row survived, visible via PostgREST", (probeRows ?? []).length === 0);
}

console.log(`\n${failures === 0 ? "OK" : "FAILED"} — ${failures} failure(s), ${notExercised} not exercised\n`);

// CLOSE THE CONNECTION, THEN SET AN EXIT CODE — never `process.exit()` here.
// On Windows, calling process.exit() with the pooler's TLS socket still open
// aborts the process with a libuv assertion failure, printed AFTER every check
// has reported `pass`, which is the most confusing way available to report a
// clean run — CLAUDE.md already has this exact trap on record.
await direct.end();
process.exitCode = failures === 0 ? 0 : 1;
