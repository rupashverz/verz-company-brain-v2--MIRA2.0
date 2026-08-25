#!/usr/bin/env node
/**
 * §16.F.3 + §16.F.9 — the agent registry columns and the seven specialised
 * Maintenance agents, proven against the LIVE database.
 *
 *   npm run agent-registry:probe
 *
 * ── IT WRITES NOTHING, AND POSTGRES ENFORCES THAT, NOT CARE ─────────────────
 *
 * One transaction, ending in ROLLBACK — the shape `agent-links-probe.mjs`,
 * `department-gate-probe.mjs`, `cross-department-grant-probe.mjs` and
 * `probe-channel-resolver.mjs` §8 all use, for the same two reasons.
 *
 * First, this lane does not run `supabase db push`. CLAUDE.md's own rule:
 * "Apply migrations only at a wave boundary, once every lane has finished" —
 * a concurrent lane is mid-flight in this same tree, and applying 0152 now
 * would force any lower reservation above it to renumber. So 0152 is NOT live
 * while this runs, and every assertion below has to create the state it
 * checks.
 *
 * Second, an arm/observe/disarm pair against a shared checkout leaves a real
 * window in which a real employee's resolved rights differ from what the
 * console shows. An uncommitted transaction has no such window.
 *
 * It applies `0152_agent_registry_and_specialists.sql` VERBATIM — read off
 * disk, not a copy of its SQL — so a syntax error or a failed self-check
 * surfaces here rather than at `supabase db push` time, and so this probe
 * cannot drift from the migration it claims to prove.
 *
 * ── WHY THE REAL FUNCTIONS, NOT REIMPLEMENTATIONS ───────────────────────────
 *
 * Tool resolution goes through the REAL `assistant_permitted_tools()` (0117),
 * the agent gate through the REAL `employee_reaches_assistant()` (0108), and
 * the agent-to-agent decision through the REAL `decideAgentCall` imported from
 * `lib/brain/agent-links.ts`. A probe that recomputed "which tools may this
 * agent offer" from `assistant_tools` by hand would prove its own copy correct
 * and say nothing about the function the request path actually calls — the
 * readFixtureDates() discipline, aimed at a permission gate.
 *
 * PostgREST cannot see an uncommitted transaction, so everything is fetched by
 * raw SQL on the SAME connection and fed through the real PURE functions, the
 * split `agent-links-probe.mjs` documents.
 *
 * ── WHAT IT CANNOT PROVE, SAID UP FRONT RATHER THAN DISCOVERED ──────────────
 *
 * A live per-agent REFUSAL for a REAL PERSON. Measured live: the only roles any
 * active employee holds today are `staff` (112), `maintenance` (8),
 * `super_admin` (1) and `suspended` (5) — and 0152 grants all seven agents to
 * the first three, on each role's own description. So no real person is refused
 * a specialist. The roles that ARE refused some of them (`viewer`, `support`,
 * `sales`, `project_manager`, `digital_marketing`) are real rows with real
 * capabilities and zero people on them. Section 6 therefore constructs an
 * EMPLOYEE on a REAL role and reports it as such; it does not claim a real
 * refusal it cannot produce. Same honesty 16.F.4's own eval applied to the
 * department gate for the identical reason.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "..");
const REPO = path.resolve(WEB, "..", "..");
const MIGRATION = path.join(REPO, "supabase", "migrations", "0152_agent_registry_and_specialists.sql");

const env = loadEnvLocal();
v2Client(env); // exits 2 if this is not v2
const REF = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split(".")[0];

// The REAL functions, not copies.
const { decideAgentCall } = await import("../lib/brain/agent-links.ts");
const { resolveIdentityFromContext } = await import("../lib/brain/access.ts");
const { floorPrompt } = await import("../lib/brain/assistant-floor.ts");
const { BUILT_IN_ASSISTANT_KEY } = await import("../lib/brain/assistant-config.ts").catch(() => ({
  // assistant-config.ts pulls in ./reasoner and the provider stack, which raw
  // Node cannot resolve. The constant is asserted from source text instead —
  // see section 9, which says so rather than quietly skipping.
  BUILT_IN_ASSISTANT_KEY: null,
}));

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

console.log(`\n16.F.3 + 16.F.9 — agent registry columns and the seven specialists`);
console.log(`project ${REF}\n`);

const direct = await directClient();
if (!direct) {
  console.error(
    "\nNOT EXERCISED — and that is a result, not a pass.\n" +
      "No direct Postgres client is reachable (`pg` under .tmp-clone or apps/web,\n" +
      "plus SUPABASE_DB_PASSWORD in .env.local), so nothing below could be run.\n"
  );
  process.exitCode = 3;
} else {
  try {
    // ── 1. BASELINE, before anything is applied ────────────────────────────
    console.log("1. baseline — what is actually live right now");
    const before = await one(direct,
      `select (select count(*) from assistants)::int                                     as agents,
              (select count(*) from assistant_links)::int                                as links,
              (select count(*) from channels)::int                                       as channels,
              (select count(*) from channels where assistant_key = 'mira')::int          as channels_mira,
              (select count(*) from role_assistants)::int                                as grants,
              (select count(*) from ai_actions)::int                                     as actions,
              (select count(*) from information_schema.columns
                where table_schema='public' and table_name='assistants'
                  and column_name='department_key')::int                                 as has_department_key,
              (select count(*) from information_schema.columns
                where table_schema='public' and table_name='assistants'
                  and column_name='department')::int                                     as has_department,
              (select count(*) from information_schema.columns
                where table_schema='public' and table_name='ai_conversations'
                  and column_name='confidence')::int                                     as has_confidence`);
    console.log(`   assistants=${before.agents} links=${before.links} channels=${before.channels} ` +
                `role_assistants=${before.grants} ai_actions=${before.actions}`);

    check(before.agents === 1, `assistants holds exactly one row before this migration (found ${before.agents})`);
    check(before.links === 0, `assistant_links is still empty before this migration (found ${before.links})`);
    check(before.channels === before.channels_mira,
      `all ${before.channels} channels are bound to mira before this migration`);

    // ── 2. 16.F.3's FIRST FINDING: `department` ALREADY EXISTS ─────────────
    console.log(`\n2. 16.F.3 asks for a \`department\` column — it already exists, as \`department_key\``);
    check(before.has_department_key === 1,
      `assistants.department_key exists (0129), so 16.F.3's \`department\` is already satisfied`);
    check(before.has_department === 0,
      `no column literally named \`department\` exists — adding one would be 16.F.3.1's duplicate trap`);
    const deptCol = await one(direct,
      `select is_nullable, column_default from information_schema.columns
        where table_schema='public' and table_name='assistants' and column_name='department_key'`);
    check(deptCol?.is_nullable === "NO" && deptCol?.column_default === null,
      `department_key is NOT NULL with no default — an agent cannot be registered without declaring one`);

    // ── 3. 16.F.3's SECOND FINDING: confidence has no producer ─────────────
    console.log(`\n3. \`confidence_threshold\` is deliberately NOT added — 0092 already ruled on it`);
    check(before.has_confidence === 0,
      `ai_conversations.confidence is gone (0092 dropped it: zero writers, 0 of 473 rows populated)`);
    const anyConfidence = await rows(direct,
      `select table_name, column_name from information_schema.columns
        where table_schema='public' and column_name ilike '%confidence%'`);
    const unrelated = anyConfidence.filter((r) => r.table_name !== "project_types");
    check(unrelated.length === 0,
      `nothing in this schema produces a confidence number ` +
      `(the only %confidence% column is project_types.confidence, 0013's unrelated provenance flag)`);

    // ── 4. APPLY 0152 VERBATIM, INSIDE A TRANSACTION ───────────────────────
    console.log(`\n4. applying 0152 verbatim inside a transaction that will be rolled back`);
    await direct.query("begin");
    const sql = readFileSync(MIGRATION, "utf8");
    await direct.query(sql);
    ok(`0152 applied cleanly — its own eight self-checks all passed`);

    const after = await one(direct,
      `select (select count(*) from assistants)::int                                    as agents,
              (select count(*) from assistant_links)::int                               as links,
              (select count(*) from role_assistants)::int                               as grants,
              (select count(*) from assistant_tools)::int                               as tools,
              (select count(*) from assistant_sources)::int                             as sources,
              (select count(*) from channels where assistant_key <> 'mira'
                                                or assistant_key is null)::int          as channels_off_mira,
              (select count(*) from assistants where can_write)::int                    as writers`);
    check(after.agents === 8, `assistants now holds 8 rows — mira plus the seven (found ${after.agents})`);
    check(after.links === 2, `assistant_links holds its first 2 real edges (found ${after.links})`);
    check(after.grants === 49, `role_assistants holds 8 mira grants + 41 specialist grants = 49 (found ${after.grants})`);

    // ── 5. THE TOOL SPLIT IS REAL, VIA THE REAL RESOLVER ───────────────────
    console.log(`\n5. per-agent tool sets, resolved by the REAL assistant_permitted_tools() (0117)`);
    const toolsOf = async (k) =>
      (await rows(direct, `select tool_name from assistant_permitted_tools($1) order by tool_name`, [k]))
        .map((r) => r.tool_name);
    const miraTools = await toolsOf("mira");
    console.log(`   mira offers ${miraTools.length}: ${miraTools.join(" ")}`);

    const sets = {};
    for (const k of SEVEN) {
      sets[k] = await toolsOf(k);
      console.log(`   ${k.padEnd(16)} ${String(sets[k].length).padStart(2)}: ${sets[k].join(" ")}`);
    }

    check(SEVEN.every((k) => sets[k].length > 0),
      `every specialist offers at least one tool — assistant_sources covers its tools' sources`);
    check(SEVEN.every((k) => sets[k].every((t) => miraTools.includes(t)) && sets[k].length < miraTools.length),
      `every specialist's tool set is a PROPER SUBSET of mira's ${miraTools.length}`);
    const fingerprints = SEVEN.map((k) => sets[k].join("|"));
    check(new Set(fingerprints).size === SEVEN.length,
      `all seven tool sets are pairwise DISTINCT — not seven copies under seven names`);
    check(!sets.ssl.includes("client_360") && sets.domains.includes("client_360"),
      `domains and ssl differ by exactly the one tool the migration argues about (client_360)`);
    check(SEVEN.filter((k) => sets[k].includes("knowledge_search")).length === 1 &&
          sets.troubleshooting.includes("knowledge_search"),
      `troubleshooting is the ONLY specialist that can reach an SOP`);

    // The claim that no agent can reach money, checked rather than asserted.
    const moneyTools = await rows(direct,
      `select tool_name from assistant_tools where permission_key = 'client.financials.read'`);
    check(moneyTools.length === 0,
      `no tool maps to client.financials.read at all — no agent's tool set can widen money access`);

    // ── 6. 16.B.11's user->agent gate, now with more than one answer ───────
    console.log(`\n6. 16.B.11 user→agent — a check with one possible answer is not a check`);
    const reaches = async (id, k) =>
      (await one(direct, `select employee_reaches_assistant($1, $2) as r`, [id, k])).r;

    // 6a. A REAL person, real role, real grants.
    const realStaff = await one(direct,
      `select id, full_name, role_key, email, lark_open_id from employees
        where active and role_key = 'staff' and email is not null order by full_name limit 1`);
    if (!realStaff) {
      skip(`no active staff employee with an email — 6a could not run`);
    } else {
      const reach = {};
      for (const k of [...SEVEN, "mira"]) reach[k] = await reaches(realStaff.id, k);
      check(reach.mira === true, `real staff employee still reaches mira — unchanged by this migration`);
      check(SEVEN.every((k) => reach[k] === true),
        `real staff employee (${realStaff.full_name}) reaches all seven, per the staff role's own description`);

      // The sharper real-person proof: per-agent tool enforcement on a REAL
      // identity. Same person, different agent, genuinely different tool set.
      const caps = (await rows(direct, `select capability_key from employee_capabilities($1, null)`, [realStaff.id]))
        .map((r) => r.capability_key);
      const offeredTo = async (k) => {
        const r = await rows(direct,
          `select tool_name, capability_key from assistant_permitted_tools($1)`, [k]);
        return r.filter((x) => caps.includes(x.capability_key)).map((x) => x.tool_name).sort();
      };
      const onMira = await offeredTo("mira");
      const onTickets = await offeredTo("tickets");
      const onRecords = await offeredTo("records");
      console.log(`   ${realStaff.full_name} (staff) — mira ${onMira.length} tools, ` +
                  `records ${onRecords.length}, tickets ${onTickets.length}`);
      check(onMira.length === 8,
        `real staff identity is offered 8 tools on mira — the figure CLAUDE.md already records (found ${onMira.length})`);
      check(onTickets.length < onMira.length && onTickets.every((t) => onMira.includes(t)),
        `the SAME real person is offered strictly fewer tools on tickets than on mira — per-agent enforcement, live`);
      check(!onRecords.includes("portfolio_summary"),
        `portfolio_summary is on the records AGENT but withheld from this staff person — ` +
        `the agent∩person intersection still governs, not the agent alone`);
    }

    // 6b. A real SUSPENDED person stays refused everywhere — regression guard.
    const realSuspended = await one(direct,
      `select id, full_name from employees where active and role_key = 'suspended' limit 1`);
    if (!realSuspended) {
      skip(`no active suspended employee — 6b could not run`);
    } else {
      const anyReach = [];
      for (const k of [...SEVEN, "mira"]) if (await reaches(realSuspended.id, k)) anyReach.push(k);
      check(anyReach.length === 0,
        `a real suspended person reaches none of the eight agents — seven new rows granted nobody anything new`);
    }

    // 6c. THE REFUSAL. Real role, real grants, CONSTRUCTED person — said so.
    console.log(`   (6c constructs an employee on a REAL role: no active person holds viewer/support today)`);
    for (const [role, mustReach, mustNotReach] of [
      ["viewer", "renewals", "records"],
      ["support", "tickets", "hosting"],
      ["digital_marketing", "domains", "ssl"],
    ]) {
      const made = await one(direct,
        `insert into employees (full_name, role_key, active, email)
         values ($1, $2, true, $3) returning id`,
        [`probe ${role}`, role, `probe-${role}@example.invalid`]);
      const yes = await reaches(made.id, mustReach);
      const no = await reaches(made.id, mustNotReach);
      const mira = await reaches(made.id, "mira");
      check(yes === true && no === false && mira === true,
        `role \`${role}\`: reaches ${mustReach}, REFUSED ${mustNotReach}, still reaches mira ` +
        `(${mustReach}=${yes} ${mustNotReach}=${no} mira=${mira})`);
    }

    // The property that makes the whole section worth having.
    const distinctGrantSets = await one(direct,
      `select count(distinct agents)::int as n from (
         select role_key, array_agg(assistant_key order by assistant_key) as agents
           from role_assistants group by role_key) s`);
    check(distinctGrantSets.n > 1,
      `roles no longer all reach the same set — ${distinctGrantSets.n} distinct grant sets across the role table`);

    // ── 7. THE CHECK CONSTRAINT HAS TEETH ──────────────────────────────────
    console.log(`\n7. can_write / requires_approval — the one rule Postgres enforces today`);
    check(after.writers === 0, `no agent is marked can_write — the columns record what is true, not an intent`);

    await direct.query("savepoint s_write");
    let refused = false;
    try {
      await direct.query(
        `update assistants set can_write = true, requires_approval = false where key = 'records'`);
    } catch (e) {
      refused = e.constraint === "assistants_write_needs_approval";
    }
    await direct.query("rollback to savepoint s_write");
    check(refused,
      `"may write WITHOUT approval" is refused by the database, not by discipline ` +
      `(constraint assistants_write_needs_approval)`);

    await direct.query("savepoint s_write2");
    let allowed = false;
    try {
      await direct.query(
        `update assistants set can_write = true, requires_approval = true where key = 'records'`);
      allowed = true;
    } catch { /* leave false */ }
    await direct.query("rollback to savepoint s_write2");
    check(allowed,
      `"may write WITH approval" is permitted — the constraint discriminates rather than refusing everything`);

    // The homonym, asserted so nobody later collapses the two.
    const aiActionCol = await one(direct,
      `select column_default from information_schema.columns
        where table_schema='public' and table_name='ai_actions' and column_name='requires_approval'`);
    check(!!aiActionCol,
      `ai_actions.requires_approval (0003) still exists separately — per ACTION, where ours is per AGENT`);

    // ── 8. THE FIRST REAL AGENT EDGES ──────────────────────────────────────
    console.log(`\n8. assistant_links — two edges, each closing a gap that is a set operation`);
    const gapA = sets.tickets.filter((t) => !sets.troubleshooting.includes(t));
    const gapB = sets.troubleshooting.filter((t) => !sets.tickets.includes(t));
    check(gapA.includes("client_360"),
      `troubleshooting→tickets is justified: tickets holds client_360 and troubleshooting does not`);
    check(gapB.includes("knowledge_search"),
      `tickets→troubleshooting is justified: troubleshooting holds knowledge_search and tickets does not`);

    // The REAL decision function, on a REAL identity, over this transaction.
    if (realStaff) {
      const { ctx } = await one(direct, `select resolve_access_context($1, $2, $3, $4) as ctx`, [
        realStaff.lark_open_id ?? null,
        realStaff.lark_open_id ? null : realStaff.email,
        "tickets",
        "mira-web",
      ]);
      const identity = resolveIdentityFromContext(ctx, { assistantKey: "tickets" });
      const edge = await one(direct,
        `select count(*)::int n from assistant_links
          where caller_key = 'troubleshooting' and target_key = 'tickets' and status = 'active'`);

      const allowedCall = decideAgentCall(
        { callerAgentKey: "troubleshooting", targetAgentKey: "tickets", email: realStaff.email },
        edge.n > 0, identity);
      check(allowedCall.allowed === true && allowedCall.verdict === "allowed",
        `decideAgentCall allows troubleshooting→tickets for a REAL employee over the REAL edge ` +
        `(verdict ${allowedCall.verdict})`);

      const noEdge = decideAgentCall(
        { callerAgentKey: "records", targetAgentKey: "ssl", email: realStaff.email }, false, identity);
      check(noEdge.allowed === false && noEdge.verdict === "edge_not_allowed",
        `a pair with no edge is refused edge_not_allowed — the edge list is doing the work, not the agent count`);

      const anon = decideAgentCall(
        { callerAgentKey: "troubleshooting", targetAgentKey: "tickets" }, true, null);
      check(anon.allowed === false && anon.verdict === "no_user_identity",
        `an edge that names nobody is still refused — 16.B.13's guard survives a real second agent`);
    } else {
      skip(`no real staff identity available — section 8's decideAgentCall checks could not run`);
    }

    // ── 9. NOTHING LIVE MOVED ──────────────────────────────────────────────
    console.log(`\n9. the scope boundary — no door reaches any of the seven`);
    check(after.channels_off_mira === 0,
      `every channel still points at mira: web, Lark and every service caller resolve exactly as before`);
    const askSrc = readFileSync(path.join(WEB, "app", "api", "brain", "ask", "route.ts"), "utf8");
    check(/BUILT_IN_ASSISTANT_KEY/.test(askSrc) && !SEVEN.some((k) => askSrc.includes(`"${k}"`)),
      `/api/brain/ask still defaults to BUILT_IN_ASSISTANT_KEY and names none of the seven`);
    if (BUILT_IN_ASSISTANT_KEY) {
      check(BUILT_IN_ASSISTANT_KEY === "mira", `BUILT_IN_ASSISTANT_KEY is still "mira"`);
    } else {
      const cfgSrc = readFileSync(path.join(WEB, "lib", "brain", "assistant-config.ts"), "utf8");
      check(/BUILT_IN_ASSISTANT_KEY\s*=\s*"mira"/.test(cfgSrc),
        `BUILT_IN_ASSISTANT_KEY is still "mira" (asserted over source — assistant-config.ts is not raw-Node loadable)`);
    }

    // ── 10. EVERY SPECIALIST HAS A REAL PROMPT, NOT THE FLOOR ──────────────
    console.log(`\n10. prompts — a null prompt would say "NO SYSTEM PROMPT HAS BEEN WRITTEN FOR YOU YET"`);
    const written = await rows(direct,
      `select key, name, description, system_prompt, introduction from assistants
        where key = any($1) order by key`, [SEVEN]);
    check(written.length === 7 && written.every((r) => (r.system_prompt ?? "").trim().length > 400),
      `all seven carry a real system prompt (shortest ${Math.min(...written.map((r) => (r.system_prompt ?? "").length))} chars)`);
    check(written.every((r) => r.system_prompt !== floorPrompt(r.name, r.description)),
      `not one of them resolves to floorPrompt() — 15.3.2's floor is a floor, not what shipped`);
    check(new Set(written.map((r) => r.system_prompt)).size === 7,
      `all seven prompts are distinct text`);
    check(written.every((r) => (r.introduction ?? "").trim().length > 0),
      `all seven carry their own introduction, so none introduces itself as MIRA`);

    // ── 11. ROLL BACK, AND PROVE IT ────────────────────────────────────────
    await direct.query("rollback");
    console.log(`\n11. rolled back — proving the live database is untouched`);
    const restored = await one(direct,
      `select (select count(*) from assistants)::int      as agents,
              (select count(*) from assistant_links)::int as links,
              (select count(*) from role_assistants)::int as grants,
              (select count(*) from employees)::int       as employees,
              (select count(*) from information_schema.columns
                where table_schema='public' and table_name='assistants'
                  and column_name='can_write')::int       as has_can_write`);
    check(restored.agents === before.agents && restored.links === before.links &&
          restored.grants === before.grants && restored.has_can_write === 0,
      `assistants=${restored.agents} links=${restored.links} grants=${restored.grants} ` +
      `can_write column absent — nothing was written`);
  } catch (e) {
    bad(`threw: ${e.message}`);
    try { await direct.query("rollback"); } catch { /* already rolled back */ }
  } finally {
    await direct.end();
  }
}

console.log(`\n${pass} passed, ${fail} failed, ${notExercised} not exercised\n`);
if (fail > 0) process.exitCode = 1;
