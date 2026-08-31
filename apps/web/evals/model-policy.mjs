#!/usr/bin/env node
/**
 * §16.F.12 — per-agent model policy: does `assistants.preferred_tier` /
 * `fallback_tier` / `task_ceiling_tier` actually change which tier gets
 * selected, and — the regression check that matters most — is
 * `assistants.model_routing`'s existing, LIVE read at
 * `app/api/brain/ask/route.ts` provably unchanged by dropping
 * `model_profile` and adding the three new columns on the same table?
 *
 *   node evals/model-policy.mjs
 *   node evals/model-policy.mjs --require-db      # fail if 0144 has not been applied
 *   node evals/model-policy.mjs --prove-failure    # must exit 1
 *
 * ── WHY SECTIONS 1-2 READ SOURCE TEXT RATHER THAN IMPORTING THE ROUTE ───────
 *
 * `app/api/brain/ask/route.ts` is a Next.js route handler — it imports
 * `next/server` and reaches deep into the reasoner, none of which raw Node
 * can load (check:eval-imports would refuse it, correctly). What IS provable
 * without a bundler is whether the FILE ON DISK — the thing that actually
 * deploys — still queries `model_routing` on its own, unmerged with the new
 * columns, and still applies a service caller's forced tier last. Reading the
 * migration and the route's own text is not a weaker check than exercising
 * them live: it is what `channel-identity.mjs` already does for 0138, for the
 * same reason (see that file's own header).
 *
 * ── WHY SECTION 3 NEEDS NO DATABASE AT ALL ──────────────────────────────────
 *
 * `lib/brain/model-policy.ts` is a pure module — no Supabase import, no env
 * read — specifically so the THREE-FIELD PRECEDENCE (preferred / ceiling /
 * fallback) and the regression guarantee ("no policy row -> byte-identical
 * tier") can be proven with fixtures, deterministically, in CI, with no
 * credentials and no dependence on migration 0144 having been applied to any
 * particular database. This is also where "setting a value on mira's new
 * column actually changes which tier gets selected" gets its concrete,
 * worked proof — see check 3.6.
 *
 * ── WHY SECTION 4 EXPECTS TO PARTLY SKIP TODAY, AND THAT IS A PASS ──────────
 *
 * This lane does not run `supabase db push` — the other session applies
 * migrations at the wave boundary once all lanes are verified. So the new
 * columns are expected to be genuinely absent from the live database when
 * this first runs, and section 4b reports that honestly rather than assuming
 * success, exactly like `channel-identity.mjs` does for 0138. Section 4a —
 * the `model_routing` regression baseline — needs no migration at all and
 * runs regardless, because that column has existed since 0047.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvLocal, v2Client } from "../scripts/corpus-measure.mjs";
import { readModelPolicy, applyModelPolicy } from "../lib/brain/model-policy.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "..");
const REPO = path.resolve(WEB, "..", "..");
const MIGRATION_PATH = path.join(REPO, "supabase", "migrations", "0144_agent_model_policy.sql");
const ROUTE_PATH = path.join(WEB, "app", "api", "brain", "ask", "route.ts");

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

/** Strips SQL `--` line comments. This file's comment prose names
 * `model_routing` deliberately (explaining what must NOT change); the code
 * itself must not, and that distinction is exactly what this strips down to.
 */
function stripSqlComments(sql) {
  return sql
    .split("\n")
    .map((line) => {
      const at = line.indexOf("--");
      return at === -1 ? line : line.slice(0, at);
    })
    .join("\n");
}

console.log("\n16.F.12 — PER-AGENT MODEL POLICY: preferred_tier / fallback_tier / task_ceiling_tier\n");

// ---------------------------------------------------------------------------
// Section 1 — THE MIGRATION'S OWN TEXT, statically, credential-free
// ---------------------------------------------------------------------------
section("1. THE MIGRATION TEXT — what `supabase db push` will actually apply");

let migrationText = null;
try {
  migrationText = readFileSync(MIGRATION_PATH, "utf8");
} catch {
  /* handled below */
}

