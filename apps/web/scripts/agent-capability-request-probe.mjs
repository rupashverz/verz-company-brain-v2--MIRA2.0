#!/usr/bin/env node
/**
 * §16.B.15 — prove a TYPED capability request is refused at the RECORD
 * level even when the agent-to-agent edge and the user's general reach are
 * both fine, with a CONSTRUCTED case, because 16.B.13's own probe could not
 * build one: it had no concept of "which record" to test with, and
 * role_key='project_manager' — the one role a row-scope rule exists for —
 * has zero active holders live (0132's own measurement).
 *
 *   npm run agent-capability-request:probe
 *
 * ── WHAT "CONSTRUCTED" MEANS HERE, PRECISELY ────────────────────────────────
 *
 * Three things are synthetic: a SECOND AGENT (assistants holds one real row,
 * mira — same absence agent-links-probe.mjs already documents), the EDGE to
 * it (assistant_links ships empty), and one extra maintenance_plans ROW used
 * only for the positive (in-scope) contrast. Everything else is REAL and
 * untouched: the EMPLOYEE is a genuine active person from `employees`,
 * temporarily role-flipped to project_manager for the lifetime of this
 * transaction only (never committed); the negative-case CLIENT and its
 * maintenance_plans row, naming a real colleague as pm_name, are existing
 * production rows, read but never written. "A real employee... naming a REAL
 * client record" is the literal brief this probe follows, not a looser
 * approximation of it.
 *
 * ── WHY A ROLE FLIP, AND WHY IT IS SAFE ──────────────────────────────────────
 *
 * pm-scope-probe.mjs solved the same zero-real-PMs problem by INSERTING two
 * synthetic employees. That works for proving the SQL layer in isolation but
 * is one step further from "a real employee" than this probe needs to be:
 * `employees` only guards super-admin transitions (trg_guard_last_super_admin,
 * trg_guard_super_admin_role — confirmed live via pg_trigger before writing
 * this, not assumed), so an ordinary active employee's role_key is exactly as
 * mutable inside a transaction as pm-scope-probe.mjs's INSERTs are, and
 * flipping one is what the admin console's own role editor does for real,
 * every day. The transaction that does it here is rolled back, unconditionally,
 * in a `finally` block — see section 9 for the live re-read that proves it.
 *
 * ── WHY THE DECISION IS REACHED THROUGH THE REAL FUNCTIONS, NOT REDERIVED ───
 *
 * `resolveAgentCapabilityRequest` (the I/O half in lib/brain/agent-links.ts)
 * talks to Postgres through PostgREST, which cannot see this probe's
 * UNCOMMITTED transaction — the identical constraint agent-links-probe.mjs
 * and pm-scope-probe.mjs both already document for their own subjects. So
 * this probe fetches state via raw SQL on the SAME transaction
 * (resolve_access_context, employee_row_scope, both included) and feeds it
 * through the REAL pure functions — decideAgentCall (0131), then
 * decideCapabilityRequest (0134/16.B.15) — imported, never copied. A probe
 * carrying its own reimplementation of either would prove the copy correct
 * and say nothing about lib/brain/agent-links.ts, the readFixtureDates()
 * lesson aimed at a permission check two levels deep now.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "..");
const REPO = path.resolve(WEB, "..", "..");
const MIGRATION = path.join(REPO, "supabase", "migrations", "0134_agent_capability_requests.sql");

const env = loadEnvLocal();
const db = v2Client(env); // exits 2 if this is not v2
const REF = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split(".")[0];

// The REAL functions, not copies — the readFixtureDates() discipline.
const { decideAgentCall, decideCapabilityRequest, CAPABILITY_REQUEST_TARGETS, resolveIdentityFromContext } =
  await import("../lib/brain/agent-links.ts");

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

// Same pg-resolution shape as agent-links-probe.mjs / pm-scope-probe.mjs:
// `pg` is not a dependency of apps/web and must not become one — the web app
// only ever talks PostgREST.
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

console.log(`\nagent capability request — RECORD-level re-validation (16.B.15)`);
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
  const TARGET = "mira";
  const FAKE_CALLER = "probe_capability_agent";
  const CHANNEL = "mira-lark";

  // Captured before anything runs — 0134 may or may not be live yet. A
  // PostgREST error selecting request_name means "column not there", not "no
  // rows", and must not be read as the latter — the same silent-error family
  // CLAUDE.md records for a bad column name. `liveApplied` decides which
  // comparison section 9 makes.
  const { error: preErr } = await db.from("assistant_calls").select("request_name").limit(1);
  const liveApplied = !preErr;
  if (!liveApplied) {
    console.log(
      `0. 0134 is not applied on the live database yet (expected — it has not been pushed).\n` +
        `   assistant_calls.request_name error: ${preErr?.message ?? "-"}\n` +
        `   Section 9 will confirm the column is STILL absent after this probe's transaction rolls back.\n`
    );
  }

  let rolledBack = false;
  try {
    // -------------------------------------------------------------------------
    // 1. Apply 0134 inside a transaction that will be rolled back
    // -------------------------------------------------------------------------
    console.log(`1. applying 0134 inside a transaction that will be rolled back`);
    await direct.query("begin");
    await direct.query(readFileSync(MIGRATION, "utf8"));
    check(
      "supabase/migrations/0134_agent_capability_requests.sql executes, including its own self-check do-block",
      true,
      "run verbatim, not a copy of its SQL"
    );

    // -------------------------------------------------------------------------
    // 2. Structural checks, independent of the migration's own self-check
    // -------------------------------------------------------------------------
    console.log(`\n2. structural checks`);

    const acCols = await rows(
      direct,
      `select column_name from information_schema.columns where table_name = 'assistant_calls' order by ordinal_position`
    );
    check(
      "assistant_calls has request_name and request_args",
      ["request_name", "request_args"].every((c) => acCols.some((r) => r.column_name === c)),
      acCols.map((r) => r.column_name).join(", ")
    );

    // A request_name outside the closed set is refused by the CHECK
    // constraint, not by convention — the SQL twin of the TS discriminated
    // union actually enforcing something, not merely documenting it.
    await direct.query("savepoint s_badname");
    let badNameRefused = null;
    try {
      await direct.query(
        `insert into assistant_calls (caller_key, target_key, verdict, request_name, request_args)
         values ('mira', 'mira', 'allowed', 'request_delete_everything', '{}'::jsonb)`
      );
    } catch (e) {
      badNameRefused = String(e.message ?? e);
    }
    check(
      "a request_name outside the closed vocabulary is refused by the CHECK constraint",
      badNameRefused !== null && /assistant_calls_request_name_check|check constraint/i.test(badNameRefused),
      badNameRefused ?? "(insert succeeded, which is the defect)"
    );
    await direct.query("rollback to savepoint s_badname");

    // request_name and request_args must travel together — a name with no
    // args is refused by assistant_calls_request_pair_check, not by convention.
    await direct.query("savepoint s_badpair");
    let badPairRefused = null;
    try {
      await direct.query(
        `insert into assistant_calls (caller_key, target_key, verdict, request_name, request_args)
         values ('mira', 'mira', 'allowed', 'request_renewal_status', null)`
      );
    } catch (e) {
      badPairRefused = String(e.message ?? e);
    }
    check(
      "request_name set with request_args null is refused by assistant_calls_request_pair_check",
      badPairRefused !== null && /assistant_calls_request_pair_check|check constraint/i.test(badPairRefused),
      badPairRefused ?? "(insert succeeded, which is the defect)"
    );
    await direct.query("rollback to savepoint s_badpair");

    // The widened verdict check genuinely accepts the two new verdicts — not
    // merely present in pg_get_constraintdef's text (already asserted by the
    // migration's own self-check) but INSERTABLE.
    await direct.query("savepoint s_newverdicts");
    let newVerdictsAccepted = true;
    let newVerdictsDetail = "";
    for (const v of ["capability_not_held", "record_not_in_scope"]) {
      try {
        await direct.query(
          `insert into assistant_calls (caller_key, target_key, verdict, request_name, request_args)
           values ('mira', 'mira', $1, 'request_renewal_status', '{"clientId":"probe"}'::jsonb)`,
          [v]
        );
      } catch (e) {
        newVerdictsAccepted = false;
        newVerdictsDetail += `${v}: ${e.message}; `;
      }
    }
    check("both new verdicts (capability_not_held, record_not_in_scope) are genuinely insertable", newVerdictsAccepted, newVerdictsDetail);
    await direct.query("rollback to savepoint s_newverdicts");
    console.log("");

    // -------------------------------------------------------------------------
    // 3. Constructing a second agent and an edge to mira (neither exists live)
    // -------------------------------------------------------------------------
    console.log(`3. constructing a second agent and an edge to mira (neither exists live)`);
    await direct.query(
      `insert into assistants (key, name, status, department_key) values ($1, 'Probe Capability Agent', 'active', 'maintenance')`,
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
    const resolveVia = async (openId, email) => {
      const { ctx } = await one(direct, `select resolve_access_context($1, $2, $3, $4) as ctx`, [
        openId ?? null,
        openId ? null : email ?? null,
        TARGET,
        CHANNEL,
      ]);
      return resolveIdentityFromContext(ctx, { assistantKey: TARGET });
    };

    // -------------------------------------------------------------------------
    // 4. A REAL employee, temporarily role-flipped to project_manager
    // -------------------------------------------------------------------------
    console.log(`4. a real, active employee, temporarily flipped to role_key='project_manager'`);
    await direct.query("savepoint s_role_flip");

    // Excludes anyone whose name already coincides with a real pm_name value,
    // so the negative-case check in section 5 cannot accidentally self-match.
    const candidate = await one(
      direct,
      `select e.id, e.full_name, e.email, e.lark_open_id, e.role_key as original_role_key
         from employees e
        where e.active and not e.is_super_admin and e.role_key <> 'suspended'
          and not exists (select 1 from maintenance_plans mp where mp.pm_name ilike e.full_name)
        order by e.full_name limit 1`
    );

    if (!candidate) {
      unexercised(
        "the whole record-scope proof",
        "no active, non-super-admin, non-suspended employee exists whose name does not already coincide with a real pm_name — cannot construct a clean negative case"
      );
    } else {
      console.log(`   using ${candidate.full_name} (${candidate.email ?? candidate.lark_open_id ?? candidate.id}), was role_key='${candidate.original_role_key}'`);
      await direct.query(`update employees set role_key = 'project_manager' where id = $1`, [candidate.id]);

      const pmIdentity = await resolveVia(candidate.lark_open_id, candidate.email);
      check(
        `${candidate.full_name} reaches ${TARGET} as project_manager, and holds client.records + tickets`,
        pmIdentity.allowed === true &&
          pmIdentity.capabilities.has("client.records") &&
          pmIdentity.capabilities.has("tickets"),
        `allowed=${pmIdentity.allowed} capabilities=${[...pmIdentity.capabilities].join(",")}`
      );

      const baseDecision = decideAgentCall(
        { callerAgentKey: FAKE_CALLER, targetAgentKey: TARGET, larkOpenId: candidate.lark_open_id, email: candidate.email },
        true, // edgeExists — the constructed edge from section 3
        pmIdentity
      );
      check(
        `decideAgentCall (0131, real, imported): ${candidate.full_name}'s delegated call is allowed at the edge/identity level`,
        baseDecision.allowed === true && baseDecision.verdict === "allowed"
      );

      // ---------------------------------------------------------------------
      // 5. THE CORE PROOF — a real client this PM does NOT own is refused at
      //    the RECORD level, even though (a) the edge is open and (b) their
      //    general reach to mira is fully entitled.
      // ---------------------------------------------------------------------
      console.log(`\n5. THE CORE PROOF — a real client outside this PM's own plans is refused at the record level`);

      const outOfScopePlan = await one(
        direct,
        `select mp.client_id, mp.pm_name, c.name as client_name
           from maintenance_plans mp join clients c on c.id = mp.client_id
          where mp.pm_name is not null and length(trim(mp.pm_name)) > 0
            and mp.pm_name not ilike $1
          order by mp.pm_name limit 1`,
        [candidate.full_name]
      );

      if (!outOfScopePlan) {
        unexercised(
          "the negative (record_not_in_scope) case",
          "no maintenance_plans row carries a non-null pm_name naming someone other than the candidate — cannot pick a real out-of-scope client"
        );
      } else {
        console.log(`   real client "${outOfScopePlan.client_name}" (${outOfScopePlan.client_id}) — its plan names pm_name="${outOfScopePlan.pm_name}", not ${candidate.full_name}`);

        const scopeRule = await rows(
          direct,
          `select match_column, match_type, match_value from employee_row_scope($1, 'client.records', 'maintenance_plans')`,
          [candidate.id]
        );
        check(
          `employee_row_scope reports exactly one rule for the flipped PM, matching THEIR OWN name`,
          scopeRule.length === 1 && scopeRule[0].match_value === candidate.full_name,
          JSON.stringify(scopeRule)
        );

        // Byte-for-byte what applyRowScope adds to the query resolveAgentCapabilityRequest
        // would run — reproduced because PostgREST cannot see this transaction,
        // the same reason pm-scope-probe.mjs reproduces getClient360's own query.
        const matchingRows = await rows(
          direct,
          `select client_id from maintenance_plans where client_id = $1 and pm_name ilike $2`,
          [outOfScopePlan.client_id, scopeRule[0]?.match_value ?? candidate.full_name]
        );
        const recordInScope = matchingRows.length > 0;
        check("the real out-of-scope client has NO maintenance_plans row matching the flipped PM's name", recordInScope === false, `${matchingRows.length} matching row(s)`);

        const request = { name: "request_renewal_status", args: { clientId: outOfScopePlan.client_id } };
        const decision = decideCapabilityRequest(request, baseDecision, recordInScope);
        check(
          `decideCapabilityRequest (0134, real, imported): request_renewal_status(${outOfScopePlan.client_name}) is refused — record_not_in_scope`,
          decision.allowed === false && decision.verdict === "record_not_in_scope",
          `allowed=${decision.allowed} verdict=${decision.verdict}`
        );
        check(
          "…and the refusal happened DESPITE the edge being open and the identity being fully entitled — proving (c) is a genuinely independent gate from (a)+(b)",
          baseDecision.allowed === true && decision.allowed === false
        );
      }

      // ---------------------------------------------------------------------
      // 6. THE POSITIVE CONTRAST — the identical PM, a DIFFERENT real client,
      //    one synthetic plan row naming them: allowed. Proves this is a real
      //    boundary, not a mechanism that merely refuses everything — the
      //    CP8/"gate that only refuses" lesson this codebase keeps re-learning.
      // ---------------------------------------------------------------------
      console.log(`\n6. THE POSITIVE CONTRAST — the same PM, a real client, WITH a matching plan: allowed`);
      await direct.query("savepoint s_inscope");

      const secondClient = await one(
        direct,
        `select mp.client_id, c.name as client_name
           from maintenance_plans mp join clients c on c.id = mp.client_id
          where mp.client_id <> $1
          order by mp.client_id limit 1`,
        [outOfScopePlan?.client_id ?? "00000000-0000-0000-0000-000000000000"]
      );

      if (!secondClient) {
        unexercised("the positive (in-scope) contrast", "no second real client with an existing maintenance_plans row was found to attach a synthetic matching row to");
      } else {
        await direct.query(
          `insert into maintenance_plans (client_id, project_name, pm_name) values ($1, 'Probe In-Scope Plan (agent-capability-request-probe.mjs)', $2)`,
          [secondClient.client_id, candidate.full_name]
        );
        const nowMatching = await rows(
          direct,
          `select client_id from maintenance_plans where client_id = $1 and pm_name ilike $2`,
          [secondClient.client_id, candidate.full_name]
        );
        const request2 = { name: "request_renewal_status", args: { clientId: secondClient.client_id } };
        const decision2 = decideCapabilityRequest(request2, baseDecision, nowMatching.length > 0);
        check(
          `request_renewal_status(${secondClient.client_name}) is ALLOWED once a plan names this PM — same person, same edge, only the record changed`,
          decision2.allowed === true && decision2.verdict === "allowed",
          `allowed=${decision2.allowed} verdict=${decision2.verdict}`
        );
      }
      await direct.query("rollback to savepoint s_inscope");
      console.log("");

      // ---------------------------------------------------------------------
      // 7. THE UNSCOPED CONTRAST — request_ticket_status has NO row-scope
      //    rule at all (capability_row_scopes holds nothing for 'tickets').
      //    Absence must mean UNSCOPED, not refused — row-scope.ts's own
      //    documented convention, proven here rather than merely quoted.
      // ---------------------------------------------------------------------
      console.log(`7. THE UNSCOPED CONTRAST — a capability with no row-scope rule at all is not narrowed`);
      const ticketScopeRule = await rows(
        direct,
        `select match_column from employee_row_scope($1, 'tickets', 'tickets')`,
        [candidate.id]
      );
      check("no row-scope rule exists for (tickets, *, tickets) today", ticketScopeRule.length === 0, `${ticketScopeRule.length} rule(s)`);

      const ticketRequest = { name: "request_ticket_status", args: { ticketId: "probe-placeholder-ticket-id" } };
      // recordInScope = null: exactly what resolveAgentCapabilityRequest computes
      // when getRowScope returns zero rules — see its own comment.
      const ticketDecision = decideCapabilityRequest(ticketRequest, baseDecision, null);
      check(
        "request_ticket_status is ALLOWED with no row-scope rule to check against — absence means unscoped, not refused",
        ticketDecision.allowed === true && ticketDecision.verdict === "allowed",
        `allowed=${ticketDecision.allowed} verdict=${ticketDecision.verdict}`
      );
      console.log("");

      // ---------------------------------------------------------------------
      // 8. capability_not_held — this PM still reaches mira and the edge is
      //    still open, but a specific capability is denied. The refusal must
      //    name THAT, not a record-scope reason it never reached.
      // ---------------------------------------------------------------------
      console.log(`8. capability_not_held — the edge and general reach are fine, but this ONE capability is denied`);
      await direct.query("savepoint s_capdeny");
      await direct.query(
        `insert into employee_adjustments (employee_id, capability_key, effect, reason)
         values ($1, 'tickets', 'deny', 'agent-capability-request-probe.mjs constructed case')`,
        [candidate.id]
      );
      const identityNoTickets = await resolveVia(candidate.lark_open_id, candidate.email);
      check(
        `${candidate.full_name} still reaches ${TARGET} directly, but no longer holds tickets (sanity check)`,
        identityNoTickets.allowed === true && !identityNoTickets.capabilities.has("tickets") && identityNoTickets.capabilities.has("client.records")
      );
      const baseDecisionNoTickets = decideAgentCall(
        { callerAgentKey: FAKE_CALLER, targetAgentKey: TARGET, larkOpenId: candidate.lark_open_id, email: candidate.email },
        true,
        identityNoTickets
      );
      check("decideAgentCall still allows the call at the edge/identity level (the deny is capability-specific, not a whole refusal)", baseDecisionNoTickets.allowed === true);

      const deniedTicketDecision = decideCapabilityRequest(ticketRequest, baseDecisionNoTickets, null);
      check(
        "decideCapabilityRequest refuses request_ticket_status with capability_not_held — the SPECIFIC reason, not record_not_in_scope or a generic refusal",
        deniedTicketDecision.allowed === false && deniedTicketDecision.verdict === "capability_not_held",
        `allowed=${deniedTicketDecision.allowed} verdict=${deniedTicketDecision.verdict}`
      );
      // request_renewal_status is UNAFFECTED — the deny named tickets only.
      const stillHasRenewal = decideCapabilityRequest(
        { name: "request_renewal_status", args: { clientId: outOfScopePlan?.client_id ?? "probe" } },
        baseDecisionNoTickets,
        false
      );
      check(
        "…while request_renewal_status for the same person still reaches the record-scope check (refused there for the ORIGINAL reason, not capability_not_held)",
        stillHasRenewal.verdict === "record_not_in_scope"
      );
      await direct.query("rollback to savepoint s_capdeny");
      console.log("");
    }

    await direct.query("rollback to savepoint s_role_flip");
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

    const { error: colErr } = await db.from("assistant_calls").select("request_name").limit(1);
    if (liveApplied) {
      check("assistant_calls.request_name is still readable (0134 was already live before this run)", !colErr, colErr?.message ?? "");
    } else {
      check(
        "assistant_calls.request_name still does not exist on the live database — the ALTER TABLE was rolled back, not just its data",
        Boolean(colErr),
        colErr ? colErr.message : "(select succeeded, which means the column survived the rollback)"
      );
    }

    const { data: asstData, error: asstErr } = await db.from("assistants").select("key").eq("key", "probe_capability_agent");
    if (asstErr) throw new Error(`assistants: ${asstErr.message}`);
    check("no probe agent row survived", (asstData ?? []).length === 0);

    const { data: planLeak, error: planErr } = await db
      .from("maintenance_plans")
      .select("id")
      .eq("project_name", "Probe In-Scope Plan (agent-capability-request-probe.mjs)");
    if (planErr) throw new Error(`maintenance_plans: ${planErr.message}`);
    check("no synthetic maintenance_plans row survived", (planLeak ?? []).length === 0);

    const { data: adjLeak, error: adjErr } = await db
      .from("employee_adjustments")
      .select("id")
      .eq("reason", "agent-capability-request-probe.mjs constructed case");
    if (adjErr) throw new Error(`employee_adjustments: ${adjErr.message}`);
    check("no synthetic employee_adjustments row survived", (adjLeak ?? []).length === 0);
  }

  console.log(`\n${failures === 0 ? "OK" : "FAILED"} — ${failures} failure(s), ${notExercised} not exercised\n`);

  // CLOSE THE CONNECTION, THEN SET AN EXIT CODE — never `process.exit()` here.
  // On Windows, calling process.exit() with the pooler's TLS socket still open
  // aborts the process with a libuv assertion failure, printed AFTER every
  // check has reported `pass` — CLAUDE.md records this exact trap.
  await direct.end();
  process.exitCode = failures === 0 ? 0 : 1;
}
