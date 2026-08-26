#!/usr/bin/env node
/**
 * §16.F.8 — "Multi-department requests fan out; rights never merge."
 *
 *   node evals/fanout.mjs
 *
 * Proves the four properties `lib/brain/fanout.ts`'s own header names:
 *
 *   1. A key is checked against the ASKER's rights before it is dispatched
 *      to — never dispatched when unreachable, never skipped by trusting
 *      the sub-agent would refuse anyway.
 *   2. Reachable keys are dispatched CONCURRENTLY — the whole fan-out's
 *      wall-clock time tracks the slowest part, not the sum.
 *   3. A refused (or errored) key is a real, inspectable field on the
 *      result — never a dropped array entry, never merely a log line.
 *   4. Rights never merge and results never leak: a refused key's
 *      dispatcher is never invoked at all, the SAME identity object (never a
 *      clone, never a union) reaches every dispatcher, and two keys'
 *      results survive independently even when their internal shapes share
 *      a key name.
 *
 * ── WHY THIS IS TWO KINDS OF CHECK IN ONE FILE ──────────────────────────────
 *
 * `fanout.ts` imports nothing but `./access.ts`'s TYPES (`BrainIdentity`,
 * `Capability`) — no Supabase, no `reasoner.ts`, no `tools.ts` — so properties
 * 1, 2, 3 and 4 are proven by actually RUNNING the code in memory, against
 * constructed fixtures, with no database at all. Section 2 below is the one
 * genuinely live thing worth checking: that `isDepartmentReachable`'s
 * in-memory rule agrees with `employee_reaches_department()` (0129), the
 * real SQL gate, against a REAL employee's REAL resolved capabilities — so
 * the day the two diverge, this eval is what says so, the same discipline
 * `probe:channel-resolver` already applies to its own equivalence claim.
 *
 * ── GENERICIZED FOR 16.F.19 — `reachable`/`unreachableRefusal` ──────────────
 *
 * `planFanout`/`fanOut` took a hardcoded `isDepartmentReachable` call until
 * 2026-08-26; both now take an INJECTED `reachable` check and an injected
 * `unreachableRefusal` descriptor, so the SAME mechanism serves 16.F.19's
 * agent-level fan-out (`evals/agent-span-detect.mjs`) without a duplicate
 * implementation. Every case below passes
 * `isDepartmentReachable.bind(null, <the security context under test>)` as
 * `reachable` and the shared `DEPARTMENT_REFUSAL` descriptor as
 * `unreachableRefusal` — byte-identical wording to what this file asserted
 * before the generalization, proven by the same `.includes("web")`-shaped
 * checks that already existed. `FanoutRequest.departmentKey` and
 * `FanoutPart.departmentKey` are both `key` now — see `fanout.ts`'s own
 * header for the full reasoning.
 *
 * ── THE HONEST LIMIT, STATED FIRST ──────────────────────────────────────────
 *
 * **VERZ HAS ONE REAL DEPARTMENT AND ONE REAL AGENT.** There is no live
 * question that ever spans two departments, so every multi-department
 * scenario below is constructed — a fixture `BrainIdentity` carrying an
 * invented `department.web` capability that is never seeded to any real
 * role or person, matching the exact discipline
 * `cross-department-grant-probe.mjs` used for its own constructed
 * unpublished document. Calling the absence of a real second department a
 * pass would be the CP8 failure this repo has already been bitten by twice.
 */
import { loadEnvLocal, v2Client } from "../scripts/corpus-measure.mjs";

