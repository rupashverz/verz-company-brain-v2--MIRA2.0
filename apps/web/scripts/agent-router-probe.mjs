#!/usr/bin/env node
/**
 * §16.F.15 — THE ONE THING `evals/agent-router.mjs` CANNOT PROVE: a real
 * per-agent REFUSAL, driven through the REAL `employee_reaches_assistant()`
 * (0108) against an employee sitting on a REAL role.
 *
 *   npm run agent-router:probe
 *
 * ── WHY THIS IS A SEPARATE FILE FROM THE EVAL ───────────────────────────────
 *
 * `evals/agent-router.mjs` runs inside `npm run gate`, which CI runs with NO
 * credentials at all, so everything in it must degrade to a skip. This needs a
 * direct Postgres connection and a TRANSACTION, which PostgREST cannot give it:
 * the constructed employee below must be visible to `employee_reaches_assistant`
 * while never being committed. That is the same split
 * `agent-registry-probe.mjs`, `agent-links-probe.mjs`,
 * `department-gate-probe.mjs` and `cross-department-grant-probe.mjs` already
 * make, and this file follows it rather than inventing a second arrangement.
 *
 * ── IT WRITES NOTHING, AND POSTGRES ENFORCES THAT, NOT CARE ─────────────────
 *
 * One transaction, ending in ROLLBACK. An arm/observe/disarm pair against a
 * shared checkout would leave a real window in which a real person's resolved
 * rights differ from what the console shows; an uncommitted transaction has no
 * such window. The employee count is re-read after the rollback to prove it.
 *
 * ── THE GAP THIS EXISTS TO CLOSE, MEASURED RATHER THAN ASSUMED ──────────────
 *
 * No REAL PERSON is refused any specialist today. The only roles held by active
 * employees are `staff` (112), `maintenance` (8), `super_admin` (1) and
 * `suspended` (5); 0152 grants all seven specialists to the first three on each
 * role's own description, and a suspended person fails `security.allowed`
 * before the agent gate is ever consulted. The roles that ARE refused some of
 * them — `viewer`, `support`, `digital_marketing` — are real rows with real
 * `role_assistants` grants and ZERO people on them.
 *
 * So this constructs an employee on a REAL role and says so, exactly as
 * `agent-registry-probe.mjs` §6c does. What is real here is the ROLE, the
 * GRANTS, the RPC and the cascade; what is constructed is the person.
 *
 * ── WHY THE REAL FUNCTIONS, NOT REIMPLEMENTATIONS ───────────────────────────
 *
 * The reach check is the REAL `employee_reaches_assistant()`, injected as the
 * `AgentReachCheck` the module asks for. The identity is the REAL
 * `resolve_access_context()` fed through the REAL, pure
 * `resolveIdentityFromContext()` and the REAL `buildSecurityContext()`. The
 * cascade is the REAL `decideAgent()`. A probe that recomputed "may this person
 * reach this agent" from `role_assistants` by hand would prove its own copy
 * correct and say nothing about the function the request path calls — the
 * `readFixtureDates()` discipline, aimed at a permission gate.
 */
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "..");
const REPO = path.resolve(WEB, "..", "..");

const env = loadEnvLocal();
v2Client(env); // exits 2 if this is not v2
const REF = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split(".")[0];

// THE REAL FUNCTIONS, not copies.
const { decideAgent, decideAgentFromRules } = await import("../lib/brain/agent-router.ts");
const { resolveIdentityFromContext } = await import("../lib/brain/access.ts");
const { buildSecurityContext } = await import("../lib/brain/security-context.ts");

const SEVEN = ["records", "tickets", "renewals", "hosting", "domains", "ssl", "troubleshooting"];

let pass = 0;
let fail = 0;
let notExercised = 0;
const ok = (m) => { pass++; console.log(`   PASS  ${m}`); };
const bad = (m) => { fail++; console.log(`   FAIL  ${m}`); };
const skip = (m) => { notExercised++; console.log(`   NOT EXERCISED  ${m}`); };
const check = (cond, m) => (cond ? ok(m) : bad(m));

