#!/usr/bin/env node
/**
 * 16.B.18 — "THE ORDER IS THE GUARANTEE": permission is resolved before any
 * data reaches an agent, and until this file existed nothing asserted that as
 * an invariant — it held because the code happened to read top to bottom in
 * the right sequence, which is exactly the shape the item warns about: "a
 * reordering during a refactor would break it silently, because the answers
 * would still look correct."
 *
 *   node evals/permission-order.mjs
 *   node evals/permission-order.mjs --prove-failure   # seeds a WRONG declared
 *                                                       # order against the
 *                                                       # real sequence; must
 *                                                       # detect it or exit 1
 *
 * ── WHY SOURCE TEXT, NOT AN IMPORT ──────────────────────────────────────────
 *
 * `route.ts` imports `next/server` and a dozen `@/lib` aliases; `reasoner.ts`
 * imports `@/lib/brain/llm`, `@/lib/settings`, `@/lib/brain/guard-injection`.
 * Neither survives raw Node (`check-eval-imports.mjs`'s whole reason for
 * being), and even if they did, importing a Next.js route handler does not
 * let you call it — there is no request to hand it. So this reads both files
 * as TEXT, the same choice `check-reasoners.mjs` and `check-sources-drift.mjs`
 * already made for the same reason, and extracts the real call sites with a
 * comment-stripped regex scan rather than a hand-typed line-number table —
 * a hardcoded number is exactly the kind of claim this file exists to stop
 * going stale, which is what happened to 16.B.18.1's own "route:133" table
 * (see the corrected numbers this script prints on every run).
 *
 * ── WHAT "ORDER" MEANS HERE, AND THE ONE LINK THAT ISN'T ENFORCED ───────────
 *
 * Three of the four links in the route's gate sequence are not merely
 * "written in this order" — they are DATA DEPENDENCIES a compiler enforces:
 * `resolveIdentity(...)`'s argument object references `channelKey`, which does
 * not exist until `resolveChannel` has returned; `checkLimits(...)`'s
 * arguments reference `identity`/`employee`, which do not exist until
 * `resolveIdentity` has returned; `direct.run(...)`'s arguments reference
 * `tools`, which does not exist until `allowedToolNames` has returned. Move
 * any of those three calls above its predecessor and `tsc` refuses to build —
 * checked below, this is CONSTRUCTION, not convention, and 16.B.18's own
 * prose undersells it.
 *
 * The fourth link — `checkLimits` before the tool/model branch — has NO such
 * dependency. Nothing downstream of `allowedToolNames` or `direct.run` reads
 * anything `checkLimits` produced; the only thing enforcing "check the spend
 * cap before spending" is that the code is written in that order. THIS is the
 * link 16.B.18 is actually warning about, and it is the one a well-intentioned
 * refactor (e.g. "let's compute the tool list earlier so we can log it") could
 * invert without a single compile error, and every existing answer would still
 * look right until the first caller who should have been capped wasn't.
 *
 * ── WHAT THIS SUITE DOES NOT COVER, ON PURPOSE ──────────────────────────────
 *
 * `guardQuestion`/`guardAnswer` (16.B.1) are a different gate on a different
 * surface (structural-injection text, not permission) and already have
 * `eval:guard`; folding them in here would make this suite about two things.
 * 16.F.10's security-context object — the STRUCTURAL fix 16.B.18.4 names, so
 * an unpermitted call cannot be written rather than being written and refused
 * — does not exist yet and is explicitly not this item's job. What follows is
 * the conformance half: proving the order that exists today, loudly, the day
 * it stops existing.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvLocal, v2Client } from "../scripts/corpus-measure.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROUTE_PATH = path.resolve(here, "../app/api/brain/ask/route.ts");
const REASONER_PATH = path.resolve(here, "../lib/brain/reasoner.ts");
const TOOLS_PATH = path.resolve(here, "../lib/brain/tools.ts");

const PROVE_FAILURE = process.argv.includes("--prove-failure");

let passed = 0;
let failed = 0;
const notExercised = [];

function check(name, ok, detail = "") {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passed++;
  else failed++;
  return ok;
}
function unexercised(name, why) {
  notExercised.push(`${name} — ${why}`);
  console.log(`  ----  ${name} — NOT EXERCISED: ${why}`);
}
function section(title) {
  console.log(`\n${title}`);
  console.log("-".repeat(78));
}

// ---------------------------------------------------------------------------
// Comment/string stripping so a call name mentioned in PROSE ("checked AFTER
// identity...") can never be mistaken for the call itself. Character-by-
// character, preserving line count, the same shape check-eval-imports.mjs
// uses for the same reason — a regex for "not inside a comment" is the
// problem it is trying to solve.
// ---------------------------------------------------------------------------
function stripComments(src) {
  let out = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === "/" && d === "/") {
      while (i < n && src[i] !== "\n") { out += " "; i++; }
    } else if (c === "/" && d === "*") {
      out += "  "; i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) { out += src[i] === "\n" ? "\n" : " "; i++; }
      out += "  "; i += 2;
    } else if (c === '"' || c === "'" || c === "`") {
      const quote = c; out += " "; i++;
      while (i < n && src[i] !== quote) {
        if (src[i] === "\\") { out += "  "; i += 2; continue; }
        out += src[i] === "\n" ? "\n" : " "; i++;
      }
      out += " "; i++;
    } else {
      out += c; i++;
    }
  }
  return out;
}

function lineOf(text, index) {
  return text.slice(0, index).split("\n").length;
}

/** Balanced-paren slice of a call's full argument list, from its opening `(`. */
function argsOf(raw, matchIndex) {
  const open = raw.indexOf("(", matchIndex);
  let depth = 0;
  for (let i = open; i < raw.length; i++) {
    if (raw[i] === "(") depth++;
    else if (raw[i] === ")") {
      depth--;
      if (depth === 0) return raw.slice(open, i + 1);
    }
  }
  throw new Error(`unbalanced parens scanning from index ${matchIndex}`);
}

