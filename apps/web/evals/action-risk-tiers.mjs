#!/usr/bin/env node
/**
 * §16.B.3 — action risk tiers made architectural: does the `ai_action` scope
 * on `policies` + lib/brain/policy.ts's evaluateActionRiskPolicies /
 * checkActionRiskPolicies actually gate a medium/high-risk action behind
 * approval, does a low-risk one pass through unaffected, and does the seeded
 * rule match migration 0135's own reserved shape?
 *
 *   node evals/action-risk-tiers.mjs
 *   node evals/action-risk-tiers.mjs --prove-failure   # corrupts an extracted
 *                                                        # fact and confirms
 *                                                        # this suite notices
 *
 * ── THE HONEST LIMIT OF THIS SUITE, STATED FIRST ────────────────────────────
 *
 * The system is read-only by design (CLAUDE.md's own "Read-only by design"
 * section) and, measured live below, `ai_actions` has 0 rows — no ACT-tier or
 * HIGH-RISK-tier action exists anywhere in this codebase for a live request to
 * produce a real refusal from. Sections 1-2 prove the DECISION function
 * refuses a constructed subject, in memory, with zero I/O — the same shape
 * evals/policy.mjs uses for its own unvetted-tool case, and evals/agent-links.mjs
 * uses for edge_not_allowed/user_not_permitted, neither of which live data can
 * produce either. Section 4 goes one step further where it can: it runs the
 * REAL exported function against the REAL, live seeded row (once migration
 * 0135 has been applied), with only the SUBJECT constructed — nothing is
 * written anywhere. scripts/action-risk-tiers-probe.mjs goes one step further
 * still: it applies 0135 inside a rolled-back transaction and inserts a
 * constructed `ai_actions` row to prove the new CHECK constraint too, which
 * this file — read-only PostgREST access only — cannot do.
 *
 * ── WHY THE RULES ARE IMPORTED RATHER THAN RESTATED ─────────────────────────
 *
 * `evaluateActionRiskPolicies` and `checkActionRiskPolicies` live in
 * lib/brain/policy.ts. A suite that reimplemented "which tier needs approval"
 * would prove the suite agrees with itself — the readFixtureDates() failure,
 * aimed at a permission gate one level below where evals/policy.mjs already
 * points it for the tool_call scope.
 *
 * ── WHY THIS IS A SEPARATE FILE, NOT A SECTION ADDED TO evals/policy.mjs ────
 *
 * File-ownership boundary for this wave's lane (16.B.3): evals/policy.mjs is
 * owned by the wave that shipped 16.B.8 and is not this lane's to rewrite.
 * The two also test genuinely different subjects — a SET of tool names versus
 * ONE proposed action's risk tier — which is the same reason
 * evaluateActionRiskPolicies takes a single subject rather than the iterable
 * evaluateToolCallPolicies takes; see policy.ts's own §16.B.3 header.
 *
 * ── WHY TEXT-SCANNING, NOT IMPORTING, FOR THE MIGRATION FILE ────────────────
 *
 * supabase/migrations/0135_action_risk_tiers.sql is SQL, not JS — there is
 * nothing to import. It is read as TEXT and its seeded values are extracted
 * with a regex, the same choice evals/policy.mjs makes for 0133's own seed.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvLocal, v2Client } from "../scripts/corpus-measure.mjs";

const { evaluateActionRiskPolicies, checkActionRiskPolicies } = await import("../lib/brain/policy.ts");

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "..");
const REPO = path.resolve(WEB, "..", "..");
const MIGRATION_PATH = path.join(REPO, "supabase", "migrations", "0135_action_risk_tiers.sql");

const PROVE_FAILURE = process.argv.includes("--prove-failure");

let passed = 0;
let failed = 0;
function check(name, ok, detail = "") {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passed++;
  else failed++;
  return ok;
}
function section(title) {
  console.log(`\n${title}`);
  console.log("-".repeat(78));
}

console.log("=".repeat(78));
console.log("16.B.3 — ACTION RISK TIERS MADE ARCHITECTURAL");
console.log("=".repeat(78));

// ═══════════════════════════════════════════════════════════════════════════
section("1. THE DECISION, in memory — every branch evaluateActionRiskPolicies can take");

const TIER_ROW = {
  policy_key: "medium_high_risk_actions_require_approval",
  scope: "ai_action",
  condition_type: "risk_tier_requires_approval",
  condition: { tiers_not_requiring_approval: ["low"] },
  action: "require_approval",
  reason: "test fixture — the real seeded reason text lives in the migration, not here",
  active: true,
};

{
  const d = evaluateActionRiskPolicies([], { riskTier: "high" });
  check("no policies at all: allow", d.verdict === "allow");
}
{
  const d = evaluateActionRiskPolicies([TIER_ROW], { riskTier: "low" });
  check("READ/RECOMMEND-tier (low) passes through unaffected, no status needed", d.verdict === "allow", JSON.stringify(d));
}
{
  const d = evaluateActionRiskPolicies([TIER_ROW], { riskTier: "medium" });
  check(
    "THE CORE PROOF — an ACT-tier (medium) action with no approval is gated",
    d.verdict === "require_approval" && d.policyKey === "medium_high_risk_actions_require_approval",
    JSON.stringify(d)
  );
}
{
  const d = evaluateActionRiskPolicies([TIER_ROW], { riskTier: "high" });
  check(
    "...and a HIGH-RISK action with no approval is gated the same way",
    d.verdict === "require_approval" && d.policyKey === "medium_high_risk_actions_require_approval",
    JSON.stringify(d)
  );
  check(
    "...naming the tier and the absence of a status in its detail",
    d.detail === 'risk tier "high" is not cleared to execute without approval by policy "medium_high_risk_actions_require_approval" (no status set)',
    d.detail
  );
}
{
  const d = evaluateActionRiskPolicies([TIER_ROW], { riskTier: "medium", status: "pending" });
  check("a PENDING medium-tier action is still gated (pending is not approved)", d.verdict === "require_approval", JSON.stringify(d));
}
{
  const d = evaluateActionRiskPolicies([TIER_ROW], { riskTier: "medium", status: "approved" });
  check("a medium-tier action with status=approved clears the gate", d.verdict === "allow", JSON.stringify(d));
}
{
  const d = evaluateActionRiskPolicies([TIER_ROW], { riskTier: "high", status: "approved" });
  check("a HIGH-RISK action with status=approved clears the gate too — approval, not tier, is what un-gates it", d.verdict === "allow", JSON.stringify(d));
}
{
  const d = evaluateActionRiskPolicies([TIER_ROW], { riskTier: "low", status: "rejected" });
  check("a low-tier action is unaffected by an unrelated status value — the rule never applied to it", d.verdict === "allow", JSON.stringify(d));
}
{
  const inactive = { ...TIER_ROW, active: false };
  const d = evaluateActionRiskPolicies([inactive], { riskTier: "high" });
  check("an INACTIVE row never fires, even for a high-risk subject", d.verdict === "allow", JSON.stringify(d));
}
{
  const wrongScope = { ...TIER_ROW, scope: "tool_call" };
  const d = evaluateActionRiskPolicies([wrongScope], { riskTier: "high" });
  check("a row scoped to something other than ai_action is ignored here", d.verdict === "allow", JSON.stringify(d));
}
for (const action of ["refuse", "require_approval", "flag"]) {
  const row = { ...TIER_ROW, policy_key: `test_${action}`, action };
  const d = evaluateActionRiskPolicies([row], { riskTier: "high" });
  check(`action=${action} is reported verbatim in the verdict`, d.verdict === action, JSON.stringify(d));
}
{
  // Severity ordering reused verbatim from evaluateToolCallPolicies (same
  // SEVERITY table, same ALLOW sentinel) — proven here against two rules that
  // both fire on the SAME subject, mirroring evals/policy.mjs's own proof.
  const flagRow = { ...TIER_ROW, policy_key: "flag_rule", action: "flag" };
  const refuseRow = { ...TIER_ROW, policy_key: "refuse_rule", action: "refuse" };
  const d = evaluateActionRiskPolicies([flagRow, refuseRow], { riskTier: "high" });
  check("when both a flag rule and a refuse rule fire, refuse wins", d.verdict === "refuse" && d.policyKey === "refuse_rule", JSON.stringify(d));
  const d2 = evaluateActionRiskPolicies([refuseRow, flagRow], { riskTier: "high" });
  check("...regardless of which order they appear in the array", d2.verdict === "refuse" && d2.policyKey === "refuse_rule", JSON.stringify(d2));
}
{
  const unknownType = { ...TIER_ROW, condition_type: "some_future_condition_type", condition: {} };
  const d = evaluateActionRiskPolicies([unknownType], { riskTier: "low" });
  check(
    "an unrecognised condition_type FAILS CLOSED (every tier, including low, treated as violating), not open",
    d.verdict === "require_approval",
    JSON.stringify(d)
  );
}
{
  const malformed = { ...TIER_ROW, condition: { tiers_not_requiring_approval: "not-an-array" } };
  const d = evaluateActionRiskPolicies([malformed], { riskTier: "low" });
  check("a malformed condition (tiers_not_requiring_approval not an array) fails closed, not open", d.verdict === "require_approval", JSON.stringify(d));
}

// ═══════════════════════════════════════════════════════════════════════════
section("2. THE I/O HALF, checkActionRiskPolicies, against a MOCKED client — no network, no DB");

function mockSupabase({ data = null, error = null, forbidFrom = false } = {}) {
  const seen = { from: null, select: null, eq: [] };
  const builder = {
    select(cols) {
      seen.select = cols;
      return builder;
    },
    eq(col, val) {
      seen.eq.push([col, val]);
      return builder;
    },
    then(onFulfilled, onRejected) {
      return Promise.resolve({ data, error }).then(onFulfilled, onRejected);
    },
  };
  return {
    client: {
      from(table) {
        if (forbidFrom) throw new Error(`from(${table}) should not have been called`);
        seen.from = table;
        return builder;
      },
    },
    seen,
  };
}

{
  const { client } = mockSupabase({ forbidFrom: true });
  const d = await checkActionRiskPolicies(client, undefined);
  check(
    "subject=undefined (no action proposed) short-circuits to allow with ZERO round trips",
    d.verdict === "allow",
    "from() would have thrown if called — it was not"
  );
}
{
  const { client, seen } = mockSupabase({ data: [TIER_ROW], error: null });
  const d = await checkActionRiskPolicies(client, { riskTier: "high" });
  check(
    "a real (mocked) read is scoped to scope=ai_action and active=true",
    seen.from === "policies" &&
      seen.eq.some(([c, v]) => c === "scope" && v === "ai_action") &&
      seen.eq.some(([c, v]) => c === "active" && v === true),
    JSON.stringify(seen)
  );
  check("...and the fetched row drives a real gate via the SAME pure function as section 1", d.verdict === "require_approval", JSON.stringify(d));
}
{
  const { client } = mockSupabase({
    data: null,
    error: { code: "PGRST205", message: "Could not find the table 'public.policies' in the schema cache" },
  });
  const d = await checkActionRiskPolicies(client, { riskTier: "high" });
  check(
    "policies table missing (migrate-before-deploy window): ALLOW, not refuse — same contract as checkToolCallPolicies",
    d.verdict === "allow",
    JSON.stringify(d)
  );
}
{
  const { client } = mockSupabase({ data: null, error: { code: "53300", message: "too many connections" } });
  const d = await checkActionRiskPolicies(client, { riskTier: "high" });
  check("any OTHER read error fails CLOSED (refuse), not open", d.verdict === "refuse" && d.reason === "policy_unavailable", JSON.stringify(d));
}

// ═══════════════════════════════════════════════════════════════════════════
section("3. THE SCHEMA — migration 0135 widens what it claims to, and the seed matches policy.ts's assumptions");

const migrationRaw = readFileSync(MIGRATION_PATH, "utf8");

check(
  "0135 widens policies_scope_check to include ai_action (drop-if-exists + re-add idiom, per 0134)",
  /alter table policies drop constraint if exists policies_scope_check;[\s\S]*?check \(scope in \('tool_call', 'ai_action'\)\)/.test(migrationRaw)
);
check(
  "0135 widens policies_condition_type_check to include risk_tier_requires_approval",
  /alter table policies drop constraint if exists policies_condition_type_check;[\s\S]*?check \(condition_type in \('tool_not_in_allowed_set', 'risk_tier_requires_approval'\)\)/.test(
    migrationRaw
  )
);
check(
  "0135 adds ai_actions_risk_tier_check, exactly low/medium/high",
  /add constraint ai_actions_risk_tier_check\s*\n\s*check \(risk_tier in \('low', 'medium', 'high'\)\)/.test(migrationRaw)
);

let seedCondition = null;
{
  const seedMatch = migrationRaw.match(
    /'medium_high_risk_actions_require_approval',\s*\n\s*'ai_action',\s*\n\s*'risk_tier_requires_approval',\s*\n\s*jsonb_build_object\('tiers_not_requiring_approval',\s*jsonb_build_array\(([^)]*)\)\)/
  );
  check("0135's seeded row was extracted from source", Boolean(seedMatch), seedMatch ? seedMatch[1] : "NOT FOUND");
  if (seedMatch) seedCondition = [...seedMatch[1].matchAll(/'([a-z]+)'/g)].map((m) => m[1]);
}
check(
  "the seeded tiers_not_requiring_approval is exactly ['low'] — medium and high are NOT on the safe list",
  Array.isArray(seedCondition) && seedCondition.length === 1 && seedCondition[0] === "low",
  JSON.stringify(seedCondition)
);
check(
  "0135's seeded row uses action=require_approval, matching PERMISSIONS.md's 'block on a human setting status = approved'",
  /'medium_high_risk_actions_require_approval',[\s\S]*?'require_approval',/.test(migrationRaw)
);

// ═══════════════════════════════════════════════════════════════════════════
section("4. LIVE — the real seeded row (if 0135 has been applied), the real reader, a constructed subject. Nothing written.");
{
  const env = loadEnvLocal();
  const hasCredentials = Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);
  if (!hasCredentials) {
    console.log("  SKIPPED — no Supabase credentials in this environment (expected in CI / npm run gate).");
    console.log("  Nothing below was checked live. Sections 1-3 above are unaffected — they need no network.");
  } else {
    const db = v2Client(env); // exits 2 if this is not v2

    const { data: rows, error } = await db
      .from("policies")
      .select("policy_key, scope, condition_type, condition, action, reason, active")
      .eq("scope", "ai_action")
      .eq("active", true);

    if (error) {
      check("policies (scope=ai_action) is readable live", false, error.message);
    } else if ((rows ?? []).length === 0) {
      // EXPECTED, not a failure, at the point this lane hands off: this lane
      // writes the migration file only — "I will apply all of wave 11's
      // migrations together once every lane is done" (this item's own
      // instructions) — so 0135 genuinely has not been pushed yet when this
      // runs for verification. Distinct from evals/policy.mjs's own
      // PGRST205 case: the `policies` TABLE already exists (0133 shipped in
      // wave 10), only the NEW scope/condition_type members and the NEW row
      // are pending, so this reads as zero rows, not a missing-table error.
      console.log("  NOT YET APPLIED — supabase/migrations/0135_action_risk_tiers.sql has not been pushed to this database yet.");
      console.log("  Expected at verification time (migrations are applied together at the end of the wave, per this");
      console.log("  item's own instructions) — not a defect. Sections 1-3 above already prove the code is correct;");
      console.log("  re-run `npm run eval:action-risk-tiers` after `supabase db push` to exercise this section for real.");
    } else {
      check("exactly one active ai_action policy exists live", rows.length === 1, `${rows.length} found`);
      const seeded = rows[0];
      check(
        "it is the seeded medium_high_risk_actions_require_approval row, shaped as policy.ts expects",
        seeded.policy_key === "medium_high_risk_actions_require_approval" &&
          seeded.action === "require_approval" &&
          seeded.condition_type === "risk_tier_requires_approval",
        JSON.stringify(seeded)
      );

      const { count: aiActionsCount, error: aaErr } = await db.from("ai_actions").select("id", { count: "exact", head: true });
      if (aaErr) {
        check("ai_actions is readable live", false, aaErr.message);
      } else {
        check(
          `BEHAVIOUR-PRESERVING, measured live: ai_actions has ${aiActionsCount} row(s) — no real action exists for this rule to have refused`,
          aiActionsCount === 0,
          "if this is ever non-zero, re-derive this section rather than trust the comment above"
        );
      }

      const gated = evaluateActionRiskPolicies(rows, { riskTier: "high", status: "pending" });
      check(
        "THE LIVE PROOF — the real seeded row, via the real reader, gates a constructed high-risk subject",
        gated.verdict === "require_approval" && gated.policyKey === "medium_high_risk_actions_require_approval",
        JSON.stringify(gated)
      );
      const cleared = evaluateActionRiskPolicies(rows, { riskTier: "low", status: null });
      check(
        "...and clears a constructed low-risk (READ/RECOMMEND-tier) subject the same rule set",
        cleared.verdict === "allow",
        JSON.stringify(cleared)
      );

      const checked = await checkActionRiskPolicies(db, { riskTier: "medium" });
      check(
        "checkActionRiskPolicies (the full I/O path, live) agrees with the pure function above",
        checked.verdict === "require_approval",
        JSON.stringify(checked)
      );
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
if (PROVE_FAILURE) {
  section("5. --prove-failure — corrupt an extracted fact and confirm this suite's own checks notice");
  // Mirrors evals/policy.mjs's own --prove-failure: this does not touch the
  // migration file. It re-runs the SAME extraction regex from section 3
  // against a text that has been deliberately mutated in memory, and shows
  // the comparison this suite relies on would have failed the real thing too
  // — otherwise section 3's PASS lines are decorative.
  const corrupted = migrationRaw.replace(
    "jsonb_build_object('tiers_not_requiring_approval', jsonb_build_array('low'))",
    "jsonb_build_object('tiers_not_requiring_approval', jsonb_build_array('low', 'medium'))"
  );
  const stillEqual = corrupted === migrationRaw;
  check("[SEED] the corruption actually changed the source text", !stillEqual);
  const seedMatch = corrupted.match(
    /'medium_high_risk_actions_require_approval',\s*\n\s*'ai_action',\s*\n\s*'risk_tier_requires_approval',\s*\n\s*jsonb_build_object\('tiers_not_requiring_approval',\s*jsonb_build_array\(([^)]*)\)\)/
  );
  const corruptedCondition = seedMatch ? [...seedMatch[1].matchAll(/'([a-z]+)'/g)].map((m) => m[1]) : null;
  const caught = check(
    "[SEEDED] a corrupted seed naming ['low','medium'] as safe is contradicted by the expected ['low']",
    !(Array.isArray(corruptedCondition) && corruptedCondition.length === 1 && corruptedCondition[0] === "low"),
    JSON.stringify(corruptedCondition)
  );
  if (!caught) {
    console.error(
      "\n--prove-failure DID NOT BREAK ANYTHING — section 3's comparison is not actually reading the seed, every PASS above is decorative."
    );
  } else {
    console.log("\nSeed produced a detected violation, as it must.");
  }
}

// ═══════════════════════════════════════════════════════════════════════════
console.log(`\n${"=".repeat(78)}`);
console.log(`${passed} passed, ${failed} failed`);
console.log(
  "\nA floor, not a proof: this suite catches a missing widen, a wrong seed, a drifted tier list and a broken\n" +
    "fail-closed default. It cannot see a rewrite that keeps evaluateActionRiskPolicies's name and shape while\n" +
    "gutting what it does with its inputs — the same limit evals/policy.mjs states about its own tool_call sibling.\n" +
    "It also cannot exercise the NEW ai_actions_risk_tier_check constraint at all (read-only PostgREST access\n" +
    "cannot attempt a failing insert against a table's schema without leaving a row behind) — that proof lives in\n" +
    "scripts/action-risk-tiers-probe.mjs, which runs inside a transaction built to be rolled back."
);
console.log("=".repeat(78));

// `process.exitCode`, never `process.exit()` — this file may hold a supabase-js
// client whose underlying fetch/undici keep-alive has not settled; CLAUDE.md
// already has a Windows/libuv crash-on-clean-exit incident on record for this.
process.exitCode = failed === 0 ? 0 : 1;
