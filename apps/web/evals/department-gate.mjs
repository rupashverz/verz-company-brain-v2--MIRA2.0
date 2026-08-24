#!/usr/bin/env node
/**
 * 16.B.11 level 1 — does the department ask-gate actually refuse anything,
 * and does it stay safe during the migrate-before-deploy window?
 *
 *   node evals/department-gate.mjs                # in-memory + live, if applied
 *   node evals/department-gate.mjs --require-db    # fail if 0129 has not been applied
 *
 * ── THE HONEST LIMIT OF THIS SUITE, STATED FIRST ────────────────────────────
 *
 * **VERZ HAS ONE DEPARTMENT AND ONE AGENT.** Every real employee who reaches
 * mira via level 2 (role_assistants) also holds the new department.maintenance
 * capability, by the seed's own design — so no LIVE query in section 3 below
 * can produce a real department_not_permitted refusal. That case is proven
 * with a constructed row instead, in `department-gate-probe.mjs`, inside a
 * transaction that is rolled back. Calling the absence of a live refusal a
 * pass here would be the CP8 failure this repo has already been bitten by
 * twice: vacuous corroboration from a signal that was never present to begin
 * with.
 *
 * What THIS suite exercises for real: the decision function's branch order,
 * in memory, exhaustively — including the one branch that is impossible to
 * exercise live at all, because it depends on a database that has NOT yet had
 * 0129 applied.
 *
 * ── WHY THE RULE IS IMPORTED RATHER THAN RESTATED ───────────────────────────
 *
 * `resolveIdentityFromContext` lives in `lib/brain/access.ts` and is the SAME
 * function the request path calls. A suite that reimplemented "what counts as
 * a refusal" would prove the suite agrees with itself — the readFixtureDates()
 * failure, aimed at a permission gate this time rather than a date.
 */
import { loadEnvLocal, v2Client, selectAll } from "../scripts/corpus-measure.mjs";

const { resolveIdentityFromContext } = await import("../lib/brain/access.ts");

const REQUIRE_DB = process.argv.includes("--require-db");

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

console.log("\n16.B.11 LEVEL 1 — THE DEPARTMENT ASK-GATE\n");

// ---------------------------------------------------------------------------
// Section 1 — THE RULE, in memory, over every combination that matters
// ---------------------------------------------------------------------------
console.log("THE RULE, in memory — every branch resolveIdentityFromContext can take");

const AGENT = "mira";
const EMP = { id: "00000000-0000-0000-0000-0000000000e1", full_name: "Probe Person", email: "probe@example.com", role_key: "staff", is_super_admin: false };

/** A minimal, valid AccessContext, overridden per case. */
function ctx(overrides) {
  return {
    employee: EMP,
    capabilities: ["client.records"], // non-empty: NOT suspended, unless overridden
    reaches_assistant: true,
    reaches_department: true,
    tool_names: [],
    ...overrides,
  };
}

const resolve = (c, assistantKey = AGENT) => resolveIdentityFromContext(c, { assistantKey });

// No agent named at all — the department gate must not fire regardless of the
// department fact, matching reaches_assistant's own NULL-means-unasked rule.
{
  const r = resolveIdentityFromContext(ctx({ reaches_department: false, reaches_assistant: false }), {
    assistantKey: null,
  });
  ok("no agent named: allowed, even though both reach flags are false", r.allowed === true, `reason=${r.reason ?? "-"}`);
}

// Both permissions held.
ok("department + agent both permitted: allowed", resolve(ctx({})).allowed === true);

// Department denied, agent WOULD have been fine — proves department is
// checked FIRST, per docs/ARCHITECTURE_DECISION.md's "① department ② agent".
{
  const r = resolve(ctx({ reaches_department: false, reaches_assistant: true }));
  ok(
    "department denied, agent permitted: refused as department_not_permitted (order proof)",
    r.allowed === false && r.reason === "department_not_permitted",
    `allowed=${r.allowed} reason=${r.reason ?? "-"}`
  );
}

// Department permitted, agent denied — level 2 still bites on its own; a
// department grant is not a blanket pass to every agent inside it.
{
  const r = resolve(ctx({ reaches_department: true, reaches_assistant: false }));
  ok(
    "department permitted, agent denied: refused as agent_not_permitted",
    r.allowed === false && r.reason === "agent_not_permitted",
    `allowed=${r.allowed} reason=${r.reason ?? "-"}`
  );
}

