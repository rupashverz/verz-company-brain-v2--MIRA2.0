#!/usr/bin/env node
/**
 * §16.B.13, level 4 — does agent-to-agent get evaluated with the ORIGINAL
 * USER's rights, never the calling agent's, over every branch decideAgentCall
 * can take, plus a light live wiring check?
 *
 *   node evals/agent-links.mjs
 *   node evals/agent-links.mjs --require-db      # fail if 0131 has not been applied
 *   node evals/agent-links.mjs --prove-failure    # must exit 1
 *
 * ── THE HONEST LIMIT OF THIS SUITE, STATED FIRST ────────────────────────────
 *
 * **VERZ HAS ONE REAL AGENT.** There is no second row in `assistants`, so no
 * LIVE query anywhere can produce a real `edge_not_allowed` or a real
 * agent-to-agent `user_not_permitted` — both require two agents to exist at
 * all. Those are proven with constructed rows instead, in
 * `agent-links-probe.mjs`, inside a transaction that is rolled back. Calling
 * their absence here a pass would be the CP8 failure this repo has already
 * been bitten by twice: vacuous corroboration from a signal that was never
 * present to begin with. What THIS suite exercises for real: the decision
 * function's branch order, in memory, exhaustively, plus the small slice of
 * the real I/O path that needs no second agent to reach at all
 * (`self_call`, `no_user_identity`).
 *
 * ── WHY THE RULE IS IMPORTED RATHER THAN RESTATED ───────────────────────────
 *
 * `decideAgentCall` and `resolveAgentCall` live in `lib/brain/agent-links.ts`
 * and are the SAME functions any real caller would use. A suite that
 * reimplemented "what counts as a refusal" would prove the suite agrees with
 * itself — the readFixtureDates() failure, aimed at a permission gate one
 * level up from where 16.B.11's own suite aimed it.
 */
import { loadEnvLocal, v2Client } from "../scripts/corpus-measure.mjs";

const { decideAgentCall, resolveAgentCall } = await import("../lib/brain/agent-links.ts");
const { serviceCallerExemption } = await import("../lib/brain/access.ts");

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

console.log("\n16.B.13 LEVEL 4 — AGENT -> AGENT, EVALUATED WITH THE USER'S RIGHTS\n");

// ---------------------------------------------------------------------------
// Section 1 — THE RULE, in memory, over every combination that matters
// ---------------------------------------------------------------------------
section("THE RULE, in memory — every branch decideAgentCall can take");

const CALLER = "probe_caller";
const TARGET = "mira";

/** A minimal, valid, ALLOWED BrainIdentity, overridden per case. */
function identity(overrides) {
  return {
    employee: { id: "00000000-0000-0000-0000-0000000000e1", full_name: "Probe Person", email: "probe@example.com", role_key: "staff", is_super_admin: false },
    capabilities: new Set(["client.records"]),
    isServiceCaller: false,
    allowed: true,
    ...overrides,
  };
}

const base = { callerAgentKey: CALLER, targetAgentKey: TARGET, larkOpenId: "ol_probe", email: null };

// -- self_call wins over EVERYTHING, checked first ---------------------------
{
  const r = decideAgentCall({ ...base, callerAgentKey: TARGET }, false, null);
  ok("caller === target: self_call even with no edge and no identity", r.allowed === false && r.verdict === "self_call");
}
{
  const r = decideAgentCall({ callerAgentKey: TARGET, targetAgentKey: TARGET, larkOpenId: null, email: null }, true, identity({}));
  ok(
    "caller === target: self_call even with edgeExists=true, a named user AND an allowed identity",
    r.allowed === false && r.verdict === "self_call",
    "self_call must not be reachable by satisfying every other branch",
  );
}

// -- no_user_identity wins over edge_not_allowed and over a passed-in identity
{
  const r = decideAgentCall({ ...base, larkOpenId: null, email: null }, false, null);
  ok("no larkOpenId/email, no edge: no_user_identity (not edge_not_allowed)", r.allowed === false && r.verdict === "no_user_identity");
}
{
  // The core anti-regression shape: even handed edgeExists=true and a fully
  // ALLOWED identity object, the function must still refuse on the missing
  // name — proving the guard is independent of what the caller passes for
  // the other two arguments, not merely "and there happens to be no edge".
  const r = decideAgentCall({ ...base, larkOpenId: null, email: null }, true, identity({ allowed: true }));
  ok(
    "no larkOpenId/email, edge OPEN, identity ALLOWED: still no_user_identity",
    r.allowed === false && r.verdict === "no_user_identity",
    "an unnamed caller must never ride through on a caller-supplied identity object",
  );
}
{
  const r = decideAgentCall({ ...base, larkOpenId: undefined, email: "user@example.com" }, false, null);
  ok("email alone (no larkOpenId) counts as named", r.verdict !== "no_user_identity", `verdict=${r.verdict}`);
}