/** Find one call site by regex over the CLEANED text, report its line in the RAW text. */
function findCall(raw, clean, pattern, label) {
  const m = clean.match(pattern);
  if (!m) return null;
  return { key: label, line: lineOf(raw, m.index), index: m.index, args: argsOf(raw, m.index) };
}

/**
 * THE REUSABLE CHECK — written once, exercised against real and deliberately
 * broken input below, rather than inlined per call site. `declared` is the
 * required relative order; `sequence` is what was actually found, each with a
 * `.line`. Detects ANY inversion, not just an adjacent swap: the observed
 * order (filtered to keys the declaration cares about) must already be sorted
 * by declared index.
 */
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

console.log("=".repeat(78));
console.log("16.B.18 — PERMISSION-BEFORE-DATA, ORDER ASSERTED AGAINST REAL SOURCE");
console.log("=".repeat(78));

const routeRaw = fs.readFileSync(ROUTE_PATH, "utf8");
const routeClean = stripComments(routeRaw);
const reasonerRaw = fs.readFileSync(REASONER_PATH, "utf8");
const reasonerClean = stripComments(reasonerRaw);

// ═══════════════════════════════════════════════════════════════════════════
section("1. THE ROUTE'S FIVE GATES, EXTRACTED FROM CURRENT SOURCE — not a table someone wrote down in 2026-08-23");

// 16.B.8 (wave 10) inserted checkToolCallPolicies between allowedToolNames and
// directRun — found and added here during integration, not by the lane that
// built it (out of its own file ownership), the same "extend rather than
// leave to go stale immediately" discipline this file exists to enforce on
// everyone else.
//
// 16.F.10 (wave 19) inserted buildSecurityContext between allowedToolNames and
// checkToolCallPolicies. Same discipline as 16.B.8's insertion above: the item
// that added the node extends this declaration in the same change, rather than
// leaving the suite green about a sequence that has grown a step.
//
// 16.F.15.2 (wave 25) did TWO things to this declaration, and both are the
// same discipline as 16.B.8's and 16.F.10's insertions above.
//
//   * `resolveChannel` BECAME `resolveDoor`. Not a rename for taste: the old
//     call took the AGENT as a filter and found the door by it, so the lookup
//     travelled agent -> door and every caller had to know the agent first
//     (both live call sites hardcoded the string "mira", which channels.ts's
//     own header has said since 16.0.5.4). `resolveDoor` filters on the KIND
//     alone, so a routing door — `channels.assistant_key IS NULL` — is
//     reachable, which the old filter structurally could not load.
//   * `resolveAgentForDoor` was INSERTED between buildSecurityContext and
//     checkToolCallPolicies. That position is forced, not chosen:
//     `decideAgent()` takes a SecurityContext, and there is exactly one in this
//     request path, so the agent is decided the moment after it exists. For a
//     BOUND door it resolves at the router's own step 1 with no query, no RPC
//     and no model call — which is every real door today.
const DECLARED_ROUTE_ORDER = ["resolveDoor", "resolveIdentity", "checkLimits", "allowedToolNames", "buildSecurityContext", "resolveAgentForDoor", "checkToolCallPolicies", "directRun"];