const { fanOut, planFanout, isDepartmentReachable } = await import("../lib/brain/fanout.ts");
// resolveIdentityFromContext, NOT resolveIdentity — deliberately, matching
// department-gate-probe.mjs's and agent-links-probe.mjs's own established
// avoidance. `resolveIdentity()` calls `refreshSettings()`
// (lib/settings.ts), which constructs its OWN internal client via
// `supabaseService()` reading `process.env` DIRECTLY — and `loadEnvLocal()`
// below returns a merged COPY, it never mutates `process.env` itself. Hit
// live while first writing this file: `resolveIdentity(sb, {email})`
// crashed uncaught with "Missing NEXT_PUBLIC_SUPABASE_URL" even though `sb`
// itself was correctly configured, because the crash came from a SECOND,
// internal client this function builds that never saw the parsed
// `.env.local` values at all. `resolveIdentityFromContext` is pure — no
// Supabase, no settings cache, no second client — so calling the real
// `resolve_access_context` RPC through the (correctly configured) `sb`
// client and feeding its result through this pure function gets the exact
// same `BrainIdentity` `resolveIdentity()` would have produced, with none of
// the crash risk.
const { resolveIdentityFromContext } = await import("../lib/brain/access.ts");
// 16.F.10 (wave 19). `fanOut`/`planFanout`/`isDepartmentReachable` now take the
// gateway's `SecurityContext` instead of a bare `BrainIdentity`.
//
// THE FIXTURES BELOW GO THROUGH THE REAL BUILDER, and that is not tidiness.
// This is JavaScript: the first run after the signature changed passed 38/38
// UNCHANGED, because the old hand-rolled identity literals happen to carry
// `allowed` and `capabilities`, which is all these functions read. A suite
// that passes because its fixture is duck-shaped proves the fixture is
// duck-shaped — the same vacuous-pass family as CP8's empty row and the
// blinded merge detector. Building through `buildSecurityContext` means these
// cases exercise the object production actually carries, including the
// service-caller exemption and the defensive Set copies.
const { buildSecurityContext, deriveForAgent } = await import("../lib/brain/security-context.ts");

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

console.log("\n16.F.8 — FAN-OUT, COMBINED, RIGHTS NEVER MERGE\n");

/** A minimal, valid BrainIdentity, overridden per case — same shape agent-links.mjs's own `identity()` helper uses. */
function identity(overrides) {
  return {
    employee: {
      id: "00000000-0000-0000-0000-0000000000e1",
      full_name: "Probe Person",
      email: "probe@example.com",
      role_key: "staff",
      is_super_admin: false,
    },
    capabilities: new Set(["client.records"]),
    isServiceCaller: false,
    allowed: true,
    ...overrides,
  };
}

/**
 * 16.F.10 — the same fixture, put through the REAL gateway builder, so every
 * case below exercises a genuine `SecurityContext` rather than an object that
 * merely happens to have the two fields these functions read.
 */
function context(overrides) {
  return buildSecurityContext({
    identity: identity(overrides),
    resolvedTools: new Set(["find_client", "client_360"]),
    channelKey: "mira-api",
    agentKey: "mira",
    departmentKey: "maintenance",
    origin: "evals/fanout",
  });
}

const MAINTENANCE_ONLY = context({ capabilities: new Set(["client.records", "department.maintenance"]) });
const WEB_ONLY = context({ capabilities: new Set(["client.records", "department.web"]) });
const BOTH = context({ capabilities: new Set(["client.records", "department.maintenance", "department.web"]) });
const NEITHER = context({ capabilities: new Set(["client.records"]) });
const NOT_ALLOWED = context({ capabilities: new Set(), allowed: false, reason: "suspended" });

const REQ_BOTH = [
  { key: "maintenance", question: "How many hours does Acme have left?" },
  { key: "web", question: "Is the Acme redesign on schedule?" },
];

// 16.F.19 — the department-level reachability descriptor every case below
// injects. Wording is byte-identical to what `planFanout` hardcoded before
// the generalization.
const DEPARTMENT_REFUSAL = {
  reason: "department_not_permitted",
  message: (key) =>
    `You are not set up to ask the ${key} department anything at all — your role ` +
    `does not have that standing, so this part was not answered.`,
};
/** `(key) => isDepartmentReachable(security, key)`, for a given security context. */
function departmentReachable(security) {
  return isDepartmentReachable.bind(null, security);
}

// ---------------------------------------------------------------------------
// Section 1 — planFanout / isDepartmentReachable, IN MEMORY, exhaustively
// ---------------------------------------------------------------------------
section("1. THE RULE, in memory — isDepartmentReachable / planFanout over every branch");

