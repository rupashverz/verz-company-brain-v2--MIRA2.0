#!/usr/bin/env node
/**
 * 16.B.14 — does row-level ABAC actually narrow what a tool returns, and does
 * it stay inert for everyone the rule does not name?
 *
 *   node evals/pm-row-scope.mjs                    # mocked + live, if applied
 *   node evals/pm-row-scope.mjs --require-db        # fail if 0132 has not been applied
 *   node evals/pm-row-scope.mjs --seed no-filter     # PROVE IT CAN FAIL, see below
 *   node evals/pm-row-scope.mjs --seed always-scope  # PROVE IT CAN FAIL, see below
 *
 * ── THE HONEST LIMIT OF THIS SUITE, STATED FIRST ────────────────────────────
 *
 * Zero active employees hold role_key = 'project_manager' today
 * (npm run pm-scope:measure), and pm_name — the only column with any
 * human-readable identity signal — is populated on 28 of 4,544 maintenance_plans
 * rows. So no LIVE query against production data can show a real
 * project_manager-scoped refusal; that would be the CP8 failure this repo has
 * already been bitten by twice (vacuous corroboration from a signal that was
 * never present). Section 1 below proves the mechanism with CONSTRUCTED data
 * instead, exactly the way department-gate.mjs proves an unreachable branch in
 * memory rather than pretending a live query exercised it.
 *
 * ── WHY MOCKED, NOT A LIVE DATABASE CALL, FOR THE CORE PROOF ────────────────
 *
 * `getClient360` and `applyRowScope` both take a `SupabaseClient`, which talks
 * to Postgres over PostgREST's OWN connection pool — a different session from
 * any direct `pg` connection this repo's probes use. A probe that builds
 * synthetic rows inside a rolled-back transaction (pm-scope-probe.mjs, the
 * department-gate-probe.mjs pattern) cannot then read them back through
 * `getClient360`: PostgREST cannot see another session's uncommitted writes,
 * so that combination would either see nothing (a false failure) or require
 * committing real rows into shared production data for the window between
 * arm and disarm — the exact hazard CLAUDE.md's worktree section names committed
 * writes as strictly worse than a rolled-back transaction for.
 *
 * So the two proofs are split by what each is actually good at:
 *
 *   pm-scope-probe.mjs (live, rolled-back transaction)
 *     proves the SQL layer: employee_row_scope() resolves the right rule for
 *     the right person, grants/RLS are correct, and a raw query shaped exactly
 *     like getClient360's narrows two constructed plans correctly.
 *
 *   evals/pm-row-scope.mjs (this file, mocked, credential-free)
 *     proves the TS WIRING: that the REAL, unmodified getClient360 — imported
 *     directly, not reimplemented — actually calls getRowScope and applies its
 *     result to the maintenance_plans query, end to end, for two synthetic PMs
 *     and an unaffected third role.
 *
 * Together they cover the same ground department-gate.mjs / department-gate-probe.mjs
 * cover for a different gate. Neither alone would prove what both prove
 * together — a fact stated here rather than left for a reader to discover.
 *
 * ── PROVED IT CAN FAIL, BY SEEDING ──────────────────────────────────────────
 *
 * A suite nobody has watched go red is a suite nobody has checked (CLAUDE.md,
 * restated at every probe in this tree). Each seed swaps in a broken version of
 * a REAL exported function — never a reimplementation, which could fail for a
 * reason unrelated to the one it was seeded with:
 *
 *   --seed no-filter     the mock's .ilike() stops filtering — simulating a
 *                        row-scope rule that is called but has NO EFFECT,
 *                        whether because applyRowScope stopped applying it or
 *                        because the filter it built was a no-op → section 1's
 *                        "PM sees exactly their own plan" checks fail, because
 *                        both PMs would see both plans. This is the EXACT
 *                        failure the whole item exists to prevent: a control
 *                        that exists and nothing enforces (client.money,
 *                        role_assistants, assistant_sources — this repo's own
 *                        recurring defect). Deliberately NOT a monkey-patch of
 *                        the real applyRowScope export: ES module bindings are
 *                        non-configurable, so client360.ts's own reference to
 *                        it cannot be swapped from outside this module at all
 *                        — the seed instead breaks what applyRowScope's real,
 *                        unmodified `.ilike()` CALL accomplishes, which is
 *                        observationally the same failure and is the only
 *                        seam this file can honestly reach.
 *   --seed always-scope  the mocked RPC returns the PM Alpha rule for EVERY
 *                        employee id, not only PM Alpha's → section 1's
 *                        "a role with no matching rule is unaffected" check
 *                        fails, because the third, unrelated role would also
 *                        be narrowed. The mirror-image failure: a rule applied
 *                        more broadly than it was scoped to.
 */