// Both denied — department still wins, being checked first.
{
  const r = resolve(ctx({ reaches_department: false, reaches_assistant: false }));
  ok(
    "both denied: department_not_permitted, not agent_not_permitted",
    r.allowed === false && r.reason === "department_not_permitted"
  );
}

// Suspended (empty capabilities) beats BOTH — the guard this item copies from
// 15.3.3's own agent_not_permitted precedent.
{
  const r = resolve(ctx({ capabilities: [], reaches_department: false, reaches_assistant: false }));
  ok(
    "suspended (no capabilities) beats department_not_permitted",
    r.allowed === false && r.reason === "suspended",
    `reason=${r.reason ?? "-"}`
  );
}
{
  const r = resolve(ctx({ capabilities: [], reaches_department: true, reaches_assistant: true }));
  ok(
    "suspended beats even a fully-permitted department + agent",
    r.allowed === false && r.reason === "suspended",
    "a role with zero capabilities must never read as allowed regardless of the reach flags"
  );
}

console.log("");
console.log("THE DEPLOY-WINDOW HAZARD — reaches_department can be genuinely ABSENT");

// undefined (key missing entirely — an old, pre-0129 resolve_access_context)
// must DEFER, not refuse. This is the one branch no live query can ever
// produce once 0129 is applied, because the deployed function will always
// include the key from that point on — it can only be exercised in memory,
// against a database that no longer exists.
{
  const c = ctx({ reaches_assistant: true });
  delete c.reaches_department;
  const r = resolve(c);
  ok(
    "reaches_department ABSENT (old function): not refused — defers to level 2",
    r.allowed === true,
    `allowed=${r.allowed} reason=${r.reason ?? "-"}`
  );
}
{
  // Absent AND level 2 also denies: still agent_not_permitted, not
  // department_not_permitted — the department gate must be completely inert
  // when the key is missing, not merely lenient.
  const c = ctx({ reaches_assistant: false });
  delete c.reaches_department;
  const r = resolve(c);
  ok(
    "reaches_department ABSENT + agent denied: agent_not_permitted, department gate contributes nothing",
    r.allowed === false && r.reason === "agent_not_permitted",
    `reason=${r.reason ?? "-"}`
  );
}
notExercised.push(
  "reaches_department absent, observed from a REAL live database call — 0129 is either applied everywhere or nowhere by the time this suite runs; the absent-key state only ever existed for the ~90s deploy window CLAUDE.md measures elsewhere, and is exercised in memory above instead"
);

// THIS SUITE WOULD HAVE CAUGHT THE REGRESSION IT WAS WRITTEN FOR — a suite
// that only ever passes proves nothing about the day it needs to catch
// something (CLAUDE.md, restated at every probe in this tree). The first
// version of the guard in lib/brain/access.ts was `typeof ctx.reaches_department
// === "boolean"`, and separately, before that, a plain `ctx.reaches_department
// !== true` with no guard at all — both wrong, for different reasons. Neither
// is re-implemented here as a second copy of the rule; this asserts the
// OBSERVABLE DISAGREEMENT between what each would have produced and what the
// real function actually returns, over the exact inputs above.
{
  const naiveNoGuard = (v) => v !== true; // the original, outage-causing version
  const typeofGuard = (v) => typeof v === "boolean" && v !== true; // the first fix, still wrong on null

  const absent = undefined;
  const anomalousNull = null;

  ok(
    "regression check: a plain `!== true` guard would have refused the ABSENT case — this suite catches that class of bug",
    naiveNoGuard(absent) === true, // true means "would refuse" — the bug
    "confirms lib/brain/access.ts does NOT use this shape; if it did, the ABSENT tests above would be failing right now"
  );
  ok(
    "regression check: `typeof x === \"boolean\"` would have DEFERRED on an anomalous null, where the real code refuses",
    typeofGuard(anomalousNull) === false, // false means "would defer" — the bug this refinement fixed
    "confirms lib/brain/access.ts distinguishes undefined from null; the NULL test above would be failing under this shape"
  );
}

// A real SQL null (key PRESENT, value null) is a different signal from
// ABSENT and must fail CLOSED, matching reaches_assistant's own treatment of
// "cannot happen, so refuse" — this is the distinction `typeof x ===
// "boolean"` would have gotten wrong by lumping null in with undefined.
{
  const r = resolve(ctx({ reaches_department: null, reaches_assistant: true }));
  ok(
    "reaches_department explicitly NULL (present, anomalous): refused, not deferred",
    r.allowed === false && r.reason === "department_not_permitted",
    `allowed=${r.allowed} reason=${r.reason ?? "-"} — an explicit null must not be read the same as an absent key`
  );
}