ok(
  "isDepartmentReachable: true when the capability is held",
  isDepartmentReachable(MAINTENANCE_ONLY, "maintenance") === true,
);
ok(
  "isDepartmentReachable: false when the capability is NOT held — even for a real department",
  isDepartmentReachable(MAINTENANCE_ONLY, "web") === false,
);
ok(
  "isDepartmentReachable: false for a department nobody has ever heard of (no capability named for it)",
  isDepartmentReachable(BOTH, "sales") === false,
);
ok(
  "isDepartmentReachable: false when identity.allowed is false, REGARDLESS of capabilities held",
  isDepartmentReachable(context({ capabilities: new Set(["client.records", "department.maintenance"]), allowed: false }), "maintenance") === false,
  "defensive guard — should be unreachable via the real request path, but must fail closed if it is",
);
ok(
  "isDepartmentReachable: false for a blank department key, never treated as a wildcard",
  isDepartmentReachable(BOTH, "") === false,
);

{
  const plan = await planFanout(MAINTENANCE_ONLY, REQ_BOTH, departmentReachable(MAINTENANCE_ONLY), DEPARTMENT_REFUSAL);
  ok("planFanout returns exactly one item per request, in order", plan.length === 2 && plan[0].request.key === "maintenance" && plan[1].request.key === "web");
  ok("planFanout: maintenance is reachable for MAINTENANCE_ONLY", plan[0].reachable === true && plan[0].refusalReason === undefined);
  ok(
    "planFanout: web is refused for MAINTENANCE_ONLY, reason='department_not_permitted', with a human message naming 'web'",
    plan[1].reachable === false && plan[1].refusalReason === "department_not_permitted" && plan[1].refusalMessage?.includes("web"),
    JSON.stringify(plan[1]),
  );
}
{
  // THE INVERSE — proves the check reads the actual capability set rather
  // than being hardcoded to favour either literal department name.
  const plan = await planFanout(WEB_ONLY, REQ_BOTH, departmentReachable(WEB_ONLY), DEPARTMENT_REFUSAL);
  ok("planFanout, INVERTED identity: maintenance is now refused, web is now reachable", plan[0].reachable === false && plan[1].reachable === true, JSON.stringify(plan));
}
{
  const plan = await planFanout(NEITHER, REQ_BOTH, departmentReachable(NEITHER), DEPARTMENT_REFUSAL);
  ok(
    "planFanout: an identity with NEITHER department capability refuses BOTH — not a vacuous pass, both branches actually fire",
    plan.every((p) => p.reachable === false && p.refusalReason === "department_not_permitted"),
    JSON.stringify(plan),
  );
}
{
  const plan = await planFanout(NOT_ALLOWED, REQ_BOTH, departmentReachable(NOT_ALLOWED), DEPARTMENT_REFUSAL);
  ok(
    "planFanout: identity.allowed=false refuses both with reason='identity_not_allowed', not the department reason — a different, broader fact",
    plan.every((p) => p.reachable === false && p.refusalReason === "identity_not_allowed"),
    JSON.stringify(plan),
  );
}
{
  const plan = await planFanout(
    BOTH,
    [{ key: "  ", question: "x" }, { key: "maintenance", question: "  " }],
    departmentReachable(BOTH),
    DEPARTMENT_REFUSAL,
  );
  ok(
    "planFanout: a blank key or blank question is refused as 'invalid_request', never silently dispatched",
    plan.every((p) => p.reachable === false && p.refusalReason === "invalid_request"),
    JSON.stringify(plan),
  );
}

console.log("");

// ---------------------------------------------------------------------------
// Section 2 — property 1: a refused department's dispatcher is NEVER called
// ---------------------------------------------------------------------------
section("2. PROPERTY 1 — never dispatch to an unreachable department, never skip the check");

