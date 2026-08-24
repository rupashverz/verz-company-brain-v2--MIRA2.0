#!/usr/bin/env node
/**
 * §16.B.13, level 4 — prove agent-to-agent is evaluated with the ORIGINAL
 * USER's rights, never the calling agent's, with a CONSTRUCTED case, because
 * there is no real second agent yet to produce one live.
 *
 *   npm run agent-links:probe
 *
 * ── WHY A PROBE AND NOT ONLY AN EVAL ────────────────────────────────────────
 *
 * `assistants` holds exactly one row (mira) as of migration 0131. There is no
 * real agent-to-agent EDGE to observe failing or succeeding, the same
 * position 16.B.11's own probe was in for the department gate — "there is no
 * real person today whose refusal this gate would cause". So this constructs
 * a second agent and a caller identity, inside a transaction that is rolled
 * back, and proves the mechanism against them.
 *
 * ── IT WRITES NOTHING, AND POSTGRES ENFORCES THAT, NOT CARE ─────────────────
 *
 * One transaction, ends in ROLLBACK — the shape `department-gate-probe.mjs`,
 * `probe-sources.mjs` and `retrieval-probe.mjs` all use, for the identical
 * reason: several sessions share this working tree right now (wave 9 is three
 * concurrent lanes), and an arm/observe/disarm pair would leave a real window
 * in which a real employee's resolved rights differ from what the console
 * shows. An uncommitted transaction has no such window.
 *
 * It APPLIES `0131_assistant_links.sql` inside that transaction, verbatim —
 * not a copy of its SQL — so this probe works before the migration is applied
 * and after, and a syntax error or a failed self-check surfaces here rather
 * than at `supabase db push` time.
 *
 * ── WHY THE DECISION IS REACHED THROUGH decideAgentCall, NOT REDERIVED ──────
 *
 * `resolveAgentCall` (the I/O half in lib/brain/agent-links.ts) talks to the
 * database through a PostgREST client, which cannot see this probe's
 * UNCOMMITTED transaction at all — the identical constraint
 * `department-gate-probe.mjs` documents for `resolveIdentity`. So this probe
 * fetches state via raw SQL on the SAME transaction (`resolve_access_context`
 * included) and feeds it through the REAL pure functions —
 * `resolveIdentityFromContext` then `decideAgentCall` — imported, not copied.
 * A probe carrying its own reimplementation of either would prove the copy
 * correct and say nothing about lib/brain/agent-links.ts.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "..");
const REPO = path.resolve(WEB, "..", "..");
const MIGRATION = path.join(REPO, "supabase", "migrations", "0131_assistant_links.sql");

const env = loadEnvLocal();
const db = v2Client(env); // exits 2 if this is not v2
const REF = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split(".")[0];

// The REAL functions, not copies — the readFixtureDates() discipline.
const { decideAgentCall } = await import("../lib/brain/agent-links.ts");
const { resolveIdentityFromContext, serviceCallerExemption } = await import("../lib/brain/access.ts");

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
// A direct Postgres client — resolved the way probe-sources.mjs,
// probe-access-context.mjs, department-gate-probe.mjs and retrieval-probe.mjs
// each already resolve it. `pg` is not a dependency of apps/web and must not
// become one; the web app talks PostgREST and nothing else.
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

console.log(`\nagent -> agent, level 4 (16.B.13)`);
console.log(`project ${REF}\n`);

const direct = await directClient();
if (!direct) {
  console.error(
    "\nNOT EXERCISED — and that is a result, not a pass.\n" +
      "No direct Postgres client is reachable (`pg` under .tmp-clone, plus\n" +
      "SUPABASE_DB_PASSWORD in .env.local), so nothing below could be run.\n"
  );
  process.exitCode = 3;
} else {
  const TARGET = "mira"; // the one real agent — the only meaningful target
  const FAKE_CALLER = "probe_second_agent";
  const CHANNEL = "mira-lark";

  // Captured before anything runs — but 0131 is written, not applied (the
  // coordinator applies wave 9 together), so the ORDINARY case is that
  // neither table exists live at all yet. A PostgREST error here means "no
  // such table", not "no such row", and must not be read as the latter or
  // thrown as a startup failure — this probe's whole point is to work BEFORE
  // the migration is live. `liveApplied` decides which comparison section 9
  // makes: row-content equality if the tables are already live, or "still
  // absent after rollback" if they are not.
  //
  // NEVER `{ count: "exact", head: true }` for an existence check — found
  // while building this probe, not assumed: against a table that does not
  // exist at all, that shape returns `status: 204, error: null, count: null`,
  // NOT an error. A plain `.select(...)` with no head/count option is what
  // correctly surfaces PGRST205 for a missing table, confirmed against this
  // exact database before relying on it here. The same silent-error family
  // CLAUDE.md already records for a bad COLUMN name, one HTTP verb over.
  const { error: preLinksErr, data: preLinksData } = await db.from("assistant_links").select("caller_key,target_key");
  const { error: preCallsErr, data: preCallsData } = await db.from("assistant_calls").select("id");
  const preCallsCount = preCallsData?.length ?? null;
  const liveApplied = !preLinksErr && !preCallsErr;
  if (!liveApplied) {
    console.log(
      `0. 0131 is not applied on the live database yet (expected — the coordinator applies wave 9 together).\n` +
        `   assistant_links error: ${preLinksErr?.message ?? "-"}\n` +
        `   assistant_calls error: ${preCallsErr?.message ?? "-"}\n` +
        `   Section 9 will confirm both are STILL absent after this probe's transaction rolls back.\n`
    );
  }

  let rolledBack = false;
  try {
    // -------------------------------------------------------------------------
    // 1. Apply 0131 inside a transaction that will be rolled back
    // -------------------------------------------------------------------------
    console.log(`1. applying 0131 inside a transaction that will be rolled back`);
    await direct.query("begin");
    await direct.query(readFileSync(MIGRATION, "utf8"));
    check(
      "supabase/migrations/0131_assistant_links.sql executes, including its own self-check do-block",
      true,
      "run verbatim, not a copy of its SQL"
    );

    // -------------------------------------------------------------------------
    // 2. Structural checks, independent of the migration's own self-check
    // -------------------------------------------------------------------------
    console.log(`\n2. structural checks`);

    const linkCols = await rows(
      direct,
      `select column_name from information_schema.columns where table_name = 'assistant_links' order by ordinal_position`
    );
    check(
      "assistant_links has caller_key, target_key, status",
      ["caller_key", "target_key", "status"].every((c) => linkCols.some((r) => r.column_name === c)),
      linkCols.map((r) => r.column_name).join(", ")
    );

    const [{ relrowsecurity: rlsLinks }] = await rows(
      direct,
      `select relrowsecurity from pg_class where oid = 'assistant_links'::regclass`
    );
    const [{ relrowsecurity: rlsCalls }] = await rows(
      direct,
      `select relrowsecurity from pg_class where oid = 'assistant_calls'::regclass`
    );
    check("RLS is enabled on both new tables", rlsLinks === true && rlsCalls === true, `links=${rlsLinks} calls=${rlsCalls}`);

    // A new agent cannot be granted an edge to a target that does not exist —
    // the FK doing exactly what assistants.department_key's NOT NULL does in
    // 0129: refused by the schema, not by convention.
    await direct.query("savepoint s_badfk");
    let fkRefused = null;
    try {
      await direct.query(`insert into assistant_links (caller_key, target_key) values ('mira', 'does_not_exist')`);
    } catch (e) {
      fkRefused = String(e.message ?? e);
    }
    check(
      "an edge to a non-existent target agent is refused by the FK, not by convention",
      fkRefused !== null && /foreign key/i.test(fkRefused),
      fkRefused ?? "(insert succeeded, which is the defect)"
    );
    await direct.query("rollback to savepoint s_badfk");

    // The self-edge guard — a backstop for decideAgentCall's own refusal,
    // proven independently so the two do not rely on each other to be right.
    await direct.query("savepoint s_selfedge");
    let selfEdgeRefused = null;
    try {
      await direct.query(`insert into assistant_links (caller_key, target_key) values ('mira', 'mira')`);
    } catch (e) {
      selfEdgeRefused = String(e.message ?? e);
    }
    check(
      "a self-referencing edge (mira -> mira) is refused by the CHECK constraint, not by convention",
      selfEdgeRefused !== null && /assistant_links_no_self_edge|check constraint/i.test(selfEdgeRefused),
      selfEdgeRefused ?? "(insert succeeded, which is the defect)"
    );
    await direct.query("rollback to savepoint s_selfedge");
    console.log("");

    // -------------------------------------------------------------------------
    // 3. Construct the second agent and the edge — the case that cannot exist live
    // -------------------------------------------------------------------------
    console.log(`3. constructing a second agent and an edge to mira (neither exists live)`);
    await direct.query(
      `insert into assistants (key, name, status, department_key) values ($1, 'Probe Second Agent', 'active', 'maintenance')`,
      [FAKE_CALLER]
    );
    await direct.query(`insert into assistant_links (caller_key, target_key, status) values ($1, $2, 'active')`, [
      FAKE_CALLER,
      TARGET,
    ]);
    const edgeRow = await one(
      direct,
      `select 1 as x from assistant_links where caller_key = $1 and target_key = $2 and status = 'active'`,
      [FAKE_CALLER, TARGET]
    );
    check(`${FAKE_CALLER} -> ${TARGET} edge exists and is active`, Boolean(edgeRow));
    console.log("");

    // Helper: resolve an employee's identity against TARGET the same way
    // resolve_access_context would for a direct request — via raw SQL against
    // THIS transaction, not through PostgREST.
    const resolveVia = async (p) => {
      const { ctx } = await one(direct, `select resolve_access_context($1, $2, $3, $4) as ctx`, [
        p.lark_open_id ?? null,
        p.lark_open_id ? null : p.email ?? null,
        TARGET,
        CHANNEL,
      ]);
      return resolveIdentityFromContext(ctx, { assistantKey: TARGET });
    };

    // -------------------------------------------------------------------------
    // 4. NO EDGE — a fully-entitled real employee is still refused
    // -------------------------------------------------------------------------
    console.log(`4. no edge exists: a fully-entitled real employee is refused regardless`);
    const [entitled] = await rows(
      direct,
      `select e.id, e.full_name, e.role_key, e.lark_open_id, e.email
         from employees e
         join role_assistants ra on ra.role_key = e.role_key and ra.assistant_key = $1
        where e.active and e.role_key <> 'suspended'
        order by e.full_name limit 1`,
      [TARGET]
    );
    if (!entitled) {
      unexercised("no-edge refusal over a fully-entitled employee", "no active, non-suspended employee reaches mira via role_assistants");
    } else {
      const identityDirect = await resolveVia(entitled);
      check(`${entitled.full_name} reaches ${TARGET} directly (sanity check)`, identityDirect.allowed === true);

      const NO_EDGE = "probe_other_agent"; // not linked to TARGET at all
      const decision = decideAgentCall(
        { callerAgentKey: NO_EDGE, targetAgentKey: TARGET, larkOpenId: entitled.lark_open_id, email: entitled.email },
        false, // edgeExists
        identityDirect
      );
      check(
        `${entitled.full_name}, fully entitled, is STILL refused with no edge: edge_not_allowed`,
        decision.allowed === false && decision.verdict === "edge_not_allowed",
        `allowed=${decision.allowed} verdict=${decision.verdict}`
      );
    }
    console.log("");

    // -------------------------------------------------------------------------
    // 5. EDGE OPEN, USER SUSPENDED — the historical bug, reproduced and fixed
    // -------------------------------------------------------------------------
    console.log(`5. edge open (caller "privileged" to call at all): a suspended real user is still refused`);
    const [suspended] = await rows(
      direct,
      `select id, full_name, lark_open_id, email from employees where active and role_key = 'suspended' limit 1`
    );
    if (!suspended) {
      unexercised("edge-open-but-user-suspended", "no active employee holds role_key = 'suspended'");
    } else {
      const identitySuspended = await resolveVia(suspended);
      check(
        `${suspended.full_name} is refused directly too (sanity check): suspended`,
        identitySuspended.allowed === false && identitySuspended.reason === "suspended"
      );

      const decision = decideAgentCall(
        { callerAgentKey: FAKE_CALLER, targetAgentKey: TARGET, larkOpenId: suspended.lark_open_id, email: suspended.email },
        true, // edgeExists — the caller IS allow-listed
        identitySuspended
      );
      check(
        `${suspended.full_name}: refused despite an OPEN edge — user_not_permitted (reason carried through: ${identitySuspended.reason})`,
        decision.allowed === false && decision.verdict === "user_not_permitted" && decision.identity?.reason === "suspended",
        `allowed=${decision.allowed} verdict=${decision.verdict} reason=${decision.identity?.reason}`
      );

      // THE HISTORICAL SHAPE, REPRODUCED — NOT LIVE CODE. serviceCallerExemption
      // was fixed to require a NAMED PERSON before withholding its exemption;
      // this is what routing an agent-to-agent call through the shape it used
      // to be (exempt on trusted-caller status ALONE, ignore who was named)
      // would have produced for this exact suspended person, if that caller
      // had simply not bothered to pass the person along.
      const historicalShape = serviceCallerExemption({ isServiceCaller: true, larkOpenId: null, email: null });
      check(
        "[historical bug, reproduced] treating the calling agent as trusted infrastructure with nobody named WOULD grant everything",
        historicalShape !== null && historicalShape.allowed === true && historicalShape.capabilities.size > 0,
        `allowed=${historicalShape?.allowed} capabilities=${historicalShape?.capabilities.size}`
      );
      check(
        "[shown fixed] decideAgentCall never takes that path — the SAME suspended person, named, is refused above, and an UNNAMED caller is refused too (section 7)",
        decision.allowed === false,
        "the fix is that the named person is what gets checked, not the caller's own trust level"
      );
    }
    console.log("");

    // -------------------------------------------------------------------------
    // 6. EDGE OPEN, DEPARTMENT DENIED — a different refusal reason, carried through
    // -------------------------------------------------------------------------
    console.log(`6. edge open: a real department member denied ask-permission (constructed, real row)`);
    const [member] = await rows(
      direct,
      `select e.id, e.full_name, e.role_key, e.lark_open_id, e.email
         from employees e
         join employee_departments ed on ed.employee_id = e.id
        where e.active and ed.department_key = 'maintenance' and e.role_key <> 'suspended'
        order by e.full_name limit 1`
    );
    if (!member) {
      unexercised("edge-open-but-department-denied", "no active, non-suspended employee_departments row exists");
    } else {
      const before = await resolveVia(member);
      check(`${member.full_name} reaches ${TARGET} before the deny`, before.allowed === true);

      await direct.query("savepoint s_deny");
      await direct.query(
        `insert into employee_adjustments (employee_id, capability_key, effect, reason)
         values ($1, 'department.maintenance', 'deny', 'agent-links-probe.mjs constructed case')`,
        [member.id]
      );
      const after = await resolveVia(member);
      check(
        `${member.full_name} now refused DIRECTLY: department_not_permitted (sanity check)`,
        after.allowed === false && after.reason === "department_not_permitted"
      );

      const decision = decideAgentCall(
        { callerAgentKey: FAKE_CALLER, targetAgentKey: TARGET, larkOpenId: member.lark_open_id, email: member.email },
        true,
        after
      );
      check(
        `${member.full_name}: agent-to-agent refusal carries the SAME specific reason, not a generic one`,
        decision.allowed === false && decision.verdict === "user_not_permitted" && decision.identity?.reason === "department_not_permitted",
        `verdict=${decision.verdict} reason=${decision.identity?.reason}`
      );

      await direct.query("rollback to savepoint s_deny");
      const restored = await resolveVia(member);
      check(`the deny is gone after rollback to savepoint — ${member.full_name} reaches ${TARGET} again`, restored.allowed === true);
    }
    console.log("");

    // -------------------------------------------------------------------------
    // 7. EDGE OPEN, FULLY ENTITLED — allowed, and PROVEN EQUIVALENT to a direct ask
    // -------------------------------------------------------------------------
    console.log(`7. edge open, user fully entitled: allowed, and identical to what a direct request would produce`);
    if (!entitled) {
      unexercised("edge-open-and-entitled equivalence", "no active, non-suspended employee reaches mira via role_assistants (see section 4)");
    } else {
      const directIdentity = await resolveVia(entitled);
      const decision = decideAgentCall(
        { callerAgentKey: FAKE_CALLER, targetAgentKey: TARGET, larkOpenId: entitled.lark_open_id, email: entitled.email },
        true,
        directIdentity
      );
      check(
        `${entitled.full_name}: allowed through the agent-to-agent path`,
        decision.allowed === true && decision.verdict === "allowed"
      );
      const sameTools =
        JSON.stringify([...(decision.identity?.tools?.names ?? [])].sort()) ===
        JSON.stringify([...(directIdentity.tools?.names ?? [])].sort());
      check(
        `…with the EXACT SAME tool set a direct ask would get — not a second, weaker path`,
        sameTools,
        `agent-to-agent: ${[...(decision.identity?.tools?.names ?? [])].sort().join(",")}`
      );
    }
    console.log("");

    // -------------------------------------------------------------------------
    // 8. SELF-CALL and NO-IDENTITY — refused before any row is even read
    // -------------------------------------------------------------------------
    console.log(`8. self-call and no-named-user are refused unconditionally`);
    {
      const selfDecision = decideAgentCall({ callerAgentKey: TARGET, targetAgentKey: TARGET, larkOpenId: "irrelevant" }, true, null);
      check("caller === target: self_call, regardless of edge or identity", selfDecision.allowed === false && selfDecision.verdict === "self_call");

      const noIdDecision = decideAgentCall({ callerAgentKey: FAKE_CALLER, targetAgentKey: TARGET }, true, null);
      check(
        "no larkOpenId and no email: no_user_identity, even with edgeExists=true",
        noIdDecision.allowed === false && noIdDecision.verdict === "no_user_identity"
      );

      // The dangerous version of this bug: BRAIN_ACCESS_MODE defaults to
      // allow_all, and resolveIdentity's own "unknown person" branch reads
      // that as permission. Confirm decideAgentCall's guard fires BEFORE any
      // identity would ever be looked at — passing null explicitly, the same
      // shape "nobody was ever resolved" takes in resolveAgentCall.
      const noIdEvenWithOpenEdge = decideAgentCall(
        { callerAgentKey: FAKE_CALLER, targetAgentKey: TARGET, larkOpenId: null, email: null },
        true,
        null
      );
      check(
        "unnamed caller against a REAL open edge: still no_user_identity, never allow_all's default permission",
        noIdEvenWithOpenEdge.allowed === false && noIdEvenWithOpenEdge.verdict === "no_user_identity"
      );
    }
    console.log("");
  } finally {
    await direct.query("rollback").catch(() => {});
    rolledBack = true;
  }

  // ---------------------------------------------------------------------------
  // 9. The database is exactly as it was found — re-read through PostgREST
  // ---------------------------------------------------------------------------
  console.log(`9. nothing was written`);
  {
    check("rollback executed", rolledBack);

    const { error: linksErr, data: linksData } = await db.from("assistant_links").select("caller_key,target_key");
    // Same shape as the pre-snapshot above, deliberately not `{ count:
    // "exact", head: true }` — see the comment there for why that option
    // silently returns no error against a table that does not exist.
    const { error: callsErr, data: callsData } = await db.from("assistant_calls").select("id");
    const callsCount = callsData?.length ?? null;

    if (liveApplied) {
      // 0131 was already live before this probe ran (a later run, after the
      // coordinator applied wave 9) — compare row-for-row against the
      // snapshot taken in step 0.
      if (linksErr) throw new Error(`assistant_links: ${linksErr.message}`);
      check(
        "assistant_links is unchanged by this run",
        JSON.stringify((linksData ?? []).sort()) === JSON.stringify((preLinksData ?? []).sort()),
        `before=${(preLinksData ?? []).length} after=${(linksData ?? []).length}`
      );
      if (callsErr) throw new Error(`assistant_calls: ${callsErr.message}`);
      check(
        "assistant_calls row count is unchanged by this run",
        callsCount === preCallsCount,
        `before=${preCallsCount} after=${callsCount}`
      );
    } else {
      // The ordinary case: 0131 was not live before this probe ran, so the
      // CREATE TABLE itself only ever existed inside the rolled-back
      // transaction. Proving "still absent" is the stronger claim here —
      // it confirms the rollback undid the schema change, not merely the
      // data in it.
      check(
        "assistant_links still does not exist on the live database — the CREATE TABLE was rolled back, not just its rows",
        Boolean(linksErr),
        linksErr ? linksErr.message : "(select succeeded, which means the table survived the rollback)"
      );
      check(
        "assistant_calls still does not exist on the live database — same proof, the second table",
        Boolean(callsErr),
        callsErr ? callsErr.message : "(select succeeded, which means the table survived the rollback)"
      );
    }

    const { error: asstErr, data: asstData } = await db.from("assistants").select("key").eq("key", FAKE_CALLER);
    if (asstErr) throw new Error(`assistants: ${asstErr.message}`);
    check("no probe agent row survived", (asstData ?? []).length === 0);
  }

  console.log(`\n${failures === 0 ? "OK" : "FAILED"} — ${failures} failure(s), ${notExercised} not exercised\n`);

  // CLOSE THE CONNECTION, THEN SET AN EXIT CODE — never `process.exit()` here.
  // On Windows, calling process.exit() with the pooler's TLS socket still open
  // aborts the process with a libuv assertion failure, printed AFTER every
  // check has reported `pass` — CLAUDE.md records this exact trap.
  await direct.end();
  process.exitCode = failures === 0 ? 0 : 1;
}