import { getClient360 } from "../lib/brain/client360.ts";
import { applyRowScope as realApplyRowScope } from "../lib/brain/row-scope.ts";
import { loadEnvLocal, v2Client, selectAll } from "../scripts/corpus-measure.mjs";

const argv = process.argv.slice(2);
const seed = argv.includes("--seed") ? argv[argv.indexOf("--seed") + 1] : null;
const REQUIRE_DB = argv.includes("--require-db");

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

console.log("\n16.B.14 — ROW-LEVEL ABAC (project_manager -> maintenance_plans)\n");

// ---------------------------------------------------------------------------
// Section 1 — THE PROOF: two synthetic PMs, one client, one real function
// ---------------------------------------------------------------------------
console.log("SECTION 1 — getClient360, unmodified, against mocked I/O\n");

// getClient360 only takes the .eq("id", …) path for a UUID-shaped id — a
// non-UUID falls back to an ILIKE name lookup (the non-uuid convenience path
// for a human typing an exact client name). This has to be UUID-shaped for
// the mock's own id-based filtering to be the one that actually fires.
const CLIENT = { id: "00000000-0000-0000-0000-0000000000c1", name: "Probe Client (pm-row-scope.mjs)", parent_account_id: null };
const PM_ALPHA = { id: "probe-pm-alpha", full_name: "Probe PM Alpha" };
const PM_BETA = { id: "probe-pm-beta", full_name: "Probe PM Beta" };
const OTHER_ROLE = { id: "probe-other-role", full_name: "Probe Other Role" };

const PLANS = [
  { id: "plan-alpha", client_id: CLIENT.id, website_id: null, project_name: "Alpha Project", pm_name: PM_ALPHA.full_name, maintenance_types: null, start_date: null, end_date: null },
  { id: "plan-beta", client_id: CLIENT.id, website_id: null, project_name: "Beta Project", pm_name: PM_BETA.full_name, maintenance_types: null, start_date: null, end_date: null },
];

// What employee_row_scope would report for each identity — the REAL rule
// shape (migration 0132), hand-built here because this section deliberately
// does not touch a database. Section 3 confirms live that the real function
// produces exactly this shape for a real PM.
const RPC_RESPONSES = {
  [PM_ALPHA.id]: [{ match_column: "pm_name", match_type: "full_name_ci", match_value: PM_ALPHA.full_name }],
  [PM_BETA.id]: [{ match_column: "pm_name", match_type: "full_name_ci", match_value: PM_BETA.full_name }],
  // OTHER_ROLE and "no identity" intentionally absent -> [] (the default for
  // every real employee today), which is exactly section 1's "unaffected" case.
};
if (seed === "always-scope") {
  // BREAK: the rule for PM Alpha now applies to EVERY employee id, including
  // the unrelated role. This seeds the RPC layer's response, not the code —
  // proving the eval would catch a rule that escaped its intended scope, the
  // mirror image of a rule nothing enforces.
  RPC_RESPONSES[OTHER_ROLE.id] = RPC_RESPONSES[PM_ALPHA.id];
}

/**
 * A minimal, chainable, thenable stand-in for a supabase-js query builder —
 * faithful to the ONE property this suite depends on (PromiseLike, not a real
 * Promise — tools.ts's own comment already names this), and to real ILIKE
 * semantics: no wildcard characters means case-insensitive EXACT match, which
 * is what applyRowScope relies on (row-scope.ts).
 *
 * `--seed no-filter` neuters `.ilike()` here, not applyRowScope itself — see
 * the header for why that is the only seam this file can honestly reach.
 * applyRowScope still runs for real and still CALLS `.ilike()`; what the seed
 * removes is the effect of that call, which is the observable shape of "a
 * control nothing enforces".
 */
