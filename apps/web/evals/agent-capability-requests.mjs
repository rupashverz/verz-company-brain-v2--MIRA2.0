#!/usr/bin/env node
/**
 * §16.B.15 — does a TYPED capability request compose 16.B.13's edge/identity
 * check with 16.B.14's row-scope mechanism correctly, over every branch
 * `decideCapabilityRequest` can take, plus the vocabulary agreement between
 * the TS discriminated union and migration 0134's SQL CHECK constraint, plus
 * a light live wiring check?
 *
 *   node evals/agent-capability-requests.mjs
 *   node evals/agent-capability-requests.mjs --require-db      # fail if 0134 has not been applied
 *   node evals/agent-capability-requests.mjs --prove-failure   # must exit 1
 *
 * ── THE HONEST LIMIT OF THIS SUITE, STATED FIRST ────────────────────────────
 *
 * Same limit evals/agent-links.mjs already states for level 4, one layer up:
 * VERZ HAS ONE REAL AGENT and ZERO real project_manager-role employees, so no
 * LIVE query anywhere can produce a real record_not_in_scope refusal — that
 * needs a second agent AND a role-scoped person, neither of which exists.
 * That is proven with constructed data instead, in
 * agent-capability-request-probe.mjs, inside a transaction that is rolled
 * back. Calling its absence here a pass would be the CP8 failure this repo
 * has already been bitten by twice: vacuous corroboration from a signal that
 * was never present. What THIS suite exercises for real: decideCapabilityRequest's
 * branch order, in memory, exhaustively; the TS/SQL vocabulary agreement,
 * against the live schema when 0134 is applied; and the small slice of the
 * real I/O path that needs no synthetic data at all (self_call, no_user_identity,
 * a real edge lookup that correctly finds nothing).
 *
 * ── WHY THE RULE IS IMPORTED RATHER THAN RESTATED ───────────────────────────
 *
 * decideCapabilityRequest and resolveAgentCapabilityRequest live in
 * lib/brain/agent-links.ts and are the SAME functions any real caller would
 * use. A suite that reimplemented "what counts as a refusal" would prove the
 * suite agrees with itself — the readFixtureDates() failure, aimed at a
 * permission gate one level up from where evals/agent-links.mjs already aimed
 * it, and two levels up from where it started.
 */
import { loadEnvLocal, v2Client } from "../scripts/corpus-measure.mjs";

const {
  decideCapabilityRequest,
  resolveAgentCapabilityRequest,
  AGENT_CAPABILITY_REQUEST_NAMES,
  CAPABILITY_REQUEST_TARGETS,
} = await import("../lib/brain/agent-links.ts");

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

console.log("\n16.B.15 — A TYPED CAPABILITY REQUEST, COMPOSING 16.B.13 + 16.B.14\n");

// ---------------------------------------------------------------------------
// Section 1 — THE VOCABULARY ITSELF
// ---------------------------------------------------------------------------
section("THE CLOSED VOCABULARY — shape, not just names");

ok(
  "AGENT_CAPABILITY_REQUEST_NAMES holds exactly the three designed requests",
  JSON.stringify([...AGENT_CAPABILITY_REQUEST_NAMES].sort()) ===
    JSON.stringify(["request_client_summary", "request_renewal_status", "request_ticket_status"]),
  [...AGENT_CAPABILITY_REQUEST_NAMES].sort().join(", "),
);

ok(
  "CAPABILITY_REQUEST_TARGETS has exactly one entry per vocabulary name — no orphaned mapping, no unmapped name",
  JSON.stringify(Object.keys(CAPABILITY_REQUEST_TARGETS).sort()) === JSON.stringify([...AGENT_CAPABILITY_REQUEST_NAMES].sort()),
  Object.keys(CAPABILITY_REQUEST_TARGETS).sort().join(", "),
);

ok(
  "request_renewal_status and request_client_summary target the SAME (capability, table) pair — the one 0132 seeded a real row-scope rule for",
  CAPABILITY_REQUEST_TARGETS.request_renewal_status.capabilityKey === "client.records" &&
    CAPABILITY_REQUEST_TARGETS.request_renewal_status.tableName === "maintenance_plans" &&
    CAPABILITY_REQUEST_TARGETS.request_client_summary.capabilityKey === "client.records" &&
    CAPABILITY_REQUEST_TARGETS.request_client_summary.tableName === "maintenance_plans",
);