{
  const calls = [];
  const dispatch = async (dept, q) => {
    calls.push(dept);
    return { answer: `${dept} says hi` };
  };
  const result = await fanOut(MAINTENANCE_ONLY, REQ_BOTH, dispatch, departmentReachable(MAINTENANCE_ONLY), DEPARTMENT_REFUSAL);
  ok(
    "web's dispatcher was NEVER invoked — the strongest form of 'never dispatch to an unreachable department'",
    !calls.includes("web"),
    `calls=${JSON.stringify(calls)}`,
  );
  ok("maintenance's dispatcher WAS invoked exactly once", calls.filter((c) => c === "maintenance").length === 1, `calls=${JSON.stringify(calls)}`);
  ok(
    "the combined result still carries a part for 'web' (refused), not merely the one dispatched part",
    result.parts.length === 2 && result.parts.some((p) => p.key === "web" && p.verdict === "refused"),
    JSON.stringify(result.parts.map((p) => ({ k: p.key, v: p.verdict }))),
  );
}
{
  // A control: zero reachable departments. Guards against a vacuous pass —
  // CP8's own caution, that an all-refused run must still exercise real
  // refusal logic on every item, not merely report success because nothing
  // was dispatched.
  const calls = [];
  const dispatch = async (dept) => {
    calls.push(dept);
    return { answer: "should never happen" };
  };
  const result = await fanOut(NEITHER, REQ_BOTH, dispatch, departmentReachable(NEITHER), DEPARTMENT_REFUSAL);
  ok("zero reachable departments: no dispatcher call at all", calls.length === 0, `calls=${JSON.stringify(calls)}`);
  ok(
    "…and the result says so explicitly: okCount=0, refusedCount=2, hasGaps=true — not an empty/absent result",
    result.okCount === 0 && result.refusedCount === 2 && result.hasGaps === true && result.parts.length === 2,
    JSON.stringify(result),
  );
}

console.log("");

// ---------------------------------------------------------------------------
// Section 3 — property 2: genuinely concurrent, timing-shaped proof
// ---------------------------------------------------------------------------
section("3. PROPERTY 2 — CONCURRENT dispatch, proven by elapsed wall-clock time");

const DELAY_MAINT_MS = 70;
const DELAY_WEB_MS = 110;

function delayedDispatch(dept, delayMs) {
  return () =>
    new Promise((resolve) => {
      setTimeout(() => resolve({ answer: `${dept} answered after ${delayMs}ms` }), delayMs);
    });
}

{
  const runners = { maintenance: delayedDispatch("maintenance", DELAY_MAINT_MS), web: delayedDispatch("web", DELAY_WEB_MS) };
  const dispatch = (dept) => runners[dept]();

  const t0 = Date.now();
  const result = await fanOut(BOTH, REQ_BOTH, dispatch, departmentReachable(BOTH), DEPARTMENT_REFUSAL);
  const elapsed = Date.now() - t0;

  const sum = DELAY_MAINT_MS + DELAY_WEB_MS;
  const slower = Math.max(DELAY_MAINT_MS, DELAY_WEB_MS);

  ok(
    "both departments actually dispatched and both came back ok",
    result.okCount === 2 && result.parts.every((p) => p.verdict === "ok"),
    JSON.stringify(result.parts.map((p) => p.verdict)),
  );
  ok(
    `elapsed (${elapsed}ms) is close to the SLOWER dispatch (${slower}ms), not the sum (${sum}ms)`,
    elapsed < sum - 15 && elapsed >= slower - 15,
    `elapsed=${elapsed}ms slower=${slower}ms sum=${sum}ms`,
  );
  ok(
    "FanoutResult.tookMs (measured INSIDE fanOut) roughly agrees with the eval's own external timer",
    Math.abs(result.tookMs - elapsed) < 25,
    `result.tookMs=${result.tookMs} externalElapsed=${elapsed}`,
  );
}

console.log("");
section("3b. PROVE THE TIMING CHECK HAS TEETH — a deliberately SEQUENTIAL fan-out must fail the same assertion");

{
  // Not exported from fanout.ts — a deliberately bad local implementation,
  // built only to show the assertion above actually discriminates concurrent
  // from sequential execution, the same discipline evals/prefetch.mjs's own
  // phaseProveTeeth section and evals/agent-links.mjs's regression section
  // apply to their checks.
  async function sequentialFanOut(reqs, dispatch) {
    const parts = [];
    for (const r of reqs) {
      parts.push(await dispatch(r.key));
    }
    return parts;
  }
  const runners = { maintenance: delayedDispatch("maintenance", DELAY_MAINT_MS), web: delayedDispatch("web", DELAY_WEB_MS) };
  const t0 = Date.now();
  await sequentialFanOut(REQ_BOTH, (dept) => runners[dept]());
  const sequentialElapsed = Date.now() - t0;
  const sum = DELAY_MAINT_MS + DELAY_WEB_MS;
  const slower = Math.max(DELAY_MAINT_MS, DELAY_WEB_MS);

  ok(
    `control: a genuinely SEQUENTIAL fan-out measures close to the SUM (${sum}ms), confirming the two shapes are actually distinguishable`,
    sequentialElapsed >= sum - 15,
    `sequentialElapsed=${sequentialElapsed}ms sum=${sum}ms`,
  );
  ok(
    "…and that sequential timing would have FAILED section 3's concurrency assertion — the check has teeth, it is not vacuously true for any timing",
    !(sequentialElapsed < sum - 15 && sequentialElapsed >= slower - 15),
    `sequentialElapsed=${sequentialElapsed}ms (the concurrency assertion's accepted range is roughly [${slower - 15}, ${sum - 15}))`,
  );
}