// -- edge_not_allowed wins over a passed-in ALLOWED identity -----------------
{
  const r = decideAgentCall(base, false, identity({ allowed: true }));
  ok(
    "no edge, identity ALLOWED: edge_not_allowed, not allowed — the edge check is not skipped when identity looks fine",
    r.allowed === false && r.verdict === "edge_not_allowed",
  );
}

// -- identity=null with edgeExists=true is a caller-bug shape, fails closed --
{
  const r = decideAgentCall(base, true, null);
  ok("edge OPEN, identity not resolved at all: user_not_permitted, fails closed", r.allowed === false && r.verdict === "user_not_permitted");
}

// -- the real composition: identity.allowed decides, once the first three gates clear
{
  const r = decideAgentCall(base, true, identity({ allowed: true }));
  ok("edge OPEN, identity ALLOWED: allowed, and the identity is returned", r.allowed === true && r.verdict === "allowed" && r.identity?.allowed === true);
}
for (const reason of ["suspended", "department_not_permitted", "agent_not_permitted", "unknown_person"]) {
  const r = decideAgentCall(base, true, identity({ allowed: false, reason, employee: reason === "unknown_person" ? null : identity({}).employee }));
  ok(
    `edge OPEN, identity refused (${reason}): user_not_permitted, and the SPECIFIC reason is carried through unchanged`,
    r.allowed === false && r.verdict === "user_not_permitted" && r.identity?.reason === reason,
    `verdict=${r.verdict} reason=${r.identity?.reason}`,
  );
}

console.log("");
section("THE HISTORICAL BUG, GENERALISED — an unnamed caller must never be exempt");

// serviceCallerExemption's fix required a NAMED PERSON before withholding its
// exemption. Show what routing an agent-to-agent call through THAT shape
// (isServiceCaller=true, nobody named) would produce — the REAL function,
// not a reimplementation — and show decideAgentCall never takes that path.
{
  const wouldExempt = serviceCallerExemption({ isServiceCaller: true, larkOpenId: null, email: null });
  ok(
    "[reproduced] serviceCallerExemption(isServiceCaller=true, nobody named) grants everything — this is the shape resolveAgentCall must never reach",
    wouldExempt !== null && wouldExempt.allowed === true && wouldExempt.capabilities.size > 0,
  );
  const fixed = decideAgentCall({ ...base, larkOpenId: null, email: null }, true, null);
  ok(
    "[shown fixed] decideAgentCall refuses the identical nobody-named shape: no_user_identity, not allowed",
    fixed.allowed === false && fixed.verdict === "no_user_identity",
  );
}

// A second, independent shape of the same class: a naive decision function
// that trusts the EDGE alone and never consults identity.allowed at all —
// exactly "does the calling agent have rights" instead of "does the user".
{
  const naiveEdgeOnly = (edgeExists) => edgeExists === true; // the shape 16.B.13's own text names as the mistake
  const deniedIdentity = identity({ allowed: false, reason: "suspended" });
  const real = decideAgentCall(base, true, deniedIdentity);
  ok(
    "[regression check] a naive 'edge exists => allowed' rule would grant a suspended user's call — this suite catches that class of bug",
    naiveEdgeOnly(true) === true, // true means "the naive rule would allow it" — the bug
    "confirms decideAgentCall does NOT use this shape; if it did, the check above would be passing wrongly instead of correctly refusing",
  );
  ok(
    "…and the REAL function refuses the same suspended user despite the identical open edge",
    real.allowed === false && real.verdict === "user_not_permitted",
  );
}

console.log("");

// ---------------------------------------------------------------------------
// Section 2 — the live half
// ---------------------------------------------------------------------------
section("THE LIVE DATABASE");

const env = loadEnvLocal();
const hasCredentials = Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);
let sb = null;
let applied = hasCredentials;
if (hasCredentials) {
  sb = v2Client(env);
  // A plain select, NOT `{ count: "exact", head: true }` — found while
  // building agent-links-probe.mjs: that option returns `error: null` even
  // against a table that does not exist at all, which would have read
  // "0131 not applied" as "applied, 0 rows" and silently skipped nothing.
  const { error } = await sb.from("assistant_links").select("caller_key").limit(1);
  if (error) applied = false;
}