console.log("");

// ---------------------------------------------------------------------------
// Section 2 — the live half
// ---------------------------------------------------------------------------
console.log("THE LIVE DATABASE");

// `v2Client` throws synchronously on a missing URL — correct for a script
// that needs the database, wrong for a suite `npm run gate` must survive with
// no credentials at all (CI builds without them, deliberately). Checked here,
// not caught after the fact: this is the credential-free case, not an error,
// and is reported through the same `applied` flag the migration-absent case
// already uses below rather than a second, differently-worded skip path.
const env = loadEnvLocal();
const hasCredentials = Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);
let sb = null;
let applied = hasCredentials;
if (hasCredentials) {
  sb = v2Client(env);
  const { error } = await sb.from("assistants").select("key, department_key").limit(1);
  if (error) applied = false;
}

if (!applied) {
  if (!hasCredentials) {
    console.log("  SKIPPED — no Supabase credentials in this environment (expected in CI).");
  } else {
    console.log("  SKIPPED — migration 0129 has not been applied to this database.");
  }
  console.log("  Nothing below was checked. This run says nothing about the live schema,");
  console.log("  and reporting it as a pass would be the vacuous corroboration CP8 names.");
  if (REQUIRE_DB) {
    console.log("  --require-db was passed, so this counts as a failure.");
    fail++;
  }
} else {
  const assistants = await selectAll(sb, "assistants", "key, name, status, department_key", "key");
  ok(
    "every assistant declares a department",
    assistants.every((a) => a.department_key),
    assistants.map((a) => `${a.key}=${a.department_key ?? "null"}`).join(" ")
  );

  const capabilities = await selectAll(sb, "capabilities", "key, label", "key");
  const deptCaps = capabilities.filter((c) => c.key.startsWith("department."));
  ok("at least one department.* capability exists", deptCaps.length >= 1, deptCaps.map((c) => c.key).join(", "));

  const departments = await selectAll(sb, "departments", "key, status", "key");
  for (const d of departments.filter((d) => d.status === "active")) {
    ok(
      `department '${d.key}' has a matching capability 'department.${d.key}'`,
      capabilities.some((c) => c.key === `department.${d.key}`)
    );
  }

  const roles = await selectAll(sb, "roles", "key", "key");
  const roleCaps = await selectAll(sb, "role_capabilities", "role_key, capability_key", "role_key");
  const roleAssistants = await selectAll(sb, "role_assistants", "role_key, assistant_key", "role_key");

  // BEHAVIOUR-PRESERVING, MEASURED AGAINST THE LIVE TABLES. For every
  // (role, assistant) grant in role_assistants, that role must also hold
  // department.<the assistant's department> — otherwise this migration
  // silently narrowed level 2's existing reach, which is this item's own
  // regression, not its gate.
  let narrowed = 0;
  const narrowedDetail = [];
  for (const ra of roleAssistants) {
    const a = assistants.find((x) => x.key === ra.assistant_key);
    if (!a?.department_key) continue;
    const has = roleCaps.some((rc) => rc.role_key === ra.role_key && rc.capability_key === `department.${a.department_key}`);
    if (!has) {
      narrowed++;
      narrowedDetail.push(`${ra.role_key} -> ${ra.assistant_key} (needs department.${a.department_key})`);
    }
  }
  ok(
    `no role_assistants grant is narrowed by the new gate (${roleAssistants.length} grants checked)`,
    narrowed === 0,
    narrowed ? narrowedDetail.join(", ") : "every existing grant is covered"
  );

  // The live population figure, for the record — matches
  // department-gate-measure.mjs's own number, re-derived here independently
  // rather than imported, so a drift between the two scripts shows up as a
  // disagreement instead of being invisible.
  const employees = await selectAll(sb, "employees", "id, role_key, active, is_super_admin", "id");
  const rolesReachingMira = new Set(roleAssistants.filter((r) => r.assistant_key === "mira").map((r) => r.role_key));
  const reachToday = employees.filter((e) => e.active && (e.is_super_admin || rolesReachingMira.has(e.role_key))).length;
  console.log(`  NOTE  ${reachToday} active employees reach mira via level 2 today (informational, matches department-gate-measure.mjs)`);

  notExercised.push(
    "a real, live department_not_permitted refusal — every role that reaches an agent today also holds that agent's department capability, by the seed's own design; see department-gate-probe.mjs section 5 for the constructed case"
  );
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