console.log("");

// ---------------------------------------------------------------------------
// Section 4 — property 3 + 4: refusal is a real field, no leak, no merge
// ---------------------------------------------------------------------------
section("4. PROPERTIES 3 & 4 — refusal is inspectable, no cross-department leak, no rights merge");

{
  const dispatch = async (dept) => ({ answer: `${dept} ok`, data: { secret: `${dept}-only-value` } });
  const result = await fanOut(MAINTENANCE_ONLY, REQ_BOTH, dispatch, departmentReachable(MAINTENANCE_ONLY), DEPARTMENT_REFUSAL);

  const maint = result.parts.find((p) => p.key === "maintenance");
  const web = result.parts.find((p) => p.key === "web");

  ok("maintenance part: verdict ok, carries its own result", maint?.verdict === "ok" && maint.result?.data?.secret === "maintenance-only-value", JSON.stringify(maint));
  ok(
    "web part: verdict refused, a real refusalMessage naming 'web' — not absent, not a bare boolean",
    web?.verdict === "refused" && typeof web.refusalMessage === "string" && web.refusalMessage.length > 0,
    JSON.stringify(web),
  );
  ok("hasGaps is true the moment ANY part is not ok — the cheap check a future caller must not skip", result.hasGaps === true);
  ok(
    "counts are internally consistent: okCount + refusedCount + erroredCount === parts.length",
    result.okCount + result.refusedCount + result.erroredCount === result.parts.length,
    JSON.stringify(result),
  );
}
{
  // NO LEAK: two departments whose results share an overlapping key name —
  // proves the combiner keeps them under separate parts rather than
  // Object.assign-ing them into one object where the second would silently
  // overwrite the first.
  const dispatch = async (dept) => ({ answer: `${dept} answer`, sharedKeyName: `value-from-${dept}` });
  const result = await fanOut(BOTH, REQ_BOTH, dispatch, departmentReachable(BOTH), DEPARTMENT_REFUSAL);
  const maint = result.parts.find((p) => p.key === "maintenance");
  const web = result.parts.find((p) => p.key === "web");
  ok(
    "two departments returning an OVERLAPPING key name both survive independently — neither overwrites the other",
    maint?.result?.sharedKeyName === "value-from-maintenance" && web?.result?.sharedKeyName === "value-from-web",
    JSON.stringify({ maint: maint?.result, web: web?.result }),
  );
}
{
  // RIGHTS NEVER MERGE, the sharpest form: the asker's identity has ONLY
  // maintenance. A dispatcher that (wrongly, if it existed) tried to widen
  // scope by inspecting a DIFFERENT, more permissive identity is not even
  // possible here, because there is only ONE identity in the whole call —
  // proven by checking referential identity, not merely capability content.
  let sawContext = null;
  const dispatch = async (dept, q, contextArg) => {
    sawContext = contextArg;
    return { answer: "x" };
  };
  await fanOut(MAINTENANCE_ONLY, [REQ_BOTH[0]], dispatch, departmentReachable(MAINTENANCE_ONLY), DEPARTMENT_REFUSAL);
  ok(
    "the SecurityContext the dispatcher receives is REFERENTIALLY the same object fanOut was called with — never cloned, never re-derived",
    sawContext === MAINTENANCE_ONLY,
  );
  // 16.F.10 — and it is a REAL context, not merely something with the two
  // fields fanOut happens to read. Asserted because the first run after the
  // signature change passed 38/38 with the OLD identity literals still in
  // place; the fixture being duck-shaped is exactly what this catches.
  ok(
    "…and it is a genuine gateway-built SecurityContext (frozen, carrying agent/department/tool scope), not a duck-typed identity literal",
    Object.isFrozen(sawContext) &&
      sawContext.agentKey === "mira" &&
      sawContext.departmentKey === "maintenance" &&
      sawContext.allowedTools instanceof Set &&
      sawContext.origin === "evals/fanout",
    JSON.stringify({
      frozen: Object.isFrozen(sawContext),
      agentKey: sawContext?.agentKey,
      departmentKey: sawContext?.departmentKey,
      tools: sawContext?.allowedTools ? [...sawContext.allowedTools] : null,
    }),
  );
}
{
  // ── 16.F.10.2 — ONE HOP DOWN: NOTHING LOST, NOTHING INVENTED ─────────────
  //
  // 16.F.8 stops rights MERGING across a fan-out. This is the other half: a
  // dispatcher that hands its own department's agent a NARROWED context must
  // not be able to hand it a WIDER one. `deriveForAgent` is the only exported
  // way to produce a per-hop context, and it takes no parameter that could
  // express "give this hop more".
  const sub = deriveForAgent(MAINTENANCE_ONLY, {
    agentKey: "web-agent",
    departmentKey: "web",
    // Deliberately WIDER than the parent's {find_client, client_360}, and
    // containing a tool the parent never held. If this were a substitution
    // rather than an intersection, `portfolio_summary` would survive.
    allowedTools: new Set(["find_client", "client_360", "portfolio_summary"]),
  });
  ok(
    "16.F.10.2: a hop offered a WIDER tool set than the parent held is still bounded by the parent — intersection, never substitution",
    sub.allowedTools.has("find_client") &&
      sub.allowedTools.has("client_360") &&
      !sub.allowedTools.has("portfolio_summary"),
    JSON.stringify([...sub.allowedTools]),
  );
  ok(
    "16.F.10.2: the SUBJECT survives the hop verbatim — same person, same capabilities, nothing dropped",
    sub.employee?.id === MAINTENANCE_ONLY.employee.id &&
      sub.capabilities.size === MAINTENANCE_ONLY.capabilities.size &&
      [...MAINTENANCE_ONLY.capabilities].every((c) => sub.capabilities.has(c)),
    JSON.stringify({ parent: [...MAINTENANCE_ONLY.capabilities], hop: [...sub.capabilities] }),
  );
  ok(
    "16.F.10.2: the TARGET is the new agent's, not the parent's — a hop that kept the caller's agent key would misattribute every trace and refusal",
    sub.agentKey === "web-agent" && sub.departmentKey === "web" && sub.derivedFrom === MAINTENANCE_ONLY.origin,
    JSON.stringify({ agentKey: sub.agentKey, departmentKey: sub.departmentKey, derivedFrom: sub.derivedFrom }),
  );
  // THE POINT OF THE WHOLE FILE, restated one hop down: a narrowed context
  // still cannot address a department its SUBJECT never had standing for.
  // The derivation targeted 'web'; the person holds only department.maintenance.
  ok(
    "16.F.10.2 × 16.F.8: narrowing to a department the asker may not address does NOT grant it — the hop inherits the refusal",
    isDepartmentReachable(sub, "web") === false && isDepartmentReachable(sub, "maintenance") === true,
  );
}
{
  // The union trap, made concrete: two SEPARATE identities exist (as they
  // would for two different real people), but only ONE is ever in scope for
  // a given fanOut call. Using identityA (maintenance-only) must never let
  // 'web' through, even though identityB (a different, web-permitted person)
  // exists somewhere in the process — there is no code path by which the two
  // could be combined, because fanOut takes exactly one identity parameter.
  const calls = [];
  const dispatch = async (dept) => {
    calls.push(dept);
    return { answer: "x" };
  };
  const result = await fanOut(MAINTENANCE_ONLY, REQ_BOTH, dispatch, departmentReachable(MAINTENANCE_ONLY), DEPARTMENT_REFUSAL);
  ok(
    "a second, more permissive identity existing ELSEWHERE (WEB_ONLY, unused in this call) has no effect on this call's outcome",
    !calls.includes("web") && result.parts.find((p) => p.key === "web")?.verdict === "refused",
    `calls=${JSON.stringify(calls)}, WEB_ONLY.capabilities=${JSON.stringify([...WEB_ONLY.capabilities])} (present in the process, irrelevant to this call)`,
  );
}