function loadPg() {
  for (const anchor of [path.join(REPO, ".tmp-clone", "package.json"), path.join(WEB, "package.json")]) {
    try { return createRequire(anchor)("pg"); } catch { /* next anchor */ }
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

const rows = async (c, sql, p) => (await c.query(sql, p)).rows;
const one = async (c, sql, p) => (await rows(c, sql, p))[0];

console.log(`\n16.F.15 — agent-within-department routing: the live refusal`);
console.log(`project ${REF}\n`);

const direct = await directClient();
if (!direct) {
  console.error(
    "\nNOT EXERCISED — and that is a result, not a pass.\n" +
    "  A direct Postgres connection is required (SUPABASE_DB_PASSWORD plus the `pg`\n" +
    "  package): PostgREST cannot see an uncommitted transaction, and the whole point\n" +
    "  of this probe is that the constructed employee is never committed.\n"
  );
  process.exitCode = 2;
} else {
  let rolledBack = false;
  try {
    // ── 0. THE LIVE FACTS THIS PROBE'S OWN HEADER CLAIMS ────────────────────
    console.log(`0. re-verifying this file's own opening paragraph against the database`);
    const before = await one(direct, `
      select (select count(*) from assistants)::int                       as agents,
             (select count(*) from departments where status='active')::int as depts,
             (select count(*) from employees)::int                        as employees,
             (select count(*) from channels where assistant_key <> 'mira'
                                             or assistant_key is null)::int as channels_off_mira`);
    check(before.agents === 8, `assistants holds 8 rows — 0152 is applied (found ${before.agents})`);
    check(before.depts === 1, `exactly one active department (found ${before.depts})`);
    check(before.channels_off_mira === 0,
      `every channel still points at mira — this lane wired nothing (found ${before.channels_off_mira} off-mira)`);

    const roleCounts = await rows(direct,
      `select role_key, count(*)::int as n from employees where active group by 1 order by 2 desc`);
    console.log(`   active employees by role: ${roleCounts.map((r) => `${r.role_key}=${r.n}`).join(" ")}`);
    const refusedRoles = ["viewer", "support", "digital_marketing"];
    const peopleOnRefusedRoles = roleCounts
      .filter((r) => refusedRoles.includes(r.role_key))
      .reduce((a, r) => a + r.n, 0);
    check(peopleOnRefusedRoles === 0,
      `zero active people hold viewer/support/digital_marketing — which is WHY this probe has to construct one`);

    // ── THE ROSTER, read live rather than typed ─────────────────────────────
    const agentRows = await rows(direct, `select key, department_key from assistants order by key`);
    const roster = agentRows.map((a) => ({
      key: a.key,
      departmentKey: a.department_key,
      isDefault: a.key === "mira",
    }));

    await direct.query("begin");

    // ── 1. CONSTRUCT AN EMPLOYEE ON A REAL ROLE ─────────────────────────────
    console.log(`\n1. a constructed person on a REAL role, refused through the REAL RPC`);
    console.log(`   (the ROLE, its grants, the RPC and the cascade are real; only the person is not)`);

    // role → [an agent this role IS granted, an agent it is NOT], taken from
    // role_assistants LIVE rather than from 0152's text, so a later grant
    // change makes this probe fail rather than quietly assert a stale pair.
    for (const role of refusedRoles) {
      const granted = (await rows(direct,
        `select assistant_key from role_assistants where role_key = $1 order by assistant_key`, [role]))
        .map((r) => r.assistant_key);
      const reachable = SEVEN.filter((k) => granted.includes(k));
      const refused = SEVEN.filter((k) => !granted.includes(k));
      if (!reachable.length || !refused.length) {
        skip(`role \`${role}\` is granted ${reachable.length} of the seven — no refusal pair to test`);
        continue;
      }
      const yes = reachable[0];
      const no = refused[0];

      const made = await one(direct,
        `insert into employees (full_name, role_key, active, email)
         values ($1, $2, true, $3) returning id, email`,
        [`probe ${role} (16.F.15)`, role, `probe-16f15-${role}@example.invalid`]);

      // THE REAL RPC, injected exactly as the module's AgentReachCheck.
      const reaches = async (agentKey) =>
        (await one(direct, `select employee_reaches_assistant($1, $2) as r`, [made.id, agentKey])).r === true;

      // THE REAL identity path: resolve_access_context → resolveIdentityFromContext
      // → buildSecurityContext. No hand-rolled BrainIdentity literal.
      const ctxRow = await one(direct,
        `select resolve_access_context(null, $1, null, null) as ctx`, [made.email]);
      const identity = resolveIdentityFromContext(ctxRow.ctx ?? {}, { assistantKey: null });
      const security = buildSecurityContext({
        identity,
        resolvedTools: undefined,
        channelKey: "mira-lark",
        agentKey: "mira",
        departmentKey: "maintenance",
        origin: "scripts/agent-router-probe",
      });
      check(identity.allowed === true,
        `role \`${role}\`: the constructed person resolves as ALLOWED — so a refusal below is about the AGENT, not the identity`);

      // A question whose rule genuinely names the refused agent.
      const question = {
        ssl: "when does the ssl certificate for abc.com expire?",
        records: "who is our contact there in abc pte ltd ?",
        tickets: "any recent support tickets for abc.com?",
        hosting: "when does abc.com hosting expire?",
        domains: "when does abc.com domain expire?",
        renewals: "is their maintenance still active?",
        troubleshooting: "what does verz's sop say about clearing a cloudflare cache?",
      }[no];
      const wouldMatch = decideAgentFromRules("maintenance", question, roster);
      check(wouldMatch === no,
        `role \`${role}\`: the question really does name \`${no}\` by rule (control, so the refusal is not vacuous)`);

      const decision = await decideAgent(security, {
        departmentKey: "maintenance",
        question,
        channel: { boundAgentKey: null, boundAgentDepartmentKey: null },
        roster,
        reaches,
      });
      check(
        decision.verdict === "refused" &&
        decision.method === "rule" &&
        decision.agentKey === no &&
        decision.refusalReason === "agent_not_permitted",
        `role \`${role}\`: REFUSED \`${no}\` through the real employee_reaches_assistant() ` +
        `(verdict=${decision.verdict} agent=${decision.agentKey} reason=${decision.refusalReason})`
      );
      check(decision.fallbackAgentKey === "mira",
        `role \`${role}\`: the fallback offered is the DEPARTMENT DEFAULT (mira), never another specialist`);

      // THE NO-REROUTE PROPERTY against real grants: an agent this role CAN
      // reach exists, and is still not substituted for the refused one.
      check(await reaches(yes),
        `role \`${role}\`: control — this role genuinely CAN reach \`${yes}\`, so a reroute was available and not taken`);
      check(decision.agentKey !== yes && decision.fallbackAgentKey !== yes,
        `role \`${role}\`: \`${yes}\` appears nowhere in the decision — refused, not rerouted`);

      // And the granted one really does decide, so the refusal is discriminating.
      const grantedQuestion = {
        ssl: "when does the ssl certificate for abc.com expire?",
        records: "who is our contact there in abc pte ltd ?",
        tickets: "any recent support tickets for abc.com?",
        hosting: "when does abc.com hosting expire?",
        domains: "when does abc.com domain expire?",
        renewals: "is their maintenance still active?",
        troubleshooting: "what does verz's sop say about clearing a cloudflare cache?",
      }[yes];
      const granted2 = await decideAgent(security, {
        departmentKey: "maintenance",
        question: grantedQuestion,
        channel: { boundAgentKey: null, boundAgentDepartmentKey: null },
        roster,
        reaches,
      });
      check(granted2.verdict === "decided" && granted2.agentKey === yes,
        `role \`${role}\`: the SAME cascade DECIDES \`${yes}\` for the same person — the gate discriminates rather than refusing everything`);
    }

    // ── 2. A REAL SUSPENDED PERSON, for contrast ────────────────────────────
    console.log(`\n2. a REAL suspended person — refused one altitude higher, before the agent gate`);
    const realSuspended = await one(direct,
      `select id, full_name, email from employees where active and role_key = 'suspended' and email is not null limit 1`);
    if (!realSuspended) {
      skip(`no active suspended employee with an email — section 2 could not run`);
    } else {
      const ctxRow = await one(direct,
        `select resolve_access_context(null, $1, null, null) as ctx`, [realSuspended.email]);
      const identity = resolveIdentityFromContext(ctxRow.ctx ?? {}, { assistantKey: null });
      const security = buildSecurityContext({
        identity, resolvedTools: undefined, channelKey: "mira-lark",
        agentKey: "mira", departmentKey: "maintenance", origin: "scripts/agent-router-probe",
      });
      const reaches = async (agentKey) =>
        (await one(direct, `select employee_reaches_assistant($1, $2) as r`, [realSuspended.id, agentKey])).r === true;
      const decision = await decideAgent(security, {
        departmentKey: "maintenance",
        question: "when does the ssl certificate for abc.com expire?",
        channel: { boundAgentKey: null, boundAgentDepartmentKey: null },
        roster,
        reaches,
      });
      check(decision.verdict === "refused" &&
            (decision.refusalReason === "identity_not_allowed" || decision.refusalReason === "department_not_permitted"),
        `a REAL suspended person (${realSuspended.full_name}) is refused at the identity/department altitude, ` +
        `not at the agent gate — reason=${decision.refusalReason}, which is the broader fact and the honest one`);
      check(decision.agentKey === undefined,
        `…and no agent is named at all in that refusal — nothing was ever routed to`);
    }

    await direct.query("rollback");
    rolledBack = true;

    // ── 3. NOTHING WAS WRITTEN, AND POSTGRES SAYS SO ────────────────────────
    console.log(`\n3. the rollback, verified rather than trusted`);
    const after = await one(direct, `select (select count(*) from employees)::int as employees`);
    check(after.employees === before.employees,
      `employees is back to ${before.employees} rows — every constructed person is gone (found ${after.employees})`);
    const leftovers = await one(direct,
      `select count(*)::int as n from employees where email like 'probe-16f15-%'`);
    check(leftovers.n === 0, `no probe row survived the rollback (found ${leftovers.n})`);
  } finally {
    if (!rolledBack) {
      try { await direct.query("rollback"); } catch { /* connection already gone */ }
    }
    await direct.end();
  }

  console.log(`\n${pass} passed, ${fail} failed, ${notExercised} not exercised\n`);
  process.exitCode = fail === 0 ? 0 : 1;
}