if (migrationText === null) {
  ok("supabase/migrations/0144_agent_model_policy.sql exists", false, `not found at ${MIGRATION_PATH}`);
} else {
  ok("the migration file exists and is readable", true, `${migrationText.length} bytes`);

  const code = stripSqlComments(migrationText);

  // Isolated to JUST the `alter table ...;` statements — not the `comment on
  // column ... is '...'` statements that follow them. Those comments are rich
  // English prose BY DESIGN (house style — see 0044, 0047, 0096) and
  // legitimately use the word "default" and name "model_routing" while
  // explaining the columns; a check that scanned the whole file would match
  // its own documentation, the exact class of false positive CLAUDE.md
  // already names for the roadmap struck-id regex and the non-erasable-syntax
  // checker ("a pattern that describes bad code will be written down near the
  // code it describes"). The actual DDL is what matters here.
  const alterStatements = [...code.matchAll(/alter table[\s\S]*?;/gi)].map((m) => m[0]);
  const ddl = alterStatements.join("\n");
  ok("the migration contains its ALTER TABLE statements", alterStatements.length >= 2, `found ${alterStatements.length}`);

  ok("drops assistants.model_profile", /drop column if exists model_profile/i.test(ddl));

  ok(
    "adds preferred_tier, CHECK-constrained to the three tiers",
    /add column if not exists preferred_tier text[\s\S]*?check\s*\(\s*preferred_tier in \(\s*'cheap'\s*,\s*'medium'\s*,\s*'strong'\s*\)\s*\)/i.test(ddl)
  );
  ok(
    "adds fallback_tier, CHECK-constrained to the three tiers",
    /add column if not exists fallback_tier text[\s\S]*?check\s*\(\s*fallback_tier in \(\s*'cheap'\s*,\s*'medium'\s*,\s*'strong'\s*\)\s*\)/i.test(ddl)
  );
  ok(
    "adds task_ceiling_tier, CHECK-constrained to the three tiers",
    /add column if not exists task_ceiling_tier text[\s\S]*?check\s*\(\s*task_ceiling_tier in \(\s*'cheap'\s*,\s*'medium'\s*,\s*'strong'\s*\)\s*\)/i.test(ddl)
  );

  // Nullable, no default -- NULL must mean "no override", the same shape as
  // spend_cap_usd. A NOT NULL or a DEFAULT here would make every existing row
  // (there is only "mira") carry an active override the day this applies.
  ok("none of the three columns is declared NOT NULL", !/not null/i.test(ddl));
  ok("none of the three columns carries a DEFAULT", !/default/i.test(ddl));

  // THE CENTRAL REGRESSION GUARANTEE, checked at the source: the ALTER TABLE
  // statements this migration actually runs never name model_routing, so they
  // cannot be the thing that breaks it. (The header prose discusses
  // model_routing at length, deliberately -- that is Section 1's OTHER job,
  // proven above by scoping this check to the DDL alone.)
  ok("the migration's ALTER TABLE statements never reference model_routing", !/model_routing/i.test(ddl));

  // Every column ships with a comment (§13's own "ships with its reader"
  // discipline, applied to documentation as well as code).
  for (const col of ["preferred_tier", "fallback_tier", "task_ceiling_tier"]) {
    ok(
      `comment on column assistants.${col} exists`,
      new RegExp(`comment on column assistants\\.${col} is`, "i").test(migrationText)
    );
  }
}

// ---------------------------------------------------------------------------
// Section 2 — THE ASK ROUTE'S OWN TEXT — the live call site, read not run
// ---------------------------------------------------------------------------
section("2. THE ASK ROUTE — model_routing kept separate, policy actually wired in");

let routeText = null;
try {
  routeText = readFileSync(ROUTE_PATH, "utf8");
} catch {
  /* handled below */
}