function chain(initialRows) {
  let rows = initialRows;
  const self = {
    select: () => self,
    eq: (col, val) => {
      rows = rows.filter((r) => r[col] === val);
      return self;
    },
    ilike: (col, val) => {
      if (seed === "no-filter") return self; // SEEDED: filtering called, but has no effect
      rows = rows.filter((r) => String(r[col] ?? "").toLowerCase() === String(val ?? "").toLowerCase());
      return self;
    },
    neq: (col, val) => {
      rows = rows.filter((r) => r[col] !== val);
      return self;
    },
    in: (col, vals) => {
      rows = rows.filter((r) => (vals ?? []).includes(r[col]));
      return self;
    },
    or: () => self,
    order: () => self,
    limit: (n) => {
      rows = rows.slice(0, n);
      return self;
    },
    range: () => self,
    maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
    then: (resolve) => resolve({ data: rows, error: null }),
  };
  return self;
}

function makeMockSupabase() {
  return {
    from(table) {
      if (table === "clients") return chain([CLIENT]);
      if (table === "maintenance_plans") return chain(PLANS);
      // contacts, websites, tickets, service_lines, project_types,
      // hosting_types, v_website_status, v_client_rollup — all empty, which
      // is a real, valid shape (a client with none of those on file).
      return chain([]);
    },
    rpc(fn, args) {
      if (fn !== "employee_row_scope") return Promise.resolve({ data: [], error: null });
      const rules = RPC_RESPONSES[args.p_employee_id] ?? [];
      return Promise.resolve({ data: rules, error: null });
    },
  };
}

// THE SUBJECT UNDER TEST — the real, unmodified client360.ts and row-scope.ts,
// imported directly. `--seed no-filter` breaks the mock's `.ilike()` instead
// of either module (see the header and `chain()`'s own comment for why that
// is the only honest seam here); `--seed always-scope` breaks the RPC_RESPONSES
// data this file already owns. Neither seed reimplements or patches
// getClient360 / applyRowScope, so a pass here is a pass of the real code.
const mock = makeMockSupabase();

const unscoped = await getClient360(mock, CLIENT.id);
ok(
  "no employeeId passed (every caller before this item): sees both plans",
  unscoped?.maintenance_plans?.length === 2,
  `got ${unscoped?.maintenance_plans?.length}`
);

const asAlpha = await getClient360(mock, CLIENT.id, { employeeId: PM_ALPHA.id });
ok(
  "PM Alpha: sees exactly 1 plan",
  asAlpha?.maintenance_plans?.length === 1,
  `got ${asAlpha?.maintenance_plans?.length}`
);
ok(
  "PM Alpha: the plan is Alpha's own, not Beta's — the core proof",
  asAlpha?.maintenance_plans?.[0]?.pm_name === PM_ALPHA.full_name,
  `pm_name=${asAlpha?.maintenance_plans?.[0]?.pm_name ?? "(none)"}`
);

const asBeta = await getClient360(mock, CLIENT.id, { employeeId: PM_BETA.id });
ok("PM Beta: sees exactly 1 plan", asBeta?.maintenance_plans?.length === 1, `got ${asBeta?.maintenance_plans?.length}`);
ok(
  "PM Beta: the plan is Beta's own, not Alpha's — PM A cannot see PM B's plan and vice versa",
  asBeta?.maintenance_plans?.[0]?.pm_name === PM_BETA.full_name,
  `pm_name=${asBeta?.maintenance_plans?.[0]?.pm_name ?? "(none)"}`
);

const asOtherRole = await getClient360(mock, CLIENT.id, { employeeId: OTHER_ROLE.id });
ok(
  "a role with no matching rule is unaffected: still sees both plans (behaviour-preserving)",
  asOtherRole?.maintenance_plans?.length === 2,
  `got ${asOtherRole?.maintenance_plans?.length}`
);

console.log("");