ok(
  "request_ticket_status targets a DIFFERENT capability and table — proving the vocabulary is not one case wearing three names",
  CAPABILITY_REQUEST_TARGETS.request_ticket_status.capabilityKey === "tickets" &&
    CAPABILITY_REQUEST_TARGETS.request_ticket_status.tableName === "tickets",
);

// ---------------------------------------------------------------------------
// Section 2 — THE RULE, in memory — every branch decideCapabilityRequest can take
// ---------------------------------------------------------------------------
section("THE RULE, in memory — every branch decideCapabilityRequest can take");

const RENEWAL_REQUEST = { name: "request_renewal_status", args: { clientId: "11111111-1111-1111-1111-111111111111" } };
const TICKET_REQUEST = { name: "request_ticket_status", args: { ticketId: "22222222-2222-2222-2222-222222222222" } };

/** A minimal, valid, ALLOWED AgentCallDecision — the shape resolveAgentCall (0131) produces, overridden per case. */
function allowedBase(capabilities) {
  return {
    allowed: true,
    verdict: "allowed",
    identity: {
      employee: { id: "00000000-0000-0000-0000-0000000000e1", full_name: "Probe Person", email: "probe@example.com", role_key: "project_manager", is_super_admin: false },
      capabilities: new Set(capabilities),
      isServiceCaller: false,
      allowed: true,
    },
  };
}
function refusedBase(verdict) {
  return { allowed: false, verdict };
}

// -- a refusal from decideAgentCall (0131) passes straight through, verdict AND identity unchanged --
for (const verdict of ["no_user_identity", "self_call", "edge_not_allowed", "user_not_permitted"]) {
  const base = refusedBase(verdict);
  const d = decideCapabilityRequest(RENEWAL_REQUEST, base, true /* recordInScope, deliberately TRUE — must not matter */);
  ok(
    `base refusal '${verdict}' passes straight through regardless of recordInScope — 16.B.13's gates are never overridden by 16.B.15's`,
    d.allowed === false && d.verdict === verdict && d.request === RENEWAL_REQUEST,
    `verdict=${d.verdict}`,
  );
}

// -- allowed=true with no identity is a caller-bug shape, fails closed rather than reading a capability off nothing --
{
  const d = decideCapabilityRequest(RENEWAL_REQUEST, { allowed: true, verdict: "allowed" }, null);
  ok("base.allowed=true with NO identity: fails closed to user_not_permitted, never reads a capability off nothing", d.allowed === false && d.verdict === "user_not_permitted");
}

// -- capability_not_held wins over recordInScope, and is checked PER REQUEST NAME, not globally --
{
  const base = allowedBase(["client.records"]); // holds client.records, NOT tickets
  const d = decideCapabilityRequest(TICKET_REQUEST, base, true /* recordInScope TRUE — must not matter, capability check comes first */);
  ok(
    "identity lacks the SPECIFIC capability this request needs (tickets): capability_not_held, even with recordInScope=true",
    d.allowed === false && d.verdict === "capability_not_held",
    `verdict=${d.verdict}`,
  );
  const d2 = decideCapabilityRequest(RENEWAL_REQUEST, base, null);
  ok(
    "…while the SAME identity's request_renewal_status (client.records IS held) is not refused on capability grounds",
    d2.verdict !== "capability_not_held",
    `verdict=${d2.verdict}`,
  );
}

// -- recordInScope=false refuses only once the capability IS held --
{
  const base = allowedBase(["client.records", "tickets"]);
  const d = decideCapabilityRequest(RENEWAL_REQUEST, base, false);
  ok("capability held, recordInScope=false: record_not_in_scope", d.allowed === false && d.verdict === "record_not_in_scope");
}

// -- recordInScope=null (no row-scope rule at all) is UNSCOPED, not refused — row-scope.ts's own convention --
{
  const base = allowedBase(["client.records", "tickets"]);
  const d = decideCapabilityRequest(RENEWAL_REQUEST, base, null);
  ok("capability held, recordInScope=null (no rule applies): allowed — absence means unscoped, not refused", d.allowed === true && d.verdict === "allowed");
}