if (routeText === null) {
  ok("app/api/brain/ask/route.ts exists", false, `not found at ${ROUTE_PATH}`);
} else {
  ok("the route file exists and is readable", true, `${routeText.length} bytes`);

  // THE REGRESSION CHECK THAT MATTERS MOST. model_routing's own select must
  // still be its own, single-column, unmerged query -- if a future edit folds
  // it into the policy select, an unknown column in THAT list fails the WHOLE
  // query (PostgREST errors, not a partial result) and would silently read
  // model_routing as undefined during the migrate-before-deploy window.
  // 16.F.15.2 renamed the binding this reads FROM, not the query's shape. The
  // route used to compute `const assistantKey = body.assistantKey ??
  // BUILT_IN_ASSISTANT_KEY` before it knew which door the request came through;
  // it now resolves the DOOR first and reads `agentKey` off it, so the agent
  // whose `model_routing` applies is the agent that will actually answer. The
  // property this check exists for — model_routing gets its OWN select, never
  // merged with the policy columns — is untouched, so the regex is updated
  // rather than loosened to `\w+`: a name this file does not recognise should
  // fail here and be looked at, which is what happened on this very change.
  const modelRoutingSelect = /\.from\("assistants"\)\s*\.select\("model_routing"\)\s*\.eq\("key",\s*agentKey\)\s*\.maybeSingle\(\)/;
  ok(
    "assistants.model_routing is still read by its own standalone .select(\"model_routing\")",
    modelRoutingSelect.test(routeText)
  );
  ok(
    "routeQuestion(...) is still called with Boolean(routingCfg?.model_routing), unchanged",
    /routeQuestion\(body\.question,\s*Boolean\(routingCfg\?\.model_routing\)\)/.test(routeText)
  );
  ok(
    "no .select(...) call names model_routing and preferred_tier together in one string",
    !/\.select\(\s*"[^"]*model_routing[^"]*preferred_tier[^"]*"\s*\)/i.test(routeText) &&
      !/\.select\(\s*"[^"]*preferred_tier[^"]*model_routing[^"]*"\s*\)/i.test(routeText)
  );

  // The new columns are read separately, and readModelPolicy/applyModelPolicy
  // are both actually imported and called -- not merely present in the file.
  ok(
    "the new policy columns are read via their own separate .select(...)",
    /\.select\("preferred_tier, fallback_tier, task_ceiling_tier"\)/.test(routeText)
  );
  ok(
    "readModelPolicy and applyModelPolicy are imported from lib/brain/model-policy",
    /import\s*\{\s*readModelPolicy,\s*applyModelPolicy[^}]*\}\s*from\s*"@\/lib\/brain\/model-policy"/.test(routeText)
  );
  ok("readModelPolicy(...) is actually called", /const policy = readModelPolicy\(policyRow\)/.test(routeText));
  ok("applyModelPolicy(...) is actually called", /applyModelPolicy\(routed,\s*policy,\s*chains\)/.test(routeText));

  // A service caller's forced tier must still win outright -- policy adjusts
  // `adjusted.tier`, forced overrides `adjusted.tier`, never the reverse.
  ok(
    "a forced tier (service caller only) still wins over the policy-adjusted tier",
    /const tier = forced && \["cheap", "medium", "strong"\]\.includes\(forced\) \? forced : adjusted\.tier;/.test(
      routeText
    )
  );
  ok(
    "the base classifier label survives in routing_label even when a policy fires (routed.label + policyApplied, not a replacement)",
    /`\$\{routed\.label\}\+\$\{adjusted\.policyApplied\}`/.test(routeText)
  );
}

// ---------------------------------------------------------------------------
// Section 3 — FIXTURE-BASED PROOF of the three-field precedence, no DB at all
// ---------------------------------------------------------------------------
section("3. lib/brain/model-policy.ts — pure-function proof, no database, no credentials");

// 3.1 readModelPolicy: absence at every level reads as "no policy", not as an
// invented override -- this is what keeps a partially-migrated deploy safe.
ok("readModelPolicy(null) -> null", readModelPolicy(null) === null);
ok("readModelPolicy(undefined) -> null", readModelPolicy(undefined) === null);
ok(
  "readModelPolicy({}) -> null (pre-migration shape: columns simply absent from the row)",
  readModelPolicy({}) === null
);
ok(
  "readModelPolicy(all three null) -> null (every real row today)",
  readModelPolicy({ preferred_tier: null, fallback_tier: null, task_ceiling_tier: null }) === null
);
{
  const p = readModelPolicy({ preferred_tier: "cheap", fallback_tier: null, task_ceiling_tier: null });
  ok(
    "readModelPolicy parses a single set field correctly and leaves the rest null",
    p?.preferredTier === "cheap" && p?.fallbackTier === null && p?.taskCeilingTier === null
  );
}
ok(
  "readModelPolicy treats an unrecognised value as null rather than passing it through (fails closed, matching the DB's own CHECK)",
  readModelPolicy({ preferred_tier: "bogus", fallback_tier: null, task_ceiling_tier: null }) === null
);

// 3.2 THE REGRESSION GUARANTEE: no policy -> tier and label are untouched,
// for every label the classifier can produce. This is the fixture-level proof
// that the one row with no policy set (every row, today) is unaffected.
{
  const cases = [
    { tier: "medium", label: "routing-off" },
    { tier: "cheap", label: "simple" },
    { tier: "medium", label: "standard" },
    { tier: "strong", label: "hard" },
    { tier: "medium", label: "error" },
  ];
  const allUnchanged = cases.every((routed) => {
    const r = applyModelPolicy(routed, null, {});
    return r.tier === routed.tier && r.policyApplied === null;
  });
  ok(
    "applyModelPolicy(routed, null, {}) is a no-op for every classifier label — full regression safety",
    allUnchanged,
    `checked ${cases.length} labels`
  );
}