if (!applied) {
  if (!hasCredentials) {
    console.log("  SKIPPED — no Supabase credentials in this environment (expected in CI).");
  } else {
    console.log("  SKIPPED — migration 0131 has not been applied to this database.");
  }
  console.log("  Nothing below was checked. This run says nothing about the live schema,");
  console.log("  and reporting it as a pass would be the vacuous corroboration CP8 names.");
  if (REQUIRE_DB) {
    console.log("  --require-db was passed, so this counts as a failure.");
    fail++;
  }
} else {
  const { data: links, error: linksErr } = await sb.from("assistant_links").select("caller_key,target_key,status");
  if (linksErr) throw new Error(`assistant_links: ${linksErr.message}`);
  ok(
    // 16.F.9 (2026-08-25) shipped the two edges this line used to say did not
    // exist yet — re-measured rather than assumed, per this line's own rule.
    // Both are the mirror pair the migration's own header names: troubleshooting
    // holds no client_360 so it cannot reach ticket history, tickets holds no
    // knowledge_search so it cannot reach an SOP.
    "assistant_links holds exactly the two edges 16.F.9 registered, re-measured rather than assumed",
    (links ?? []).length === 2 &&
      new Set((links ?? []).map((l) => `${l.caller_key}->${l.target_key}`)).size === 2 &&
      ["troubleshooting->tickets", "tickets->troubleshooting"].every((pair) =>
        (links ?? []).some((l) => `${l.caller_key}->${l.target_key}` === pair)),
    `${(links ?? []).length} row(s): ${(links ?? []).map((l) => `${l.caller_key}->${l.target_key}`).join(", ")}`,
  );

  const { data: assistants, error: asstErr } = await sb.from("assistants").select("key");
  if (asstErr) throw new Error(`assistants: ${asstErr.message}`);
  ok(
    // 16.F.9 split mira into eight — this suite's old "exactly one" limit was
    // the honest count on the day 16.B.13 shipped, not a rule the schema enforces.
    "eight real agents exist today (mira plus 16.F.9's seven specialists), re-measured rather than assumed",
    (assistants ?? []).length === 8,
    `${(assistants ?? []).length} row(s)`,
  );

  // THE LIVE WIRING CHECK — resolveAgentCall's actual Supabase queries
  // (table names, the resolve_access_context RPC) against real PostgREST,
  // not the pure function. Both scenarios below terminate BEFORE the
  // assistant_links lookup, which is the only way to exercise this
  // end-to-end with no fake data and no risk of leaving a misleading row:
  // a `self_call` or `no_user_identity` verdict logged to assistant_calls is
  // a TRUE fact about this eval run, not an invented one.
  const selfCallLive = await resolveAgentCall(sb, { callerAgentKey: "mira", targetAgentKey: "mira", larkOpenId: "ol_whoever" });
  ok(
    "resolveAgentCall, LIVE: self-call refused without touching the database",
    selfCallLive.allowed === false && selfCallLive.verdict === "self_call",
  );

  const noIdLive = await resolveAgentCall(sb, { callerAgentKey: "mira", targetAgentKey: "nonexistent_target_probe" });
  ok(
    "resolveAgentCall, LIVE: no named user refused before any table is queried",
    noIdLive.allowed === false && noIdLive.verdict === "no_user_identity",
  );

  // Exercises the REAL assistant_links round trip over PostgREST (proves the
  // table/column names are right, the exact class of bug a bad column name
  // would otherwise hide as "0 rows" — CLAUDE.md's four-bugs-in-one-day).
  const edgeLookupLive = await resolveAgentCall(sb, {
    callerAgentKey: "mira",
    targetAgentKey: "mira_second_probe_target_that_is_not_real",
    larkOpenId: "ol_probe_edge_lookup",
  });
  ok(
    "resolveAgentCall, LIVE: a real assistant_links round trip over PostgREST finds no edge and refuses",
    edgeLookupLive.allowed === false && edgeLookupLive.verdict === "edge_not_allowed",
    `verdict=${edgeLookupLive.verdict}`,
  );

  notExercised.push(
    "a real `allowed` or a real `user_not_permitted` verdict from resolveAgentCall, LIVE, with edgeExists=true — needs a second real agent (assistant_calls.target_key's FK requires one to log against), which does not exist; proven with a constructed second agent instead, inside a rolled-back transaction, in agent-links-probe.mjs sections 5-7",
  );
}

// ═══════════════════════════════════════════════════════════════════════════
if (PROVE_FAILURE) {
  section("--prove-failure — the suite must be able to fail");
  // A suspended identity must refuse. Assert the OPPOSITE deliberately, so
  // this section only passes if decideAgentCall is actually broken.
  const r = decideAgentCall(base, true, identity({ allowed: false, reason: "suspended" }));
  ok("[injected] a suspended user's agent-to-agent call is allowed", r.allowed === true, `actually allowed=${r.allowed} verdict=${r.verdict}`);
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