console.log("");

// ---------------------------------------------------------------------------
// Section 5 — a dispatcher that THROWS is "error", never confused with "refused"
// ---------------------------------------------------------------------------
section("5. A REACHABLE department whose dispatcher fails is 'error', not 'refused'");

{
  const dispatch = async (dept) => {
    if (dept === "web") throw new Error("simulated: web's own agent timed out");
    return { answer: "maintenance ok" };
  };
  const result = await fanOut(BOTH, REQ_BOTH, dispatch, departmentReachable(BOTH), DEPARTMENT_REFUSAL);
  const web = result.parts.find((p) => p.key === "web");
  ok(
    "a thrown error becomes verdict='error' with the message captured, not a rejected fanOut() call",
    web?.verdict === "error" && web.error?.includes("timed out"),
    JSON.stringify(web),
  );
  ok("verdict='error' is distinct from verdict='refused' — refusalReason/refusalMessage are absent on an error part", web?.refusalReason === undefined && web?.refusalMessage === undefined);
  ok("erroredCount and hasGaps both reflect it", result.erroredCount === 1 && result.hasGaps === true, JSON.stringify(result));

  // A rejecting (not throwing) dispatcher must behave identically.
  const dispatchRejects = async (dept) => (dept === "web" ? Promise.reject(new Error("simulated rejection")) : { answer: "ok" });
  const result2 = await fanOut(BOTH, REQ_BOTH, dispatchRejects, departmentReachable(BOTH), DEPARTMENT_REFUSAL);
  ok(
    "a REJECTING (not throwing) dispatcher degrades the same way — verdict='error', fanOut itself never rejects",
    result2.parts.find((p) => p.key === "web")?.verdict === "error",
    JSON.stringify(result2.parts),
  );
}