// -- recordInScope=true (a rule applies AND matches): allowed --
{
  const base = allowedBase(["client.records", "tickets"]);
  const d = decideCapabilityRequest(RENEWAL_REQUEST, base, true);
  ok("capability held, recordInScope=true (a rule applies and matches): allowed", d.allowed === true && d.verdict === "allowed");
}

// -- the identity object is carried through on every branch, refusal or allow --
{
  const base = allowedBase(["client.records"]);
  const d = decideCapabilityRequest(RENEWAL_REQUEST, base, false);
  ok("identity is carried through on a record_not_in_scope refusal, not dropped", d.identity === base.identity);
}

console.log("");
section("THE VERDICT PRIORITY — capability_not_held is checked BEFORE record scope, deterministically");
// A naive implementation might check row-scope first and only then capability,
// which would misreport WHY a call was refused when both are true at once —
// the same "specific reason, not a generic one" discipline 0131's own suite
// applies to department_not_permitted vs agent_not_permitted.
{
  const base = allowedBase(["client.records"]); // no tickets
  const d = decideCapabilityRequest(TICKET_REQUEST, base, false); // ALSO out of scope, if it were checked
  ok(
    "when BOTH capability_not_held and record_not_in_scope would apply, the verdict is capability_not_held — the coarser gate reports first",
    d.verdict === "capability_not_held",
    `verdict=${d.verdict}`,
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// Section 3 — the live half
// ═══════════════════════════════════════════════════════════════════════════
section("THE LIVE DATABASE");

const env = loadEnvLocal();
const hasCredentials = Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);
let sb = null;
let applied = hasCredentials;
if (hasCredentials) {
  sb = v2Client(env);
  // A plain select, NOT `{ count: "exact", head: true }` — agent-links-probe.mjs's
  // own finding: that option returns `error: null` even against a column that
  // does not exist, which would read "0134 not applied" as "applied, 0 rows".
  const { error } = await sb.from("assistant_calls").select("request_name").limit(1);
  if (error) applied = false;
}

if (!hasCredentials) {
  console.log("  SKIPPED (vocabulary-agreement + row-scoped live checks) — no Supabase credentials in this environment (expected in CI).");
  console.log("  Nothing below was checked against the live schema. This run says nothing about it,");
  console.log("  and reporting it as a pass would be the vacuous corroboration CP8 names.");
  if (REQUIRE_DB) {
    console.log("  --require-db was passed, so this counts as a failure.");
    fail++;
  }
} else {
  if (!applied) {
    console.log("  SKIPPED (vocabulary-agreement check) — migration 0134 has not been applied to this database.");
    if (REQUIRE_DB) {
      console.log("  --require-db was passed, so this counts as a failure.");
      fail++;
    }
  } else {
    // THE TWO INDEPENDENTLY-CHECKED COPIES, RE-COMPARED — migration 0134's own
    // promise: "change one, change the other; the eval asserts they still
    // agree." Read from pg_get_constraintdef via a thin RPC would need a new
    // database function this lane may not add outside its own migration
    // scope, so this reads the same fact PostgREST already exposes: an insert
    // of every name the TS union claims must succeed, and one outside it must
    // fail — the constraint's behaviour, not a parse of its text.
    let allNamesAccepted = true;
    let acceptedDetail = "";
    for (const name of AGENT_CAPABILITY_REQUEST_NAMES) {
      const { error } = await sb
        .from("assistant_calls")
        .insert({ caller_key: "mira", target_key: "mira", verdict: "allowed", request_name: name, request_args: { probe: true } })
        .select("id")
        .single();
      // Written for real, then deleted immediately — see note below on why
      // this is acceptable on this one append-only-in-practice table.
      if (error) {
        allNamesAccepted = false;
        acceptedDetail += `${name}: ${error.message}; `;
      } else {
        await sb.from("assistant_calls").delete().eq("caller_key", "mira").eq("target_key", "mira").eq("request_name", name).eq("verdict", "allowed");
      }
    }
    ok("every name AGENT_CAPABILITY_REQUEST_NAMES claims is accepted by the live CHECK constraint", allNamesAccepted, acceptedDetail);

    const { error: rejectErr } = await sb
      .from("assistant_calls")
      .insert({ caller_key: "mira", target_key: "mira", verdict: "allowed", request_name: "request_not_in_the_ts_union", request_args: { probe: true } });
    ok(
      "a name OUTSIDE the TS union is rejected by the live CHECK constraint — the two vocabularies cannot silently diverge in either direction",
      Boolean(rejectErr),
      rejectErr ? rejectErr.message : "(insert succeeded, which means the constraint no longer matches the TS union)",
    );

    console.log(
      "  (this section writes rows to assistant_calls and deletes them immediately — a logging table with no reader depending on absence, matching how npm run eval:agent-links's LIVE section already writes real self_call/no_user_identity rows to it without cleanup; this section cleans up only because it can, not because leaving rows would break anything)",
    );
  }

  // THE LIVE WIRING CHECK — resolveAgentCapabilityRequest's actual Supabase
  // queries (resolveAgentCall's own tables, the resolve_access_context RPC)
  // against real PostgREST, not the pure function. Every scenario below
  // terminates BEFORE any row-scope lookup, which is the only way to exercise
  // this end-to-end with no fake data: a self_call or no_user_identity or
  // edge_not_allowed verdict is a TRUE fact about this eval run, not invented.
  const selfCallLive = await resolveAgentCapabilityRequest(sb, RENEWAL_REQUEST, {
    callerAgentKey: "mira",
    targetAgentKey: "mira",
    larkOpenId: "ol_whoever",
  });
  ok(
    "resolveAgentCapabilityRequest, LIVE: self-call refused without touching row-scope, and the request is carried on the decision",
    selfCallLive.allowed === false && selfCallLive.verdict === "self_call" && selfCallLive.request === RENEWAL_REQUEST,
  );

  const noIdLive = await resolveAgentCapabilityRequest(sb, TICKET_REQUEST, {
    callerAgentKey: "mira",
    targetAgentKey: "nonexistent_target_probe_capreq",
  });
  ok(
    "resolveAgentCapabilityRequest, LIVE: no named user refused before any table is queried",
    noIdLive.allowed === false && noIdLive.verdict === "no_user_identity",
  );

  // Exercises the REAL assistant_links round trip over PostgREST — assistant_links
  // ships empty (0131's own contract) and no real edge exists to any target
  // other than mira today, so this is a true, not invented, edge_not_allowed.
  const edgeLookupLive = await resolveAgentCapabilityRequest(sb, RENEWAL_REQUEST, {
    callerAgentKey: "mira",
    targetAgentKey: "mira_second_probe_target_capreq_not_real",
    larkOpenId: "ol_probe_edge_lookup_capreq",
  });
  ok(
    "resolveAgentCapabilityRequest, LIVE: a real assistant_links round trip over PostgREST finds no edge and refuses before row-scope",
    edgeLookupLive.allowed === false && edgeLookupLive.verdict === "edge_not_allowed",
    `verdict=${edgeLookupLive.verdict}`,
  );

  notExercised.push(
    "a real `allowed`, `record_not_in_scope` or `capability_not_held` verdict from resolveAgentCapabilityRequest, LIVE, with edgeExists=true and a real project_manager — needs a second real agent AND an active project_manager-role employee, neither of which exists (0132's own measurement: zero holders); proven with a constructed second agent and a temporarily role-flipped real employee instead, inside a rolled-back transaction, in agent-capability-request-probe.mjs sections 5-8",
  );
}

// ═══════════════════════════════════════════════════════════════════════════
if (PROVE_FAILURE) {
  section("--prove-failure — the suite must be able to fail");
  // A record out of scope must refuse. Assert the OPPOSITE deliberately, so
  // this section only passes if decideCapabilityRequest is actually broken.
  const base = allowedBase(["client.records", "tickets"]);
  const d = decideCapabilityRequest(RENEWAL_REQUEST, base, false);
  ok("[injected] an out-of-scope record's request is allowed", d.allowed === true, `actually allowed=${d.allowed} verdict=${d.verdict}`);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (notExercised.length) {
  console.log("\nNOT EXERCISED (constructed or in-memory only, never observed live):");
  for (const n of notExercised) console.log(`  · ${n}`);
}
console.log("");

// `process.exitCode`, NEVER `process.exit()` — the Windows/libuv trap this
// repo has already hit once with a Supabase keep-alive socket still closing.
process.exitCode = fail === 0 ? 0 : 1;
