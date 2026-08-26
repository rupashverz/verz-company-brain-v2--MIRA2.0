#!/usr/bin/env node
/**
 * §16.B.8 — policy as enforceable data: does `policies` + lib/brain/policy.ts
 * actually refuse something, is it wired into the one real call site at the
 * right point, and does the seeded rule match the live tool registry exactly?
 *
 *   node evals/policy.mjs
 *   node evals/policy.mjs --prove-failure   # seeds a corrupted wiring order;
 *                                             # must be caught or this suite
 *                                             # is decorative
 *
 * ── THE HONEST LIMIT OF THIS SUITE, STATED FIRST ────────────────────────────
 *
 * The system is read-only by design (CLAUDE.md's own "Read-only by design"
 * section), so no live request can ever produce a real refusal from the
 * seeded rule — there is no tool outside the allowlist for anyone to call.
 * Sections 1-2 prove the DECISION function refuses a constructed case, in
 * memory, with zero I/O — the same shape evals/agent-links.mjs uses for
 * edge_not_allowed/user_not_permitted, which also cannot be produced by live
 * data (one real agent exists there; zero unvetted tools exist here).
 * Section 5 goes one step further where it can: it runs the REAL exported
 * function against the REAL, live seeded row, with only the SUBJECT
 * (the tool-name list) constructed — nothing is written anywhere.
 *
 * ── WHY THE RULES ARE IMPORTED RATHER THAN RESTATED ─────────────────────────
 *
 * `evaluateToolCallPolicies` and `checkToolCallPolicies` live in
 * lib/brain/policy.ts and are the SAME functions route.ts calls. A suite that
 * reimplemented "what counts as a violation" would prove the suite agrees
 * with itself — the readFixtureDates() failure, aimed at a permission gate.
 *
 * ── WHY TEXT-SCANNING, NOT IMPORTING, FOR route.ts AND tools.ts ─────────────
 *
 * route.ts imports next/server and a dozen @/ aliases; tools.ts imports
 * @/lib/brain/client360, @/lib/brain/website360 and others. Neither survives
 * raw Node — the exact reason lib/brain/policy.ts itself avoids importing
 * tools.ts (see that file's header). So both are read as TEXT here, the same
 * choice evals/permission-order.mjs, check-reasoners.mjs and
 * check-sources-drift.mjs already made for the same reason.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvLocal, v2Client } from "../scripts/corpus-measure.mjs";

const { evaluateToolCallPolicies, checkToolCallPolicies } = await import("../lib/brain/policy.ts");

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "..");
const REPO = path.resolve(WEB, "..", "..");
const ROUTE_PATH = path.join(WEB, "app", "api", "brain", "ask", "route.ts");
const TOOLS_PATH = path.join(WEB, "lib", "brain", "tools.ts");
const MIGRATIONS_DIR = path.join(REPO, "supabase", "migrations");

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
console.log("16.B.8 — POLICY AS ENFORCEABLE DATA");
console.log("=".repeat(78));

// ═══════════════════════════════════════════════════════════════════════════
section("1. THE DECISION, in memory — every branch evaluateToolCallPolicies can take");

const ALLOWLIST_ROW = {
  policy_key: "unvetted_tool_requires_approval",
  scope: "tool_call",
  condition_type: "tool_not_in_allowed_set",
  condition: { allowed_tool_names: ["search_clients", "client_360"] },
  action: "require_approval",
  reason: "test fixture — the real seeded reason text lives in the migration, not here",
  active: true,
};

{
  const d = evaluateToolCallPolicies([], ["search_clients"]);
  check("no policies at all: allow", d.verdict === "allow");
}
{
  const d = evaluateToolCallPolicies([ALLOWLIST_ROW], ["search_clients", "client_360"]);
  check("every offered tool is on the allowlist: allow", d.verdict === "allow", JSON.stringify(d));
}
{
  const d = evaluateToolCallPolicies([ALLOWLIST_ROW], ["search_clients", "delete_client_record"]);
  check(
    "THE CORE PROOF — a tool outside the allowlist fires the seeded action",
    d.verdict === "require_approval" && d.policyKey === "unvetted_tool_requires_approval",
    JSON.stringify(d)
  );
  check(
    "...and names exactly the offending tool, not the whole offered set",
    d.detail === 'not covered by policy "unvetted_tool_requires_approval": delete_client_record',
    d.detail
  );
}
{
  const inactive = { ...ALLOWLIST_ROW, active: false };
  const d = evaluateToolCallPolicies([inactive], ["delete_client_record"]);
  check("an INACTIVE row never fires, even when its condition would violate", d.verdict === "allow", JSON.stringify(d));
}
{
  const wrongScope = { ...ALLOWLIST_ROW, scope: "ai_action" };
  const d = evaluateToolCallPolicies([wrongScope], ["delete_client_record"]);
  check("a row scoped to something other than tool_call is ignored here", d.verdict === "allow", JSON.stringify(d));
}
for (const action of ["refuse", "require_approval", "flag"]) {
  const row = { ...ALLOWLIST_ROW, policy_key: `test_${action}`, action };
  const d = evaluateToolCallPolicies([row], ["delete_client_record"]);
  check(`action=${action} is reported verbatim in the verdict`, d.verdict === action, JSON.stringify(d));
}
{
  // Severity ordering: refuse > require_approval > flag, regardless of array
  // order — the mechanism 16.B.8's migration names as needing no priority
  // column while exactly one rule exists, proven here against two.
  const flagRow = { ...ALLOWLIST_ROW, policy_key: "flag_rule", action: "flag", condition: { allowed_tool_names: ["search_clients"] } };
  const refuseRow = { ...ALLOWLIST_ROW, policy_key: "refuse_rule", action: "refuse", condition: { allowed_tool_names: ["search_clients"] } };
  const d = evaluateToolCallPolicies([flagRow, refuseRow], ["delete_client_record"]);
  check("when both a flag rule and a refuse rule fire, refuse wins", d.verdict === "refuse" && d.policyKey === "refuse_rule", JSON.stringify(d));
  const d2 = evaluateToolCallPolicies([refuseRow, flagRow], ["delete_client_record"]);
  check("...regardless of which order they appear in the array", d2.verdict === "refuse" && d2.policyKey === "refuse_rule", JSON.stringify(d2));
}
{
  const unknownType = { ...ALLOWLIST_ROW, condition_type: "some_future_16_b_3_condition", condition: {} };
  const d = evaluateToolCallPolicies([unknownType], ["search_clients"]);
  check(
    "an unrecognised condition_type FAILS CLOSED (every tool treated as violating), not open",
    d.verdict === "require_approval",
    JSON.stringify(d)
  );
}
{
  const malformed = { ...ALLOWLIST_ROW, condition: { allowed_tool_names: "not-an-array" } };
  const d = evaluateToolCallPolicies([malformed], ["search_clients"]);
  check("a malformed condition (allowed_tool_names not an array) fails closed, not open", d.verdict === "require_approval", JSON.stringify(d));
}

// ═══════════════════════════════════════════════════════════════════════════
section("2. THE I/O HALF, checkToolCallPolicies, against a MOCKED client — no network, no DB");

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
  const d = await checkToolCallPolicies(client, undefined);
  check(
    "offeredTools=undefined (service caller, 16.B.18.3's own hole) short-circuits to allow with ZERO round trips",
    d.verdict === "allow",
    "from() would have thrown if called — it was not"
  );
}
{
  const { client, seen } = mockSupabase({ data: [ALLOWLIST_ROW], error: null });
  const d = await checkToolCallPolicies(client, new Set(["search_clients", "delete_client_record"]));
  check(
    "a real (mocked) read is scoped to scope=tool_call and active=true",
    seen.from === "policies" &&
      seen.eq.some(([c, v]) => c === "scope" && v === "tool_call") &&
      seen.eq.some(([c, v]) => c === "active" && v === true),
    JSON.stringify(seen)
  );
  check("...and the fetched row drives a real refusal via the SAME pure function as section 1", d.verdict === "require_approval", JSON.stringify(d));
}
{
  const { client } = mockSupabase({
    data: null,
    error: { code: "PGRST205", message: "Could not find the table 'public.policies' in the schema cache" },
  });
  const d = await checkToolCallPolicies(client, new Set(["search_clients"]));
  check(
    "policies table missing (migrate-before-deploy window): ALLOW, not refuse — same contract as access.ts's isMissingFunction",
    d.verdict === "allow",
    JSON.stringify(d)
  );
}
{
  const { client } = mockSupabase({ data: null, error: { code: "53300", message: "too many connections" } });
  const d = await checkToolCallPolicies(client, new Set(["search_clients"]));
  check("any OTHER read error fails CLOSED (refuse), not open", d.verdict === "refuse" && d.reason === "policy_unavailable", JSON.stringify(d));
}

// ═══════════════════════════════════════════════════════════════════════════
section("3. WIRED — checkToolCallPolicies is a real call site in route.ts, at the right point");

function stripComments(src) {
  let out = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === "/" && d === "/") {
      while (i < n && src[i] !== "\n") {
        out += " ";
        i++;
      }
    } else if (c === "/" && d === "*") {
      out += "  ";
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) {
        out += src[i] === "\n" ? "\n" : " ";
        i++;
      }
      out += "  ";
      i += 2;
    } else if (c === '"' || c === "'" || c === "`") {
      const quote = c;
      out += " ";
      i++;
      while (i < n && src[i] !== quote) {
        if (src[i] === "\\") {
          out += "  ";
          i += 2;
          continue;
        }
        out += src[i] === "\n" ? "\n" : " ";
        i++;
      }
      out += " ";
      i++;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}
function lineOf(text, index) {
  return text.slice(0, index).split("\n").length;
}
function findFirst(raw, clean, pattern, label) {
  const m = clean.match(pattern);
  if (!m) return null;
  return { key: label, line: lineOf(raw, m.index), index: m.index };
}
function assertOrder(sequence, declared) {
  const observed = [...sequence].sort((a, b) => a.line - b.line).map((s) => s.key);
  const filtered = observed.filter((k) => declared.includes(k));
  const violations = [];
  for (let i = 1; i < filtered.length; i++) {
    const prevIdx = declared.indexOf(filtered[i - 1]);
    const curIdx = declared.indexOf(filtered[i]);
    if (prevIdx > curIdx) violations.push(`${filtered[i - 1]} precedes ${filtered[i]} in source, but is declared after it`);
  }
  return { ok: violations.length === 0, violations, observed: filtered };
}

const routeRaw = readFileSync(ROUTE_PATH, "utf8");
const routeClean = stripComments(routeRaw);

// Against RAW text, deliberately — stripComments blanks string CONTENTS too
// (so a call name merely mentioned inside a string cannot false-positive the
// call-site scan below), which is exactly wrong for finding an import
// specifier, since the thing being searched for IS a string literal.
const importCall = findFirst(routeRaw, routeRaw, /from\s+"@\/lib\/brain\/policy"/, "import");
check("route.ts imports from @/lib/brain/policy", Boolean(importCall), importCall ? `line ${importCall.line}` : "NOT FOUND");

const calls = {
  allowedToolNames: findFirst(routeRaw, routeClean, /await\s+allowedToolNames\(\s*supabase/, "allowedToolNames"),
  checkToolCallPolicies: findFirst(routeRaw, routeClean, /await\s+checkToolCallPolicies\(\s*supabase/, "checkToolCallPolicies"),
  directRun: findFirst(routeRaw, routeClean, /direct\.run\(\{/, "directRun"),
};
for (const [key, c] of Object.entries(calls)) {
  check(`${key} found in route.ts`, Boolean(c), c ? `line ${c.line}` : "NOT FOUND");
}

const DECLARED_ORDER = ["allowedToolNames", "checkToolCallPolicies", "directRun"];
if (Object.values(calls).every(Boolean)) {
  const real = Object.values(calls);
  const result = assertOrder(real, DECLARED_ORDER);
  check(
    "allowedToolNames < checkToolCallPolicies < directRun — the tool set exists before policy runs, and policy runs before the model is ever called",
    result.ok,
    result.ok ? result.observed.join(" < ") : result.violations.join("; ")
  );

  // PROVE THE CHECKER HAS TEETH — unconditionally, not only under
  // --prove-failure, matching evals/permission-order.mjs's own section 7.
  // Construct the WRONG order without ever touching route.ts and confirm
  // assertOrder() flags it, or section 3's PASS above proves nothing.
  const corrupted = real.map((c) => ({ ...c }));
  const ai = corrupted.findIndex((c) => c.key === "allowedToolNames");
  const pi = corrupted.findIndex((c) => c.key === "checkToolCallPolicies");
  const tmp = corrupted[ai].line;
  corrupted[ai] = { ...corrupted[ai], line: corrupted[pi].line };
  corrupted[pi] = { ...corrupted[pi], line: tmp };
  const brokenResult = assertOrder(corrupted, DECLARED_ORDER);
  const detected = check(
    "swapping allowedToolNames and checkToolCallPolicies's recorded positions IS detected as a violation",
    !brokenResult.ok,
    brokenResult.ok ? "NOT DETECTED — assertOrder() is vacuous, the PASS above proves nothing" : brokenResult.violations.join("; ")
  );

  if (PROVE_FAILURE) {
    const stillDetected = check(
      "[--prove-failure] the corrupted sequence is caught on a second, independent evaluation",
      !assertOrder(corrupted, DECLARED_ORDER).ok
    );
    if (!detected || !stillDetected) {
      console.error("\n--prove-failure DID NOT BREAK ANYTHING — assertOrder() is not actually testing order.");
    } else {
      console.log("\nSeed produced a detected violation, as it must.");
    }
  }
} else {
  check("order assertion skipped — not all three call sites were found above", false);
}

// ═══════════════════════════════════════════════════════════════════════════
section("4. THE SEEDED ALLOWLIST MATCHES THE LIVE TOOL REGISTRY — text-scanned, no import needed");

// Against RAW text, deliberately, for the same reason as the import check
// above: a tool's `name` IS a string literal, so stripComments (which blanks
// string contents on purpose, to keep the WIRING scan above from
// false-positiving on a call name mentioned inside a comment or string) would
// blank out the very thing being extracted here.
const toolsRaw = readFileSync(TOOLS_PATH, "utf8");
const toolNameMatches = [...toolsRaw.matchAll(/^ {4}name: "([a-z_0-9]+)",?\s*$/gm)].map((m) => m[1]);
check("lib/brain/tools.ts: found tool name declarations", toolNameMatches.length > 0, `${toolNameMatches.length} found`);

// Scan every migration, not just 0133 — CORRECTED 16.F.20 (2026-08-26). 0133
// is applied and immutable, so a later change to this seeded row (0159 added
// client_tickets) can only ever be a fresh UPDATE in its own migration, same
// as any other seeded data. Reading 0133 alone found the row's ORIGINAL
// shape forever and would have flagged every real future addition as
// "missing from the seed" — the same single-migration blind spot
// sources-gate.mjs's parseToolSources() had, fixed there minutes before this
// exact class of bug turned up here too. Migrations sort in application
// order, so the LAST 'allowed_tool_names' found across the directory is
// what the live row actually holds — same reasoning Postgres itself applies
// to a row touched by an INSERT and then a later UPDATE.
let migrationAllowlist = [];
try {
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
  for (const f of files) {
    const raw = readFileSync(path.join(MIGRATIONS_DIR, f), "utf8");
    const seedMatch = raw.match(/'allowed_tool_names',\s*jsonb_build_array\(([\s\S]*?)\)/);
    if (seedMatch) migrationAllowlist = [...seedMatch[1].matchAll(/'([a-z_0-9]+)'/g)].map((m) => m[1]);
  }
  check("unvetted_tool_requires_approval's current allowed_tool_names was extracted (latest migration to touch it, not just 0133)", migrationAllowlist.length > 0, `${migrationAllowlist.length} found`);
} catch (e) {
  check("supabase/migrations is readable", false, String(e.message ?? e));
}

const toolSet = new Set(toolNameMatches);
const seedSet = new Set(migrationAllowlist);
const missingFromSeed = [...toolSet].filter((t) => !seedSet.has(t));
const extraInSeed = [...seedSet].filter((t) => !toolSet.has(t));
check(
  "every real tool in tools.ts is on the seeded allowlist (no live tool would be silently blocked)",
  missingFromSeed.length === 0,
  missingFromSeed.length ? `missing: ${missingFromSeed.join(", ")}` : `${toolNameMatches.length} of ${toolNameMatches.length}`
);
check(
  "the seeded allowlist names nothing that does not exist as a real tool (no dead entries)",
  extraInSeed.length === 0,
  extraInSeed.length ? `extra: ${extraInSeed.join(", ")}` : "exact match"
);
// CORRECTED 16.F.20 (2026-08-26) — this used to assert "exactly 9 tools",
// a literal from the day 0133 shipped. client_tickets (16.F.20) was the
// first new tool added since, and this check failed against its own correct
// state: the allowlist DID grow to 10, in the same migration, matching
// tools.ts exactly -- which the two checks above already prove both
// directions. A hardcoded count adds nothing a set-equality check does not
// already cover and goes stale on every legitimately added tool; what those
// two checks cannot see is a DUPLICATE declaration inside tools.ts, since a
// Set silently absorbs one -- that is the one thing worth checking here.
check(
  "lib/brain/tools.ts declares no tool name twice (a Set would hide it from the checks above)",
  toolNameMatches.length === toolSet.size,
  toolNameMatches.length === toolSet.size ? `${toolSet.size} distinct` : `${toolNameMatches.length} declared, only ${toolSet.size} distinct`
);

// ═══════════════════════════════════════════════════════════════════════════
section("5. LIVE — the real seeded row, the real reader function, a constructed subject. Nothing written.");
{
  const env = loadEnvLocal();
  const hasCredentials = Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);
  if (!hasCredentials) {
    console.log("  SKIPPED — no Supabase credentials in this environment (expected in CI / npm run gate).");
    console.log("  Nothing below was checked live. Sections 1-4 above are unaffected — they need no network.");
  } else {
    const db = v2Client(env); // exits 2 if this is not v2

    const { data: rows, error } = await db
      .from("policies")
      .select("policy_key, scope, condition_type, condition, action, reason, active")
      .eq("scope", "tool_call")
      .eq("active", true);

    if (error?.code === "PGRST205") {
      // EXPECTED, not a failure: this lane writes the migration file only —
      // "I will apply all of wave 10's migrations together once every lane is
      // done" (this item's own instructions) — so at the point this suite is
      // run for verification, 0133 genuinely has not been applied yet. This is
      // the exact state checkToolCallPolicies's isMissingRelation branch
      // exists to handle gracefully in production; section 2 above already
      // proves that branch works. Re-run this suite after `supabase db push`
      // to exercise sections 5 for real.
      console.log("  NOT YET APPLIED — supabase/migrations/0133_policies.sql has not been pushed to this database yet.");
      console.log("  Expected at verification time (migrations are applied together at the end of the wave, per this");
      console.log("  item's own instructions) — not a defect. Sections 1-4 above already prove the code is correct;");
      console.log("  re-run `npm run eval:policy` after `supabase db push` to exercise this section for real.");
    } else if (error) {
      check("policies is readable live", false, error.message);
    } else {
      check("exactly one active tool_call policy exists live", (rows ?? []).length === 1, `${rows?.length ?? 0} found`);
      const seeded = rows?.[0];
      check(
        "it is the seeded unvetted_tool_requires_approval row, shaped as policy.ts expects",
        seeded?.policy_key === "unvetted_tool_requires_approval" && seeded?.action === "require_approval" && seeded?.condition_type === "tool_not_in_allowed_set",
        JSON.stringify(seeded)
      );

      const { data: liveTools, error: atErr } = await db.from("assistant_tools").select("tool_name").eq("enabled", true);
      if (atErr) {
        check("assistant_tools is readable live", false, atErr.message);
      } else {
        const names = [...new Set((liveTools ?? []).map((r) => r.tool_name))];
        const clean = evaluateToolCallPolicies(rows, names);
        check(
          `BEHAVIOUR-PRESERVING, measured live: all ${names.length} really-enabled tool(s) evaluate to allow`,
          clean.verdict === "allow",
          JSON.stringify(clean)
        );

        const withIntruder = evaluateToolCallPolicies(rows, [...names, "probe_unvetted_tool_16_b_8"]);
        check(
          "THE LIVE PROOF — the real seeded row, via the real reader, refuses a tool absent from the allowlist",
          withIntruder.verdict === "require_approval" && Boolean(withIntruder.detail?.includes("probe_unvetted_tool_16_b_8")),
          JSON.stringify(withIntruder)
        );
      }
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
console.log(`\n${"=".repeat(78)}`);
console.log(`${passed} passed, ${failed} failed`);
console.log(
  "\nA floor, not a proof: this suite catches a missing wire-up, a wrong order, a drifted allowlist and a\n" +
    "broken fail-closed default. It cannot see a rewrite that keeps evaluateToolCallPolicies's name and shape\n" +
    "while gutting what it does with its inputs — the same limit evals/permission-order.mjs states about itself."
);
console.log("=".repeat(78));

// `process.exitCode`, never `process.exit()` — this file may hold a supabase-js
// client whose underlying fetch/undici keep-alive has not settled; CLAUDE.md
// already has a Windows/libuv crash-on-clean-exit incident on record for this.
process.exitCode = failed === 0 ? 0 : 1;