console.log("");

// ---------------------------------------------------------------------------
// Section 6 — the live half: no drift between the in-memory rule and 0129's real SQL gate
// ---------------------------------------------------------------------------
section("6. THE LIVE DATABASE — isDepartmentReachable() must agree with employee_reaches_department()");

const env = loadEnvLocal();
const hasCredentials = Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);

if (!hasCredentials) {
  console.log("  SKIPPED — no Supabase credentials in this environment (expected in CI).");
  console.log("  Nothing below was checked. This run says nothing about the live schema,");
  console.log("  and reporting it as a pass would be the vacuous corroboration CP8 names.");
} else {
  const sb = v2Client(env);

  // Re-verify the live facts this file's own header and the lane brief both
  // claim, rather than trusting either — the same discipline every probe in
  // this family applies to its own "measured live" opening paragraph.
  const { data: depts, error: deptsErr } = await sb.from("departments").select("key,status");
  if (deptsErr) throw new Error(`departments: ${deptsErr.message}`);
  ok(
    "exactly one ACTIVE department exists today ('maintenance') — re-verified, not assumed",
    depts.length === 1 && depts[0].key === "maintenance" && depts[0].status === "active",
    JSON.stringify(depts),
  );

  const { data: assistants, error: asstErr } = await sb.from("assistants").select("key,department_key");
  if (asstErr) throw new Error(`assistants: ${asstErr.message}`);
  ok(
    // 16.F.9 (2026-08-25) split mira into eight — re-measured rather than
    // assumed. Irrelevant to what THIS eval fans out across (departments,
    // not agents within one), but still worth re-verifying honestly rather
    // than leaving a count this file no longer measures.
    "eight real agents exist today, all owned by the one real department ('maintenance')",
    assistants.length === 8 &&
      assistants.every((a) => a.department_key === "maintenance") &&
      assistants.some((a) => a.key === "mira"),
    JSON.stringify(assistants),
  );

  // A real, active, non-suspended employee — any will do; this is an
  // equivalence check between two ways of reading the SAME fact about
  // whoever we pick, not a claim about a specific person.
  const { data: candidates, error: candErr } = await sb
    .from("employees")
    .select("id, email, role_key")
    .eq("active", true)
    .neq("role_key", "suspended")
    .limit(1);
  if (candErr) throw new Error(`employees: ${candErr.message}`);
  const person = candidates?.[0];

  if (!person) {
    notExercised.push("the live equivalence check — no active, non-suspended employee found to test against");
  } else {
    // Resolved WITHOUT an assistantKey, deliberately: department.<key>
    // capabilities are computed unconditionally by resolve_access_context's
    // `caps` CTE regardless of p_assistant_key (only reaches_assistant /
    // reaches_department on the returned jsonb depend on it) — so this is
    // the SAME capability set a fanOut caller would have on hand from the
    // ONE resolution `/api/brain/ask` already does, not a special resolution
    // built for this test. Via the RPC + the pure transform, not
    // resolveIdentity() — see this file's header import comment for why.
    const { data: ctx, error: ctxErr } = await sb.rpc("resolve_access_context", {
      p_lark_open_id: null,
      p_email: person.email,
      p_assistant_key: null,
      p_channel_key: null,
    });
    if (ctxErr) throw new Error(`resolve_access_context: ${ctxErr.message}`);
    const identityLive = resolveIdentityFromContext(ctx ?? {}, { assistantKey: null });
    // 16.F.10: through the real builder, exactly as `/api/brain/ask` does,
    // so the in-memory check below is comparing what production carries
    // against the RPC — not a hand-shaped object against the RPC.
    const securityLive = buildSecurityContext({
      identity: identityLive,
      resolvedTools: undefined,
      channelKey: "mira-api",
      agentKey: "mira",
      departmentKey: "maintenance",
      origin: "evals/fanout live",
    });
    ok(`resolved a real identity for ${person.email} (role=${person.role_key})`, Boolean(identityLive.employee), JSON.stringify({ allowed: identityLive.allowed, caps: [...identityLive.capabilities] }));

    const inMemory = isDepartmentReachable(securityLive, "maintenance");

    const { data: rpcResult, error: rpcErr } = await sb.rpc("employee_reaches_department", {
      p_employee_id: person.id,
      p_assistant_key: "mira",
    });
    if (rpcErr) {
      // Absence of the function (pre-0129 schema) is the migrate-before-
      // deploy window this repo names explicitly elsewhere — not a failure
      // of THIS eval, but not a silent pass either.
      notExercised.push(`employee_reaches_department RPC — ${rpcErr.message}`);
    } else {
      ok(
        `isDepartmentReachable(identity, 'maintenance') agrees with the REAL employee_reaches_department('mira') RPC for ${person.email}`,
        inMemory === rpcResult,
        `in-memory=${inMemory} rpc=${rpcResult}`,
      );
    }
  }

  // assistant_links re-verified too — NOT this file's own gap (fanOut fans out
  // across DEPARTMENTS, and 16.B.13's edges are agent-to-agent WITHIN one),
  // but worth confirming honestly rather than leaving a stale "still empty"
  // claim sitting next to a file that no longer is.
  const { data: links, error: linksErr } = await sb.from("assistant_links").select("caller_key");
  if (linksErr) throw new Error(`assistant_links: ${linksErr.message}`);
  ok(
    "assistant_links holds 16.F.9's two real edges — re-verified rather than assumed still empty",
    (links ?? []).length === 2,
    `${(links ?? []).length} row(s)`,
  );

  notExercised.push(
    // 16.F.9 gave this codebase a second real AGENT, but fanOut's own axis is
    // DEPARTMENTS — eight agents in the one department 'maintenance' still
    // leave nothing for a second FanoutRequest entry to name. Only 16.F.5 (a
    // second real department) closes this; 16.F.9 was never going to.
    // 16.F.19's own AGENT-level fan-out (a real, distinct axis this file
    // does not test) is proven live in evals/agent-span-detect.mjs instead.
    "a real fanOut() call dispatching to TWO real departments — needs a second real department (16.F.5), which does not exist; proven with a constructed identity carrying an invented 'department.web' capability instead, sections 1-5 above",
  );
}

console.log(`\n${pass} passed, ${fail} failed`);
if (notExercised.length) {
  console.log("\nNOT EXERCISED (constructed or in-memory only, never observed live):");
  for (const n of notExercised) console.log(`  · ${n}`);
}
console.log("");

// `process.exitCode`, NEVER `process.exit()` — the Windows/libuv trap this
// repo has already hit with a Supabase keep-alive socket still closing.
process.exitCode = fail === 0 ? 0 : 1;