// ---------------------------------------------------------------------------
// Section 2 — applyRowScope in isolation: the ILIKE-exact-match contract and
// an unrecognised match_type being skipped rather than thrown on.
// ---------------------------------------------------------------------------
console.log("SECTION 2 — applyRowScope, in isolation\n");
if (seed !== "no-filter") {
  const rows = [{ name: "Elly Noor" }, { name: "elly noor" }, { name: "Elly Noorish" }];
  // `chain()` is a thenable, not a real Promise (matching real supabase-js) —
  // a plain `await` on it is enough; no `.then().then()` chaining needed.
  const { data } = await realApplyRowScope(chain(rows), [
    { match_column: "name", match_type: "full_name_ci", match_value: "Elly Noor" },
  ]);
  ok(
    "full_name_ci matches case-insensitively and is an EXACT match, not a substring",
    data.length === 2 && data.every((r) => r.name.toLowerCase() === "elly noor"),
    `matched: ${data.map((r) => r.name).join(", ")}`
  );

  const { data: data2 } = await realApplyRowScope(chain(rows), [
    { match_column: "name", match_type: "some_future_type", match_value: "x" },
  ]);
  ok(
    "an unrecognised match_type is skipped, not applied and not thrown on",
    data2.length === rows.length,
    `got ${data2.length} of ${rows.length}`
  );

  const { data: data3 } = await realApplyRowScope(chain(rows), [
    { match_column: "name", match_type: "full_name_ci", match_value: null },
  ]);
  ok("a rule with a null match_value is skipped, not turned into an ilike('%null%')", data3.length === rows.length);
} else {
  notExercised.push(
    "section 2 (applyRowScope in isolation) — skipped under --seed no-filter, which neuters the same chain().ilike() this section would use to judge it"
  );
}
console.log("");

// ---------------------------------------------------------------------------
// Section 3 — the live half: is the migration applied, and does the SEEDED
// rule shape match what section 1 assumed by hand?
// ---------------------------------------------------------------------------
console.log("SECTION 3 — THE LIVE DATABASE\n");

const env = loadEnvLocal();
const hasCredentials = Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);
let sb = null;
let applied = hasCredentials;
if (hasCredentials) {
  sb = v2Client(env);
  const { error } = await sb.from("capability_row_scopes").select("id").limit(1);
  if (error) applied = false;
}

if (!applied) {
  if (!hasCredentials) {
    console.log("  SKIPPED — no Supabase credentials in this environment (expected in CI).");
  } else {
    console.log("  SKIPPED — migration 0132 has not been applied to this database.");
  }
  console.log("  Nothing below was checked. Reporting it as a pass would be the vacuous");
  console.log("  corroboration CP8 names — an absent table is not evidence the rule is right.");
  if (REQUIRE_DB) {
    console.log("  --require-db was passed, so this counts as a failure.");
    fail++;
  }
} else {
  const rules = await selectAll(sb, "capability_row_scopes", "capability_key, role_key, table_name, match_column, match_type", "id");
  const seeded = rules.find((r) => r.capability_key === "client.records" && r.role_key === "project_manager");
  ok("the seeded project_manager rule exists", Boolean(seeded));
  ok(
    "the seeded rule matches what section 1 assumed by hand (table/column/type)",
    seeded?.table_name === "maintenance_plans" && seeded?.match_column === "pm_name" && seeded?.match_type === "full_name_ci",
    JSON.stringify(seeded)
  );

  const employees = await selectAll(sb, "employees", "id, role_key, active", "id");
  const activePms = employees.filter((e) => e.active && e.role_key === "project_manager");
  console.log(`  NOTE  ${activePms.length} active employees hold role_key='project_manager' today (matches pm-scope-measure.mjs)`);
  ok(
    "behaviour-preserving on the day this lands: zero active PMs, so nobody's real access changes",
    activePms.length === 0,
    activePms.length ? `${activePms.length} real PM(s) exist — this is now a live behaviour change, see the report` : ""
  );

  notExercised.push(
    "a real, live PM-vs-PM refusal over production data — zero active employees hold role_key='project_manager' " +
      "and the one column with any name signal (pm_name) covers 0.6% of maintenance_plans; see pm-scope-probe.mjs " +
      "for the constructed live case and section 1 above for the mocked one"
  );
}

console.log(`\n${pass} passed, ${fail} failed`);
if (notExercised.length) {
  console.log("\nNOT EXERCISED (constructed or mocked only, never observed live):");
  for (const n of notExercised) console.log(`  · ${n}`);
}
console.log("");

// `process.exitCode`, never `process.exit()` — the Windows/libuv trap this
// repo has already hit once with a Supabase keep-alive socket still closing.
process.exitCode = fail === 0 ? 0 : 1;