// 3.3 preferred_tier: only stands in for the hardcoded "medium" default when
// routing is off. Must NOT override a live classifier verdict, including its
// own error-fallback path (router.ts's "fails to medium, ALWAYS" safety rule
// must survive this feature untouched).
{
  const policy = { preferredTier: "cheap", fallbackTier: null, taskCeilingTier: null };
  const whenOff = applyModelPolicy({ tier: "medium", label: "routing-off" }, policy, {});
  ok(
    "preferred_tier replaces the hardcoded medium default when routing is off",
    whenOff.tier === "cheap" && whenOff.policyApplied === "preferred:cheap"
  );
  const whenLive = applyModelPolicy({ tier: "strong", label: "hard" }, policy, {});
  ok(
    "preferred_tier does NOT override a live classifier verdict",
    whenLive.tier === "strong" && whenLive.policyApplied === null
  );
  const whenErrored = applyModelPolicy({ tier: "medium", label: "error" }, policy, {});
  ok(
    "preferred_tier does NOT fire on a classifier error either — router.ts's \"fails to medium, ALWAYS\" safety rule is untouched",
    whenErrored.tier === "medium" && whenErrored.policyApplied === null
  );
}

// 3.4 task_ceiling_tier: clamps down, never up.
{
  const policy = { preferredTier: null, fallbackTier: null, taskCeilingTier: "medium" };
  const capped = applyModelPolicy({ tier: "strong", label: "hard" }, policy, {});
  ok(
    "task_ceiling_tier clamps a stronger verdict down to the ceiling",
    capped.tier === "medium" && capped.policyApplied === "ceiling:medium"
  );
  const untouched = applyModelPolicy({ tier: "cheap", label: "simple" }, policy, {});
  ok(
    "task_ceiling_tier never raises a weaker verdict up to itself",
    untouched.tier === "cheap" && untouched.policyApplied === null
  );
}

// 3.5 fallback_tier: only when the resolved tier is structurally unusable
// right now (empty or fully exhausted chain) -- not on the ordinary path.
{
  const policy = { preferredTier: null, fallbackTier: "cheap", taskCeilingTier: null };
  const whenEmpty = applyModelPolicy({ tier: "strong", label: "hard" }, policy, { strong: [] });
  ok(
    "fallback_tier fires when the resolved tier's chain is empty",
    whenEmpty.tier === "cheap" && whenEmpty.policyApplied === "fallback:cheap"
  );
  const whenExhausted = applyModelPolicy(
    { tier: "strong", label: "hard" },
    policy,
    { strong: [{ exhausted: true }, { exhausted: true }] }
  );
  ok(
    "fallback_tier fires when every model in the resolved tier's chain is exhausted",
    whenExhausted.tier === "cheap" && whenExhausted.policyApplied === "fallback:cheap"
  );
  const whenUsable = applyModelPolicy(
    { tier: "strong", label: "hard" },
    policy,
    { strong: [{ exhausted: false }] }
  );
  ok(
    "fallback_tier does NOT fire when the resolved tier has a usable model — the ordinary path is untouched",
    whenUsable.tier === "strong" && whenUsable.policyApplied === null
  );
}

// 3.6 THE WORKED CASE — precisely the roadmap's own example ("a domain lookup
// does not need the strong tier"), and the concrete answer to "does setting a
// value on mira's column actually change which tier gets selected". This is
// the single check the whole item stands or falls on.
{
  const before = applyModelPolicy(
    { tier: "strong", label: "hard" },
    /* mira, today: */ null,
    {}
  );
  const noPolicyRow = readModelPolicy({ preferred_tier: null, fallback_tier: null, task_ceiling_tier: null });
  const after = applyModelPolicy(
    { tier: "strong", label: "hard" },
    /* mira, with task_ceiling_tier set to medium: */ readModelPolicy({
      preferred_tier: null,
      fallback_tier: null,
      task_ceiling_tier: "medium",
    }),
    {}
  );
  ok(
    "BEFORE: a question the classifier calls hard resolves to strong, as it does today",
    before.tier === "strong"
  );
  ok("mira's row today parses to no policy at all", noPolicyRow === null);
  ok(
    "AFTER: setting assistants.task_ceiling_tier='medium' on that SAME row changes the SAME hard question's tier from strong to medium",
    after.tier === "medium",
    `before=${before.tier} after=${after.tier}`
  );
}