const routeCalls = {
  resolveDoor: findCall(routeRaw, routeClean, /await\s+resolveDoor\(\s*supabase/, "resolveDoor"),
  resolveIdentity: findCall(routeRaw, routeClean, /await\s+resolveIdentity\(\s*supabase/, "resolveIdentity"),
  checkLimits: findCall(routeRaw, routeClean, /await\s+checkLimits\(\s*supabase/, "checkLimits"),
  allowedToolNames: findCall(routeRaw, routeClean, /await\s+allowedToolNames\(\s*supabase/, "allowedToolNames"),
  buildSecurityContext: findCall(routeRaw, routeClean, /buildSecurityContext\(\{/, "buildSecurityContext"),
  resolveAgentForDoor: findCall(routeRaw, routeClean, /await\s+resolveAgentForDoor\(\s*gatewaySecurity/, "resolveAgentForDoor"),
  checkToolCallPolicies: findCall(routeRaw, routeClean, /await\s+checkToolCallPolicies\(\s*supabase/, "checkToolCallPolicies"),
  directRun: findCall(routeRaw, routeClean, /direct\.run\(\{/, "directRun"),
};

for (const key of DECLARED_ROUTE_ORDER) {
  const c = routeCalls[key];
  check(`${key} found in route.ts`, Boolean(c), c ? `line ${c.line}` : "NOT FOUND — 16.B.18.1's table cannot be verified");
}
if (Object.values(routeCalls).every(Boolean)) {
  console.log(
    `  CURRENT LINE NUMBERS (16.B.18.1's table is stale — it says 133/165/219/417/482):\n` +
      Object.values(routeCalls).map((c) => `          ${c.key.padEnd(17)} route.ts:${c.line}`).join("\n")
  );
}

// ═══════════════════════════════════════════════════════════════════════════
section("2. DECLARED ORDER HOLDS, TODAY, ON THE REAL SEQUENCE");
{
  const seq = Object.values(routeCalls).filter(Boolean);
  const result = assertOrder(seq, DECLARED_ROUTE_ORDER);
  check(
    "resolveDoor < resolveIdentity < checkLimits < allowedToolNames < buildSecurityContext < resolveAgentForDoor < checkToolCallPolicies < directRun",
    result.ok,
    result.ok ? result.observed.join(" < ") : result.violations.join("; ")
  );
}

// ═══════════════════════════════════════════════════════════════════════════
section("3. THE FIRST THREE ARE EARLY-RETURN GATES, NOT MERELY EARLIER CODE");
{
  // ── 16.A.4 — THE RETURN SHAPE IS NOW PER-GATE, AND THAT IS STRONGER ───────
  //
  // Every entry used to share one `return NextResponse.json` check. Streaming
  // split this route into a PRE-FLIGHT phase, whose refusals are HTTP statuses
  // decided before any response has been committed, and an ANSWERING phase,
  // which by then may already have sent `200 text/event-stream` and can only
  // return a decided outcome for the delivery layer to render.
  //
  // The first three gates are pre-flight and MUST still be literal
  // `NextResponse.json` returns — that is the whole reason they run before the
  // stream opens, and loosening their pattern to match the fourth would erase
  // the distinction this item had to create. The policy gate is inside the
  // answering phase, so its refusal is asserted on the STATUS IT CARRIES (403)
  // rather than on which function renders it, which pins more than the old
  // check did: "some return exists" would have passed on a `return null`.
  const GUARDS = [
    ["resolveDoor", "checkLimits", /if\s*\(\s*!channelResolution\.ok\s*\)/, /return\s+NextResponse\.json/],
    // 16.F.15.2. A routing door that could name NO agent refuses with a 403
    // before the answering phase, exactly like the three gates above it — it
    // must not fall through to "answer with something". Pre-flight, so a
    // literal NextResponse.json like its neighbours rather than the
    // answering-phase status shape the policy gate uses.
    ["resolveAgentForDoor", "checkToolCallPolicies", /if\s*\(\s*!routed\.ok\s*\)/, /return\s+NextResponse\.json/],
    ["resolveIdentity", "checkLimits", /if\s*\(\s*!identity\.allowed\s*\)/, /return\s+NextResponse\.json/],
    ["checkLimits", "allowedToolNames", /if\s*\(\s*!limits\.allowed\s*\)/, /return\s+NextResponse\.json/],
    // 16.B.8 (wave 10). `flag` warns and falls through; only `!== "allow"`
    // (refuse or require_approval, today only refuse is seeded) is a real
    // gate — the else-if is the guard, not the flag branch above it. No
    // trailing string literal in this pattern: routeClean blanks out quoted
    // content char-for-char (including the quote marks themselves), so
    // matching `"allow"` literally against the CLEANED text never succeeds —
    // \s* alone covers whatever a blanked string leaves behind. The same
    // blanking is why the return pattern below cannot name `kind: "http"`
    // either, and matches the 403 instead.
    [
      "checkToolCallPolicies",
      "directRun",
      /else\s+if\s*\(\s*policyVerdict\.verdict\s*!==/,
      /return\s*\{[\s\S]{0,200}?status:\s*403\s*,/,
    ],
  ];
  for (const [gateKey, boundKey, guardPattern, returnPattern] of GUARDS) {
    const gate = routeCalls[gateKey];
    const bound = routeCalls[boundKey];
    if (!gate || !bound) { unexercised(`${gateKey} early-return`, "call site not found above"); continue; }
    const window = routeClean.slice(gate.index, bound.index);
    const hasGuard = guardPattern.test(window);
    const hasReturn = returnPattern.test(window);
    check(
      `${gateKey}'s refusal RETURNS before ${boundKey} can run (a refused request cannot fall through)`,
      hasGuard && hasReturn,
      hasGuard && hasReturn ? "guard + return found between the two calls" : `guard=${hasGuard} return=${hasReturn}`
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════
section("4. STRUCTURAL (compiler-enforced) vs CONVENTION-ONLY (position alone) — 16.B.18's own claim, operationalised");
{
  const LINKS = [
    ["resolveDoor", "resolveIdentity", /\bchannelKey\b/, "structural"],
    ["resolveIdentity", "checkLimits", /\bidentity\.|(?:^|\W)employee\b/, "structural"],
    ["checkLimits", "allowedToolNames", /\blimits\b/, "convention-only"],
    // 16.F.10 (wave 19). The old `allowedToolNames -> checkToolCallPolicies`
    // link ran through a local `tools`; the gateway's security context now
    // sits between them, so the single link became two — and BOTH are
    // structural, which is a strict improvement rather than a renaming.
    // `buildSecurityContext({...})`'s own argument object names
    // `resolvedTools`, which does not exist until `allowedToolNames` has
    // returned; `checkToolCallPolicies(...)`'s argument names `security`,
    // which does not exist until `buildSecurityContext` has run. Move either
    // above its predecessor and `tsc` refuses to build.
    ["allowedToolNames", "buildSecurityContext", /\bresolvedTools\b/, "structural"],
    // 16.F.15.2 (wave 25). The old single `buildSecurityContext ->
    // checkToolCallPolicies` link became two, and BOTH are structural — the
    // same strict improvement 16.F.10's own insertion made.
    // `resolveAgentForDoor(...)`'s first argument IS `gatewaySecurity`, which
    // does not exist until `buildSecurityContext` has run; and
    // `checkToolCallPolicies(...)` names `security`, a binding declared after
    // `routed` and initialised from the routing outcome. Move either above its
    // predecessor and `tsc` refuses to build.
    ["buildSecurityContext", "resolveAgentForDoor", /\bgatewaySecurity\b/, "structural"],
    ["resolveAgentForDoor", "checkToolCallPolicies", /\bsecurity\b/, "structural"],
    // 16.B.8 (wave 10) inserted a new node before directRun: directRun's own
    // arguments reference nothing checkToolCallPolicies produced —
    // `policyVerdict` is read only by the early-return guard above, never
    // passed on — so this is a SECOND convention-only link, not a third
    // structural one.
    ["checkToolCallPolicies", "directRun", /\bpolicyVerdict\b/, "convention-only"],
  ];
  for (const [fromKey, toKey, depPattern, expected] of LINKS) {
    const to = routeCalls[toKey];
    if (!to) { unexercised(`${fromKey} -> ${toKey} dependency`, "call site not found"); continue; }
    const hasDependency = depPattern.test(to.args);
    const actual = hasDependency ? "structural" : "convention-only";
    check(
      `${fromKey} -> ${toKey} is ${expected.toUpperCase()}`,
      actual === expected,
      actual === "structural"
        ? `${toKey}'s arguments reference the prior step's output — a reorder fails to compile`
        : `${toKey}'s arguments reference nothing ${fromKey} produced — a reorder would still build, and still LOOK correct on any answer that was never going to be capped anyway`
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════
section("5. THE REASONER'S TOOL LOOP — where 16.B.19's guard actually sits (new since 16.B.18 was written)");
{
  // ── UPDATED 2026-08-29: THE TOOLS NOW START BEFORE THE LOOP ──────────────
  //
  // A round's tool calls are dispatched together in a pre-pass, so several
  // specialised tools cost one round of latency rather than one each.
  // `executeBrainTool` therefore no longer sits inside the loop, and the old
  // chain `scopeRecheck < executeBrainTool < …` cannot describe the code.
  //
  // **THE INVARIANT IS UNCHANGED AND IS NOW ENFORCED TWICE**, which is the
  // point: a tool this asker may not use must never be STARTED. The pre-pass
  // carries its own `allowedTools` gate before dispatching — asserted
  // separately below, because that gate is now the one that actually decides
  // whether a query runs — and the loop keeps its own before using a result.
  //
  // The eval follows the code; the code is not bent back to the eval.
  const DECLARED_LOOP_ORDER = ["scopeRecheck", "resultAwaited", "guardToolResult", "tracePush", "guardedContentEntersContext"];
  const loopCalls = {
    scopeRecheck: findCall(reasonerRaw, reasonerClean, /allowedTools\s*&&\s*!allowedTools\.has\(call\.name\)/, "scopeRecheck"),
    resultAwaited: findCall(reasonerRaw, reasonerClean, /const result = await inFlight\.get\(/, "resultAwaited"),
    guardToolResult: findCall(reasonerRaw, reasonerClean, /guardToolResult\(\s*call\.name/, "guardToolResult"),
    tracePush: findCall(reasonerRaw, reasonerClean, /trace\.push\(\{/, "tracePush"),
    // 16.E.18: the ternary now sits inside a wrapping `(...)` so a
    // persistent-memory block (found separately, scanned and fenced on its
    // own) can be appended after it — content is still assigned directly
    // from toolResultGuardMode's branch, just no longer the FIRST character
    // after the colon. \(? tolerates that without weakening what this
    // checks: the guarded branch, not the wrapper, is still what the regex
    // anchors on.
    guardedContentEntersContext: findCall(reasonerRaw, reasonerClean, /content:\s*\(?\s*toolResultGuardMode/, "guardedContentEntersContext"),
  };
  for (const key of DECLARED_LOOP_ORDER) {
    const c = loopCalls[key];
    check(`${key} found in reasoner.ts's tool loop`, Boolean(c), c ? `line ${c.line}` : "NOT FOUND");
  }

  // ── THE PRE-PASS MUST NEVER START AN OUT-OF-SCOPE TOOL ────────────────────
  //
  // The chain above proves the LOOP checks scope before USING a result. Since
  // the pre-pass exists, the loop's check is no longer the first thing that
  // decides whether a query RUNS.
  //
  // Pre-firing a tool and discarding its result would execute a query on the
  // asker's behalf that their own refusal was supposed to prevent. That is not
  // a latency detail, it is the boundary — so it is asserted where it now
  // actually bites, rather than being assumed to have moved with the code.
  {
    const dispatch = reasonerClean.indexOf("inFlight.set(");
    const gate = reasonerClean.lastIndexOf("!allowedTools.has(call.name)) continue;", dispatch);
    check(
      "the parallel pre-pass is scope-gated BEFORE it dispatches",
      dispatch !== -1 && gate !== -1 && gate < dispatch,
      dispatch === -1
        ? "no pre-pass dispatch found"
        : gate === -1
          ? "NO allowedTools gate before inFlight.set( — a refused tool would still run"
          : `gate@${gate} < dispatch@${dispatch}`
    );
    // One call site, so there is no second unguarded path into the tools.
    const sites = (reasonerClean.match(/executeBrainTool\(/g) ?? []).length;
    check("executeBrainTool has exactly ONE call site in the reasoner", sites === 1, `${sites} site(s)`);
  }

  if (Object.values(loopCalls).every(Boolean)) {
    console.log(
      `  CURRENT LINE NUMBERS (16.B.18.1's table has no row for this at all — it predates 16.B.19):\n` +
        Object.values(loopCalls).map((c) => `          ${c.key.padEnd(28)} reasoner.ts:${c.line}`).join("\n")
    );
    const seq = Object.values(loopCalls);
    const result = assertOrder(seq, DECLARED_LOOP_ORDER);
    check(
      "scope re-check < the result is awaited < guardToolResult < trace records the GUARDED payload < the guarded payload is what re-enters context",
      result.ok,
      result.ok
        ? "16.B.19's guard sits exactly between retrieval and re-entry, as its own header claims"
        : result.violations.join("; ")
    );
    // 16.B.19.5's own invariant: the trace records toolGuard.payload, not the
    // raw tool result. Extracted with the same balanced-paren slicer as every
    // other call site here, not a guessed character window — trace.push()'s
    // object literal runs ~750 characters (it carries a five-line comment),
    // and a fixed-offset window that stopped short of `resultPayload:` would
    // report this as broken when it is the source that changed, not the fact.
    const tracePushCall = argsOf(reasonerClean, loopCalls.tracePush.index);
    check(
      "the trace's resultPayload is the GUARD's output (toolGuard.payload), not the tool's raw result",
      /resultPayload:\s*keepPayloads\s*\?\s*toolGuard\.payload/.test(tracePushCall),
      "16.B.19.5: 'what is kept is exactly what the model was given' — false if this reads `result` instead"
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════
section("6. 16.B.18.3's NAMED HOLE — frozen as documented, intentional, CURRENT behaviour, not fixed");
{
  // Not a fix. The item is explicit that this is correct today and only
  // becomes wrong "the moment a second machine consumer exists" (16.D.2's MCP
  // surface). The job here is making its exact shape impossible to change by
  // accident — a rewrite that silently starts filtering, or silently stops,
  // both fail this loudly instead of shipping unnoticed.
  const toolsHole = [...routeClean.matchAll(/identity\.isServiceCaller\s*\?\s*undefined\s*:\s*await\s+allowedToolNames/g)];
  check(
    "the tool-offering skip for service callers is EXACTLY `identity.isServiceCaller ? undefined : await allowedToolNames(...)`",
    toolsHole.length === 1,
    toolsHole.length === 1
      ? `route.ts:${lineOf(routeRaw, toolsHole[0].index)} — a service caller is offered every tool, unfiltered`
      : `found ${toolsHole.length} occurrences, expected exactly 1 — the shape changed`
  );

  // ── 16.F.10 (wave 19) RETIRED THE OCCURRENCE COUNT THAT USED TO BE HERE ───
  //
  // This check read `capsHole.length === 4` and its failure message asked the
  // next person to "count this if a fifth call site is added". Four
  // hand-written copies of `identity.isServiceCaller ? undefined :
  // identity.capabilities` really did sit in route.ts — at direct.run(), the
  // cache-eligibility check, 16.A.7's prefetch and 16.A.6's fast path — and a
  // COUNT was the only thing holding them in step. A count fires when the
  // NUMBER changes and is silent when the fifth copy is written differently,
  // which is the failure it was guarding against.
  //
  // The rule now lives once, in `buildSecurityContext` (lib/brain/security-
  // context.ts), and route.ts states it ZERO times in executable code. So the
  // assertion inverts: the expression must be ABSENT here and PRESENT exactly
  // once there. Both halves matter — asserting only the absence would pass on
  // a route that had stopped applying the exemption altogether.
  //
  // Read against comment-stripped source on BOTH sides, deliberately: route.ts
  // carries a comment quoting the retired expression while explaining why it is
  // gone, and security-context.ts's header quotes it too. CLAUDE.md has two
  // incidents on record of a checker matching its own documentation (the
  // struck-id regex reading `~~16.A.3~~` out of the roadmap entry describing
  // the check; check-eval-imports firing on the comment in `types.ts` that
  // quoted the syntax it forbids). This is the third, avoided by construction.
  const SEC_CTX_PATH = path.resolve(here, "../lib/brain/security-context.ts");
  const ctxRaw = fs.readFileSync(SEC_CTX_PATH, "utf8");
  const ctxClean = stripComments(ctxRaw);

  const capsHole = [...routeClean.matchAll(/identity\.isServiceCaller\s*\?\s*undefined\s*:\s*identity\.capabilities/g)];
  check(
    "16.F.10: route.ts no longer hand-writes the service-caller capability exemption AT ALL — it was four copies, held in step by a count",
    capsHole.length === 0,
    capsHole.length === 0
      ? "0 occurrences in executable source; the rule moved into buildSecurityContext()"
      : `found ${capsHole.length} at route.ts:${capsHole.map((m) => lineOf(routeRaw, m.index)).join(", ")} — a call site is re-deriving what the gateway already built`
  );

  // The other half. `serviceCaller ? undefined : copySet(...)`, twice — once
  // for capabilities, once for the tool set — inside the one builder.
  const builderExemptions = [...ctxClean.matchAll(/serviceCaller\s*\?\s*undefined\s*:\s*copySet\(/g)];
  check(
    "…and the exemption is applied exactly twice in security-context.ts — once for capabilities, once for allowedTools, in ONE function",
    builderExemptions.length === 2,
    `${builderExemptions.length} occurrence(s) of \`serviceCaller ? undefined : copySet(...)\` — expected 2 (capabilities + allowedTools)`
  );

  // THE CONSTRUCTION-SITE CENSUS — 16.F.10.1's "built by the gateway and never
  // by the model", asserted as a count over real source rather than described.
  // One live construction in the request path (route.ts) and one named,
  // deliberate unrestricted context (the admin prompt tester). A third would
  // mean somebody started building rights somewhere new.
  // ── 16.F.15.2 (wave 25) SPLIT THIS COUNT IN TWO, WHICH IS STRICTLY MORE ───
  //
  // The census used to be one number per file and expected `route.ts×1`. That
  // number now has to be 2, because the route DERIVES a narrower context when a
  // routing door lands on a specialist — the specialist's own
  // `assistant_permitted_tools()` set, not the generalist's wider one it was
  // gated with.
  //
  // A LOOSENED COUNT WOULD BE A REAL LOSS, so the count is not loosened: it is
  // replaced by two exact counts. **CONSTRUCTION and DERIVATION are different
  // acts and only one of them is a gateway.** `buildSecurityContext` mints
  // rights from an identity and must happen once; `deriveForAgent` copies the
  // subject verbatim and can only ever INTERSECT `allowedTools` — widening is
  // not expressible in its parameter type, which `evals/security-context.mjs`
  // asserts against that file's own source. So `route.ts×2` under one regex
  // would have hidden a second gateway; `build===1 && derive===1` cannot.
  const censusRe = /\bbuildSecurityContext\(|\bunrestrictedSecurityContext\(|\bderiveForAgent\(/g;
  const CENSUS_FILES = [
    "app/api/brain/ask/route.ts",
    "app/api/admin/assistants/route.ts",
    "lib/brain/reasoner.ts",
    "lib/brain/tools.ts",
    "lib/brain/fast-path.ts",
    // 16.F.15.2's own composition module. Listed so that it is COUNTED rather
    // than merely absent from the list — a new file is exactly how a second
    // gateway grows invisibly, which is this census's whole reason for being.
    // It must build ZERO: it takes the context as an argument.
    "lib/brain/door-agent.ts",
  ];
  const buildSites = [];
  const routeCounts = { build: 0, derive: 0 };
  for (const rel of CENSUS_FILES) {
    const abs = path.resolve(here, "..", rel);
    if (!fs.existsSync(abs)) continue;
    const clean = stripComments(fs.readFileSync(abs, "utf8"));
    const n = (clean.match(censusRe) ?? []).length;
    if (rel === "app/api/brain/ask/route.ts") {
      routeCounts.build = (clean.match(/\bbuildSecurityContext\(/g) ?? []).length;
      routeCounts.derive = (clean.match(/\bderiveForAgent\(/g) ?? []).length;
    }
    if (n) buildSites.push(`${rel}×${n}`);
  }
  check(
    "16.F.10.1: a security context is CONSTRUCTED in the gateway and the named prompt-tester exemption, and nowhere the model can reach",
    buildSites.join(",") === "app/api/brain/ask/route.ts×3,app/api/admin/assistants/route.ts×1",
    buildSites.length ? buildSites.join(", ") : "no construction sites found at all — the gateway is not building one"
  );
  // 16.F.25 RAISED THE DERIVE COUNT FROM 1 TO 2, AND THE MINT COUNT IS WHAT
  // MATTERS. The second derive narrows each FAN-OUT LEG to its own agent's
  // tools; before it, a leg ran with the gateway generalist's ten-tool set and
  // the specialist boundary was held only by its system prompt. Measured at the
  // time: 68 real legs, 114 tool calls, zero outside their grant — never
  // exercised, and one unlucky question from mattering.
  //
  // Bumping a number to make a test pass is usually how an assertion dies, so
  // note what did NOT move: `build === 1`. A second MINT would be a second
  // gateway and is still refused. A derive cannot widen — `deriveForAgent`'s
  // parameter type has no way to express it, which evals/security-context.mjs
  // asserts against that file's own source — so counting derives bounds where
  // narrowing happens, not whether rights can grow.
  check(
    "16.F.15.2/16.F.25: the route MINTS rights exactly once and NARROWS them at exactly the two known sites (routed single-agent hop, and each fan-out leg)",
    routeCounts.build === 1 && routeCounts.derive === 2,
    `buildSecurityContext×${routeCounts.build}, deriveForAgent×${routeCounts.derive} — a second mint would be a second gateway; a derive can only intersect`
  );
  {
    // The composition module takes a context and never makes one. Asserted
    // rather than assumed, because "put it in another file" is the quietest
    // way a census like this gets bypassed.
    const doorAgent = path.resolve(here, "../lib/brain/door-agent.ts");
    const clean = fs.existsSync(doorAgent) ? stripComments(fs.readFileSync(doorAgent, "utf8")) : "";
    check(
      "16.F.15.2: lib/brain/door-agent.ts builds NO security context of its own — it receives one",
      Boolean(clean) && !censusRe.test(clean) && /security:\s*SecurityContext/.test(clean),
      clean ? "takes `security: SecurityContext` as a parameter, constructs nothing" : "file not found"
    );
    censusRe.lastIndex = 0;
  }
  check(
    "16.F.10.1: the reasoner's tool loop NEVER constructs, derives or reassigns one — it reads opts.security once, before the loop",
    !/\bbuildSecurityContext\(|\bderiveForAgent\(|\bunrestrictedSecurityContext\(|\bsecurity\s*=/.test(reasonerClean) &&
      /const\s+allowedTools\s*=\s*security\.allowedTools;/.test(reasonerClean) &&
      /const\s+capabilities\s*=\s*security\.capabilities;/.test(reasonerClean),
    "a context built or reassigned inside the loop could be influenced by a model turn, which is the one thing 16.F.10.1 forbids"
  );

  const toolsSrc = fs.readFileSync(TOOLS_PATH, "utf8");
  const undefinedMeansUnfiltered = (toolsSrc.match(/!capabilities\s*\|\|\s*capabilities\.has\(/g) ?? []).length;
  check(
    "tools.ts actually reads undefined capabilities as 'show everything' (not merely unreachable code)",
    undefinedMeansUnfiltered >= 1,
    `${undefinedMeansUnfiltered} money-style gate(s) of the shape '!capabilities || capabilities.has(...)'`
  );
}

// ═══════════════════════════════════════════════════════════════════════════
section("7. PROVE THE CHECKER HAS TEETH — a corrupted real sequence must be caught (always runs, not only under --prove-failure)");
{
  // department-gate.mjs's shape: construct the WRONG version and show the
  // real assertion mechanism would have caught it — without ever touching
  // route.ts. Swap checkLimits and allowedToolNames's recorded positions,
  // which is exactly the money-relevant reorder 16.B.18 warns about (see
  // section 4: this is the one link with no compiler backstop).
  const real = Object.values(routeCalls).filter(Boolean);
  const corrupted = real.map((c) => ({ ...c }));
  const li = corrupted.findIndex((c) => c.key === "checkLimits");
  const ti = corrupted.findIndex((c) => c.key === "allowedToolNames");
  if (li === -1 || ti === -1) {
    unexercised("the corruption proof", "checkLimits or allowedToolNames missing from the real sequence");
  } else {
    const tmp = corrupted[li].line;
    corrupted[li] = { ...corrupted[li], line: corrupted[ti].line };
    corrupted[ti] = { ...corrupted[ti], line: tmp };
    const brokenResult = assertOrder(corrupted, DECLARED_ROUTE_ORDER);
    check(
      "swapping checkLimits and allowedToolNames's positions IS detected as a violation",
      !brokenResult.ok,
      brokenResult.ok ? "NOT DETECTED — assertOrder() is vacuous, section 2's pass proves nothing" : brokenResult.violations.join("; ")
    );
    const realResult = assertOrder(real, DECLARED_ROUTE_ORDER);
    check(
      "...while the REAL, unmodified sequence still passes the identical check",
      realResult.ok,
      "confirms the corruption check isn't failing for an unrelated reason"
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════
if (PROVE_FAILURE) {
  section("8. --prove-failure — seed a WRONG declared order against the REAL sequence; this run must go red or the flag is a lie");
  const real = Object.values(routeCalls).filter(Boolean);
  // The declaration itself is wrong here, not the code: claims checkLimits
  // must come AFTER allowedToolNames, i.e. the exact inversion section 4
  // names as the one link nothing else stops. The real source (correctly)
  // still has checkLimits first, so checking it against this wrong
  // declaration MUST report a violation.
  const wrongDeclaration = ["resolveDoor", "resolveIdentity", "allowedToolNames", "checkLimits", "directRun"];
  const seeded = assertOrder(real, wrongDeclaration);
  const caught = check(
    "[SEEDED] a declaration requiring allowedToolNames before checkLimits is contradicted by the real source",
    !seeded.ok,
    seeded.ok ? "NOT CAUGHT" : seeded.violations.join("; ")
  );
  if (!caught) {
    // No separate exit-forcing here: `check()` above already counted this as
    // a failure, which is what drives the exit code at the bottom of the
    // file. This is guard-injection.mjs's "SEED did not break anything"
    // meta-error — louder framing on the SAME failure, not a second one.
    console.error(
      "\n--prove-failure DID NOT BREAK ANYTHING. assertOrder() failed to detect a real, " +
        "meaningful inversion — this suite is not actually testing order and every PASS above is decorative."
    );
  } else {
    console.log("\nSeed produced a detected violation, as it must.");
  }
}

// ═══════════════════════════════════════════════════════════════════════════
section("9. LIVE — a single, zero-cost proof that step 1 refuses before step 2 (or 3, or the model) can run");
{
  const env = loadEnvLocal();
  const baseUrl = env.BRAIN_URL || env.BRAIN_BASE_URL;
  const token = env.BRAIN_SERVICE_TOKEN;
  const hasCredentials = Boolean(env.NEXT_PUBLIC_SUPABASE_URL && baseUrl && token);
  if (!hasCredentials) {
    console.log("  SKIPPED — no BRAIN_URL/BRAIN_SERVICE_TOKEN in this environment (expected in CI).");
    console.log("  Nothing below was checked live. Sections 1-8 above are unaffected — they read source, not the network.");
  } else {
    const url = new URL(env.NEXT_PUBLIC_SUPABASE_URL);
    if (url.hostname.split(".")[0] !== "jevlmkmfchxuwpuehmgy") {
      console.error("REFUSING: NEXT_PUBLIC_SUPABASE_URL is not v2. Not sending a live request.");
      failed++;
    } else {
      // A nonsense assistantKey can only ever resolve to channel_unknown —
      // resolveDoor's own reason taxonomy (lib/brain/channels.ts) shares
      // NO reason string with identity's (unknown_person/suspended/
      // agent_not_permitted/department_not_permitted) or limits' (rate_limited
      // /spend cap). So the reason string alone proves WHICH gate fired,
      // with no database peeking needed, and this never reaches a model —
      // 16.B.19's tool loop and every dollar it could spend are unreached.
      const res = await fetch(`${baseUrl}/api/brain/ask`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-brain-service-token": token },
        body: JSON.stringify({
          question: "16.B.18 permission-order probe — this must never reach a model.",
          channel: "api",
          assistantKey: "permission-order-probe-nonexistent-assistant",
          source: "eval",
        }),
      });
      const json = await res.json().catch(() => ({}));
      const CHANNEL_REASONS = new Set(["channel_unknown", "channel_paused", "assistant_paused", "assistant_retired"]);
      check(
        "an unregistered assistantKey is refused with a CHANNEL reason, at 403, before any identity/limit/model step could run",
        res.status === 403 && CHANNEL_REASONS.has(json?.reason),
        `status=${res.status} reason=${json?.reason ?? "?"}`
      );
      check(
        "...and the response carries no conversationId — the reasoner branch was never entered",
        json?.conversationId === undefined,
        `conversationId=${JSON.stringify(json?.conversationId)}`
      );
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
section("10. ROW-LEVEL STATE — 16.B.18.2's own prose is stale; confirming what actually shipped since (16.B.10/11/12)");
{
  const env = loadEnvLocal();
  const hasCredentials = Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);
  if (!hasCredentials) {
    console.log("  SKIPPED — no Supabase credentials in this environment (expected in CI).");
    unexercised("row-level state confirmation", "no credentials; see docs/ROADMAP.md's own ~~16.B.10~~/~~16.B.11~~/~~16.B.12~~ strike-throughs for the written record");
  } else {
    const sb = v2Client(env);
    const { data: assistants, error: aErr } = await sb.from("assistants").select("key, department_key");
    if (aErr) { check("assistants readable", false, aErr.message); }
    else {
      check(
        "16.B.11 shipped: every assistant declares a department_key (row-level department gate has a schema to key on)",
        assistants.length > 0 && assistants.every((a) => a.department_key),
        assistants.map((a) => `${a.key}=${a.department_key ?? "NULL"}`).join(", ")
      );
    }
    const { data: caps, error: cErr } = await sb.from("capabilities").select("key").like("key", "department.%");
    if (cErr) { check("capabilities readable", false, cErr.message); }
    else check("16.B.11 shipped: at least one department.* capability exists", (caps?.length ?? 0) >= 1, `${caps?.length ?? 0} found`);

    const { error: rpcErr } = await sb.rpc("search_knowledge", { search_query: "permission-order-probe-does-not-match-anything", match_count: 1, p_employee_id: null });
    check(
      "16.B.10 shipped: search_knowledge() accepts p_employee_id (scoped retrieval, not the old 2-arg unscoped overload)",
      !rpcErr,
      rpcErr ? rpcErr.message : "call succeeded with the scoped signature"
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════
console.log(`\n${"=".repeat(78)}`);
console.log(`${passed} passed, ${failed} failed, ${notExercised.length} not exercised`);
if (notExercised.length) {
  console.log("\nNOT EXERCISED:");
  for (const n of notExercised) console.log(`  - ${n}`);
}
console.log(
  "\nA floor, not a proof: this suite catches a swapped or hoisted call site. It cannot see a\n" +
  "rewrite that keeps the same names in the same relative positions while gutting what runs\n" +
  "between them.\n" +
  "\n16.F.10's security-context object SHIPPED 2026-08-25, so the half of that gap this file used\n" +
  "to name as 'not built' is now closed at the CALL SITES: rights are derived once, by the\n" +
  "gateway, and carried as one object, so there is no longer a pair of same-typed sibling\n" +
  "arguments anywhere on the request path to swap or forget. See evals/security-context.mjs for\n" +
  "the behavioural half (the model cannot widen it; a hop can only narrow it).\n" +
  "\n16.F.14 (2026-08-25): the one remaining gap named above is closed too. `capabilities` and\n" +
  "`allowedTools` are now BRANDED distinct types (CapabilitySet, ToolNameSet — lib/brain/access.ts),\n" +
  "not two same-typed siblings, so the two lines inside buildSecurityContext() being written crossed\n" +
  "is a COMPILE ERROR rather than a coincidence a behavioural fixture happens to catch. Proven by\n" +
  "writing exactly that swap once and reading tsc's refusal (full trace in the struck 16.F.14 entry)."
);
console.log("=".repeat(78));

// `process.exitCode`, never `process.exit()` — this file may hold a supabase-js
// client whose underlying fetch/undici keep-alive has not settled; CLAUDE.md
// already has one Windows/libuv crash-on-clean-exit incident on record.
process.exitCode = failed === 0 ? 0 : 1;