// ---------------------------------------------------------------------------
// Section 4 — THE LIVE DATABASE
// ---------------------------------------------------------------------------
section("4. THE LIVE DATABASE");

const env = loadEnvLocal();
const hasCredentials = Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);

if (!hasCredentials) {
  console.log("  SKIPPED — no Supabase credentials in this environment (expected in CI).");
  console.log("  Sections 1-3 above do not need one and were checked in full; this repo's own");
  console.log("  discipline (CLAUDE.md, credential-free crash safety) is what this section proves.");
  notExercised.push(
    "the live model_routing baseline and the live policy columns — no credentials in this environment"
  );
} else {
  const sb = v2Client(env);

  // 4a. THE REGRESSION BASELINE — needs no migration. model_routing has
  // existed since 0047 and must read exactly as it always has.
  console.log("\n  4a. model_routing baseline (no migration required, must always run)");
  const { data: mira, error: miraErr } = await sb
    .from("assistants")
    .select("key, model_routing")
    .eq("key", "mira")
    .maybeSingle();
  if (miraErr) {
    ok("read assistants.model_routing for mira", false, miraErr.message);
  } else {
    ok(
      "assistants.model_routing for mira reads as a real boolean, unaffected by this change",
      typeof mira?.model_routing === "boolean",
      `model_routing=${mira?.model_routing}`
    );
  }

  // 4b. THE NEW COLUMNS — expected to be absent until the coordinating
  // session runs `supabase db push` at the wave boundary. A plain select,
  // never { count: "exact", head: true } — that option returns error: null
  // even against a column that does not exist (this repo's own documented
  // trap), which would misread "not applied" as "applied, null values".
  console.log("\n  4b. the new columns (preferred_tier / fallback_tier / task_ceiling_tier)");
  const { data: cols, error: colsErr } = await sb
    .from("assistants")
    .select("preferred_tier, fallback_tier, task_ceiling_tier")
    .eq("key", "mira")
    .maybeSingle();

  const applied = !colsErr;
  if (!applied) {
    console.log("    SKIPPED — migration 0144 has not been applied to this database yet.");
    console.log("    This is the expected, honest state: this lane does not run `supabase db push`;");
    console.log("    another session applies it at the wave boundary once every lane is verified.");
    if (REQUIRE_DB) {
      console.log("    --require-db was passed, so this counts as a failure.");
      fail++;
    }
    notExercised.push(
      "the live preferred_tier/fallback_tier/task_ceiling_tier columns and model_profile's removal — needs migration 0144 applied; proven instead by the migration's own text (section 1) and by fixtures (section 3)"
    );
  } else {
    ok(
      "mira's row has all three new columns, and all three are NULL — unchanged behaviour on the one real row",
      cols?.preferred_tier == null && cols?.fallback_tier == null && cols?.task_ceiling_tier == null,
      `preferred_tier=${cols?.preferred_tier} fallback_tier=${cols?.fallback_tier} task_ceiling_tier=${cols?.task_ceiling_tier}`
    );

    const { error: profileErr } = await sb.from("assistants").select("model_profile").limit(1);
    ok(
      "assistants.model_profile no longer exists (dropped)",
      Boolean(profileErr),
      profileErr ? profileErr.message : "still present — the drop did not take"
    );

    // Live end-to-end: read the row exactly as the ask route now does, in two
    // separate queries, and confirm readModelPolicy parses it the same way
    // the fixtures in section 3 already proved.
    const { data: routingCfg } = await sb.from("assistants").select("model_routing").eq("key", "mira").maybeSingle();
    ok(
      "model_routing is STILL readable, live, after the migration that touched the same table",
      typeof routingCfg?.model_routing === "boolean"
    );
    const parsed = readModelPolicy(cols);
    ok(
      "readModelPolicy(...) against the LIVE row agrees with the fixture behaviour: no policy set -> null",
      parsed === null
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════
if (PROVE_FAILURE) {
  section("--prove-failure — the suite must be able to fail");
  // Deliberately assert the opposite of 3.4's real behaviour, so this only
  // passes if the ceiling check above is not actually reading applyModelPolicy's
  // real return value.
  const capped = applyModelPolicy(
    { tier: "strong", label: "hard" },
    { preferredTier: null, fallbackTier: null, taskCeilingTier: "medium" },
    {}
  );
  ok(
    "[injected] task_ceiling_tier='medium' leaves a 'hard' question on strong",
    capped.tier === "strong",
    "expected to be FALSE against the real function — if this shows PASS, section 3.4 is not exercising applyModelPolicy for real"
  );
}

// ── 16.F.35 — A KEYLESS PROVIDER CANNOT BE SWITCHED ON ─────────────────────
//
// Rupash, 2026-08-31: *"how can this be active when the KEY is missing?"* The
// console displayed BOTH facts on one screen, and the toggle never consulted
// the one it had already computed — `client.money` shown on every role while
// gating nothing, in a different table.
//
// What it costs is not cosmetic. `providerFor()` THROWS on a missing key by
// design (16.0.4: an unbuilt provider must fail where the request is built),
// so an ACTIVE KEYLESS PROVIDER SITS IN THE FAILOVER CHAIN AS A LIVE TRAP.
// Ordinary traffic never reaches it; the moment the provider above it cools —
// Moonshot returned `429 engine overloaded` twice during the session that
// found this — the one path that exists to rescue a failing question is the
// path that throws.
{
  const toggleSrc = readFileSync(path.join(WEB, "app", "api", "admin", "models", "route.ts"), "utf8");
  const toggle = toggleSrc.slice(
    toggleSrc.indexOf('case "toggle_provider"'),
    toggleSrc.indexOf('case "toggle_model"')
  );

  ok(
    "activating a provider checks its api_key_env is actually set",
    /next === "active"/.test(toggle) && /process\.env\[p\.api_key_env/.test(toggle),
    "the page already computed this and the toggle ignored it"
  );
  // ONE-DIRECTIONAL ON PURPOSE. Turning a provider OFF is how you stop a
  // problem, and a check that can block the off switch is worse than none.
  ok(
    "…and the guard never blocks switching one OFF",
    /if \(next === "active" && p\.api_key_env\)/.test(toggle),
    "the off switch must work especially while something is broken"
  );
  ok(
    "the refusal names the variable and where to set it",
    /is not set in this environment/.test(toggle) && /Vercel/.test(toggle),
    "a refusal that does not say what to do is a dead end"
  );
}

// ── 16.F.38 — A TIER MAY NEVER BE LEFT WITH NOTHING TO ANSWER IT ───────────
//
// Rupash, 2026-08-31: *"when I disabled one provider then the models should
// also automatically disabled and system should then use other active
// providers and models … we need to ensure we can't disable the default
// Provider and Model."*
//
// The second half already happened — `loadChains()` reads
// `model_providers.status` — and the first half is a DISPLAY question, not a
// data one: flipping every `models.status` when a provider goes off would
// destroy settings that could not be restored when it came back.
//
// WHAT IS ENFORCED IS THE PRINCIPLE, NOT THE LITERAL RULE. There is no
// `is_default` column; the default is DERIVED (lowest order among reachable
// models), so disabling the first of two healthy models simply promotes the
// second — which is what a failover chain is for. Forbidding that would force
// a two-step on the safe case and do nothing about the dangerous one: a tier
// left with NO reachable model, where `TIER_MODELS` in the code silently takes
// over and the console shows nothing serving it.
{
  const routeSrc = readFileSync(path.join(WEB, "app", "api", "admin", "models", "route.ts"), "utf8");

  ok(
    "reachability counts BOTH the model's status and its provider's",
    /activeProviders\.has\(m\.provider_key/.test(routeSrc) && /m\.status !== "active"/.test(routeSrc),
    "a model switched on under a provider switched off answers nothing"
  );
  ok(
    "switching a MODEL off is refused when it would empty a tier",
    /case "toggle_model"[\s\S]{0,1400}tiersEmptiedBy/.test(routeSrc),
    ""
  );
  // SCOPED TO THE BRANCH, not to a character distance. The first version used
  // `[\s\S]{0,2000}` and failed because the explanatory comment inside the
  // branch pushed the guard past the window — an assertion whose truth depends
  // on how much prose sits between two lines is measuring the wrong thing.
  const providerBranch = routeSrc.slice(
    routeSrc.indexOf('case "toggle_provider"'),
    routeSrc.indexOf('case "toggle_model"')
  );
  ok(
    "switching a PROVIDER off is refused when it would empty a tier",
    /tiersEmptiedBy/.test(providerBranch),
    "every model serving that tier can belong to the one provider being switched off"
  );
  // THE REFUSAL HAS TO SAY WHICH TIER. "Cannot disable" with no tier named
  // sends somebody hunting through three chains to find the one that matters.
  ok(
    "…and the refusal names the tier it would empty",
    /emptied\.join\(" and "\)/.test(routeSrc),
    ""
  );
  // ONE-DIRECTIONAL, like the key guard: switching something ON can never
  // empty a tier, and the off switch must never be blocked by a bug in a
  // check about switching off.
  ok(
    "the guards only run on the way OFF",
    (routeSrc.match(/if \(next === "inactive"\)/g) ?? []).length >= 2,
    "switching on cannot empty a tier, so it is not checked"
  );

  const tableSrc = readFileSync(path.join(WEB, "app", "admin", "models", "models-table.tsx"), "utf8");
  ok(
    "the console shows which model is the default, per tier",
    /defaultByTier/.test(tableSrc) && /default for/.test(tableSrc),
    "Rupash could not tell which one would answer"
  );
  // DERIVED, NEVER STORED. A stored is_default would be a second answer to a
  // question the chain already answers, free to disagree with it — the
  // readFixtureDates lesson, in a table.
  //
  // COMMENTS STRIPPED FIRST, and this is the FOURTH time in this repo that a
  // checker matched its own documentation: the struck-id regex read the
  // roadmap entry describing it, `check-eval-imports` matched the comment
  // quoting the syntax it forbids, `thinking-auto` went red on a header
  // explaining why Anthropic must not disable thinking — and this one failed
  // on the comment above saying there IS no `is_default` column. **A prose
  // mention is not an implementation**, and a checker that cannot tell them
  // apart eventually fails on the sentence explaining why it exists.
  const tableCode = tableSrc.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  ok(
    "…derived from the chain rather than stored in a column",
    !/is_default/.test(tableCode) && /fallback_order/.test(tableCode),
    "two sources of truth for which model answers is how they drift"
  );
  ok(
    "an active model under an inactive provider is shown as unreachable",
    /provider off — not reachable/.test(tableSrc),
    "showing it as active is the same lie the key badge told before 16.F.35"
  );
}

// ── 16.F.44 — PROVIDER FIRST, THEN MODEL, AND THE SCREEN SAYS SO ───────────
//
// Rupash's redesign: *"only one provider will work at the time and not two …
// the system should exhaust the available suitable models within the
// current/default provider before moving to the next provider"*, and *"we
// should know which provider is currently default and what models are default
// models for this provider."*
//
// The half that is easy to get wrong is not the UI — it is that the SCREEN
// and the ROUTER must sort by the same keys. They very nearly did not: this
// page ordered a tier by `fallback_order` alone, which was correct until 0185
// made position unique per (provider, tier) so two providers could both hold
// first place. From that moment ordering by position alone names the wrong
// default, on the one screen whose whole job is to say which model answers.
{
  const registry = readFileSync(path.join(WEB, "lib", "brain", "llm", "registry.ts"), "utf8");
  const table = readFileSync(path.join(WEB, "app", "admin", "models", "models-table.tsx"), "utf8");
  const modelsRoute = readFileSync(path.join(WEB, "app", "api", "admin", "models", "route.ts"), "utf8");

  ok(
    "the router sorts provider-priority first, position second",
    /providerRank\.get\(a\.providerKey\)[\s\S]{0,160}fallbackOrder/.test(registry),
    "position is per-provider since 0185, so sorting by it alone interleaves vendors"
  );
  ok(
    "…and the console sorts by the SAME two keys",
    /providerRank\.get\(a\.provider_key\)[\s\S]{0,200}fallback_order/.test(table),
    "a screen that sorts differently from the router states the wrong default"
  );
  // DERIVED, NOT STORED — which is what makes "disable the default and the
  // next one takes over" true with no second edit anywhere.
  ok(
    "the default provider is derived from priority and status",
    /activeByPriority/.test(table) && /const defaultProvider = activeByPriority\[0\]/.test(table),
    ""
  );
  ok(
    "…and every provider carries a visible role: default, fallback #n, or disabled",
    /fallback #\$\{idx\}/.test(table) && /"disabled"/.test(table) && /"default"/.test(table),
    "Rupash could not tell which provider was in charge"
  );
  ok(
    "models are grouped under their provider rather than listed flat",
    /startsProvider/.test(table) && /groupedModels/.test(table),
    "every model must belong to a provider and the UI must show it"
  );
  // A TIER WITH NOTHING REACHABLE MUST SAY SO. An empty cell reads as "none
  // configured"; the truth is that a value compiled into the code is answering
  // every question of that shape.
  ok(
    "a tier with no reachable model is called out, not left blank",
    /nothing reachable/.test(table),
    "an empty cell hides the built-in fallback taking over"
  );
  ok(
    "provider priority is editable from the console",
    /set_provider_priority/.test(modelsRoute) && /set_provider_priority/.test(table),
    "otherwise the failover order is a deploy, not a decision"
  );
  // 0185 makes priority unique, so a reorder has to resequence rather than
  // collide — the difference between a control and a puzzle.
  ok(
    "…and reordering resequences the others instead of failing on the unique index",
    /1000 \+ i/.test(modelsRoute),
    "moving a provider to #1 necessarily displaces whoever held it"
  );
}

// ── 16.F.49 / 16.F.50 — DELETE, AND A MATRIX THAT CAN BE READ ─────────────
//
// Rupash: *"models & provider can't be deleted from backend and we need
// function to delete … so that the UI is clean"*, *"what is the setting if
// the simple model fails and then what next model it will pickup etc etc.. I
// can't see that matrix in the backend"*, and *"shorten comments from the
// Model Page as it increase the height of the row."*
//
// The matrix one is the most instructive. The information was already on the
// page — as a run-on arrow chain — and he read the page and could not find
// the answer. **That settles it: a sentence you have to parse is not a
// matrix.** It is now one row per step.
{
  const routeSrc = readFileSync(path.join(WEB, "app", "api", "admin", "models", "route.ts"), "utf8");
  const tableSrc = readFileSync(path.join(WEB, "app", "admin", "models", "models-table.tsx"), "utf8");

  ok(
    "a model can be deleted, and a provider can be deleted",
    /case "delete_model"/.test(routeSrc) && /case "delete_provider"/.test(routeSrc),
    ""
  );
  // THE SAME GUARD AS DISABLING, and it matters more here: a delete cannot be
  // undone by a toggle.
  ok(
    "…and neither may empty a tier",
    /case "delete_model"[\s\S]*?tiersEmptiedBy/.test(routeSrc) &&
      /case "delete_provider"[\s\S]*?tiersEmptiedBy/.test(routeSrc),
    "deleting is disabling and then some"
  );
  ok(
    "…an INACTIVE model is deletable, which is the case that prompted this",
    /m\.status === "active"[\s\S]{0,400}tiersEmptiedBy/.test(routeSrc),
    "a row already out of every chain cannot empty one — that is the duplicate Sonnet"
  );
  // The audited helper hardcoded "update"; a delete that audits as a delete
  // but performs an update would silently leave the row in place.
  ok(
    "the delete is performed as a delete, not audited as one and left in place",
    /writeAction: "insert" \| "update" \| "delete"/.test(routeSrc) &&
      /p_action: writeAction/.test(routeSrc),
    "the helper used to hardcode update"
  );
  // A PROVIDER DELETE CASCADES. Saying so before it happens is the difference
  // between a control and a trap.
  ok(
    "deleting a provider warns that its models go with it, with the count",
    /also deletes its \$\{mine\} model/.test(tableSrc),
    "models.provider_key cascades (0038)"
  );

  ok(
    "the failover matrix is a table with a step per row",
    /Failover matrix/.test(tableSrc) && /"Complexity", "Step", "Provider", "Model", "Role"/.test(tableSrc),
    "he read the arrow-chain version and could not find the answer"
  );
  // NAMING WHY a step exists is what turns a list into an explanation.
  ok(
    "…and each step says whether it is another model or another provider",
    /next model, same provider/.test(tableSrc) && /next provider/.test(tableSrc),
    "his rule: exhaust the provider before moving on"
  );
  ok(
    "long notes are clamped rather than allowed to set the row height",
    /line-clamp-2/.test(tableSrc) && /title=\{m\.notes\}/.test(tableSrc),
    "shortened at the source in 0188 too; the clamp stops the next one undoing it"
  );
}

console.log(`\n${pass} passed, ${fail} failed`);
if (notExercised.length) {
  console.log("\nNOT EXERCISED:");
  for (const n of notExercised) console.log(`  · ${n}`);
}
console.log("");

// process.exitCode, NEVER process.exit() — the Windows/libuv trap this repo
// has already hit once with a Supabase keep-alive socket still closing.
process.exitCode = fail === 0 ? 0 : 1;
