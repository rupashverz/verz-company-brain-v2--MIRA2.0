#!/usr/bin/env node
/**
 * §16.F.19 — "Detecting that a question spans two AGENTS inside one already-
 * chosen department, and building the request `fanOut()` is waiting for" —
 * `evals/span-detect.mjs`'s own job, one altitude down.
 *
 *   node evals/agent-span-detect.mjs
 *
 * Proves the properties `lib/brain/agent-span-detect.ts`'s own header names:
 *
 *   1. R1-R4 hold over REAL `AGENT_RULES` markers — no invented vocabulary,
 *      unlike span-detect.ts's constructed 'sales' department (there is no
 *      second real department; there ARE seven real agents).
 *   2. THE NAMED REGRESSION HOLDS: "when is snm hosting and maintenance
 *      expiring?" — a real historical question, quoted in `agent-router.ts`'s
 *      own header as correctly falling through to the generalist today —
 *      still does NOT span, because R2's existing "expiring" record-noun
 *      guard disqualifies the `maintenance`/`renewals` reference, leaving
 *      only one surviving reference.
 *   3. A GENUINELY COORDINATED MULTI-AGENT QUESTION IS FLAGGED, and the
 *      `FanoutRequest[]` it produces is consumed by the REAL, genericized
 *      `fanOut()`, unmodified.
 *   4. REACHABILITY COMPOSES CORRECTLY, at this altitude too — an agent the
 *      asker cannot reach is still NAMED and becomes a `verdict: "refused"`
 *      part, never silently dropped.
 *   5. THE LIVE REACHABILITY CHECK IS THE REAL ONE — `makeAgentReachCheck`
 *      (`door-agent.ts`), the same factory `route.ts` uses for
 *      `decideAgent()`, proven against a real employee and a real agent
 *      grant, not a fixture standing in for it.
 *
 * ── WHY THIS DOES NOT ASSERT "ZERO SPANS ACROSS THE REAL CORPUS" ────────────
 *
 * `span-detect.ts`'s own section 1-2 can assert exactly that, because there
 * is no second real DEPARTMENT for any real question to genuinely span.
 * Agents are different: the same 74-row human corpus this file reuses
 * (`span-detect.ts`'s own header) contains "tell me about sree narayana
 * mission's hosting and ssl, and anything i should know before calling
 * them" — a real question that, traced by hand, DOES satisfy every
 * requirement here, and arguably SHOULD: it is a genuine "brief me on two
 * things before a call" request, not a compound record lookup. Asserting it
 * must not span would be inventing a "right answer" this repo has no
 * measurement to justify — the exact trap `span-detect.ts`'s own R2 header
 * warns against. So section 3 asserts the ONE case the codebase already
 * documents as settled (the SNM regression) and section 6 REPORTS the rest,
 * live, the same "surface it, do not silently assume" discipline
 * `span-detect.ts`'s §7 already applies to questions newer than its frozen
 * list.
 *
 * ── NOT WIRED INTO ANY LIVE PATH — same reasoning as every Phase F sibling.
 */
import { loadEnvLocal, v2Client } from "../scripts/corpus-measure.mjs";

const { detectAgentSpan, agentReferences, findAgentMentions } = await import("../lib/brain/agent-span-detect.ts");
const { matchAgentRules, AGENT_RULES } = await import("../lib/brain/agent-router.ts");
const { fanOut, isDepartmentReachable } = await import("../lib/brain/fanout.ts");
const { makeAgentReachCheck } = await import("../lib/brain/door-agent.ts");
const { buildSecurityContext } = await import("../lib/brain/security-context.ts");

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

console.log("\n16.F.19 — AGENT-SPAN DETECTION\n");

const DEPARTMENT_KEY = "maintenance";
/** The real seven specialists (16.F.9/16.F.20), matching what AGENT_RULES.maintenance actually names — never invented. */
const REAL_ROSTER = (AGENT_RULES[DEPARTMENT_KEY] ?? []).map((rule) => ({
  key: rule.agentKey,
  departmentKey: DEPARTMENT_KEY,
}));

function context(overrides) {
  return buildSecurityContext({
    identity: {
      employee: { id: "00000000-0000-0000-0000-0000000000e2", full_name: "Probe Person", email: "probe@example.com", role_key: "staff", is_super_admin: false },
      capabilities: new Set(["client.records", "department.maintenance"]),
      isServiceCaller: false,
      allowed: true,
      ...overrides,
    },
    resolvedTools: new Set(["find_client", "client_360"]),
    channelKey: "mira-api",
    agentKey: "mira",
    departmentKey: DEPARTMENT_KEY,
    origin: "evals/agent-span-detect",
  });
}
const ALLOWED = context({});
const NOT_ALLOWED = context({ allowed: false, reason: "suspended" });

// ---------------------------------------------------------------------------
// Section 0 — the roster is real, not invented (unlike span-detect.ts's 'sales')
// ---------------------------------------------------------------------------
section("0. THE ROSTER — real AGENT_RULES markers, not a constructed vocabulary");
ok(
  "AGENT_RULES.maintenance names all seven real specialists",
  REAL_ROSTER.length === 7 &&
    ["ssl", "domains", "hosting", "renewals", "tickets", "records", "troubleshooting"].every((k) =>
      REAL_ROSTER.some((a) => a.key === k)
    ),
  JSON.stringify(REAL_ROSTER.map((a) => a.key)),
);

// ---------------------------------------------------------------------------
// Section 1 — R1-R4, in memory, over real markers
// ---------------------------------------------------------------------------
section("1. R1-R4, in memory, over real AGENT_RULES markers");

ok(
  "a question naming ONE agent is not a span (R1)",
  detectAgentSpan(ALLOWED, "when does the SSL certificate expire?", DEPARTMENT_KEY, REAL_ROSTER) === null,
);
ok(
  "a question naming NO agent is not a span",
  detectAgentSpan(ALLOWED, "what is the capital of France?", DEPARTMENT_KEY, REAL_ROSTER) === null,
);
{
  const span = detectAgentSpan(ALLOWED, "check the domain, hosting and SSL for client X", DEPARTMENT_KEY, REAL_ROSTER);
  ok(
    "a genuinely coordinated three-agent question IS a span, naming all three in order",
    JSON.stringify(span?.agentKeys) === JSON.stringify(["domains", "hosting", "ssl"]),
    JSON.stringify(span?.agentKeys),
  );
}
{
  // R4 — disjunction. "domain OR hosting" asks WHICH ONE, not both.
  const q = "is this a domain or hosting problem?";
  ok("R4 disjunction disqualifies 'domain or hosting'", detectAgentSpan(ALLOWED, q, DEPARTMENT_KEY, REAL_ROSTER) === null);
}
{
  // R4 — comparison.
  const q = "what's the difference between the domain and hosting renewal process?";
  ok("R4 comparison disqualifies a 'difference between X and Y' question", detectAgentSpan(ALLOWED, q, DEPARTMENT_KEY, REAL_ROSTER) === null);
}
{
  // R4 — exclusion.
  const q = "check everything except SSL and hosting";
  ok("R4 exclusion disqualifies 'everything except X and Y'", detectAgentSpan(ALLOWED, q, DEPARTMENT_KEY, REAL_ROSTER) === null);
}
{
  // R3 — sentence break. Two real references, but in separate sentences.
  const q = "the domain looks fine. separately, please check hosting.";
  ok("R3 disqualifies two references separated by a sentence break", detectAgentSpan(ALLOWED, q, DEPARTMENT_KEY, REAL_ROSTER) === null);
}
{
  // R3 — no coordinator at all between two real references in one sentence.
  const q = "domain hosting check please";
  const span = detectAgentSpan(ALLOWED, q, DEPARTMENT_KEY, REAL_ROSTER);
  ok("R3 disqualifies two references with no coordinator between them", span === null, JSON.stringify(span));
}
{
  // R2 — a marker used as a modifier, not a reference. "SSL" alone would
  // match, but here it's the only agent named (R1 needs 2+), so use two
  // agents where one is genuinely a record-noun modifier.
  const q = "check the hosting renewal and the SSL cert";
  const span = detectAgentSpan(ALLOWED, q, DEPARTMENT_KEY, REAL_ROSTER);
  ok(
    "R2: 'hosting renewal' is a modifier use (renewal is a record noun) — only SSL's reference is genuine, so this is NOT a 2-agent span",
    span === null,
    JSON.stringify(span),
  );
}

console.log("");

// ---------------------------------------------------------------------------
// Section 2 — THE NAMED REGRESSION: "snm hosting and maintenance expiring"
// ---------------------------------------------------------------------------
section("2. THE NAMED REGRESSION — a real historical question must still NOT span");

{
  const q = "when is snm hosting and maintenance expiring?";
  const matched = matchAgentRules(DEPARTMENT_KEY, q, REAL_ROSTER);
  ok(
    "confirms the premise: this question DOES fire both hosting's and renewals's markers (matchAgentRules)",
    matched.includes("hosting") && matched.includes("renewals"),
    JSON.stringify(matched),
  );
  const refs = agentReferences(q, DEPARTMENT_KEY, REAL_ROSTER);
  ok(
    "R2 disqualifies the 'maintenance' mention as a modifier use ('expiring' is a record noun) — only 'hosting' survives",
    refs.length === 1 && refs[0].agentKey === "hosting",
    JSON.stringify(refs),
  );
  const span = detectAgentSpan(ALLOWED, q, DEPARTMENT_KEY, REAL_ROSTER);
  ok(
    "detectAgentSpan correctly returns null — this stays a single-agent (fall-through-to-generalist) question, exactly as agent-router.ts's own header documents",
    span === null,
    JSON.stringify(span),
  );
}

console.log("");

// ---------------------------------------------------------------------------
// Section 3 — the REAL fanOut() consumes this output unmodified
// ---------------------------------------------------------------------------
section("3. THE REAL fanOut() CONSUMES THIS OUTPUT UNMODIFIED");

/** Fixture agent reachability — every real specialist reachable, for the composition proof. `makeAgentReachCheck` itself is proven live in section 5. */
function fixtureAgentReachable(reachableKeys) {
  return async (key) => reachableKeys.has(key);
}
const AGENT_REFUSAL = {
  reason: "agent_not_permitted",
  message: (key) => `You are not set up to reach the ${key} agent, so this part was not answered.`,
};

{
  const span = detectAgentSpan(ALLOWED, "check the domain, hosting and SSL for client X", DEPARTMENT_KEY, REAL_ROSTER);
  const calls = [];
  const dispatch = async (agentKey, question) => {
    calls.push({ agentKey, question });
    return { answer: `${agentKey} answered` };
  };
  const result = await fanOut(
    ALLOWED,
    span.requests,
    dispatch,
    fixtureAgentReachable(new Set(["domains", "hosting", "ssl"])),
    AGENT_REFUSAL,
  );
  ok(
    "fanOut() accepted the detector's FanoutRequest[] with no adaptation and dispatched to all three agents",
    result.okCount === 3 && result.parts.length === 3 && result.hasGaps === false,
    JSON.stringify(result.parts.map((p) => ({ k: p.key, v: p.verdict }))),
  );
  ok(
    "each agent received the WHOLE original question, verbatim — what the trace will show is what was typed",
    calls.length === 3 && calls.every((c) => c.question === "check the domain, hosting and SSL for client X"),
    JSON.stringify(calls.map((c) => c.agentKey)),
  );
}

console.log("");

// ---------------------------------------------------------------------------
// Section 4 — reachability composes; nobody drops a refused agent
// ---------------------------------------------------------------------------
section("4. REACHABILITY — the detector NAMES it, planFanout REFUSES it, nobody drops it");

{
  const span = detectAgentSpan(ALLOWED, "check the domain, hosting and SSL for client X", DEPARTMENT_KEY, REAL_ROSTER);
  ok(
    "the detector does NOT pre-filter: an asker who cannot reach 'ssl' still gets a span NAMING ssl",
    span?.agentKeys.includes("ssl"),
    JSON.stringify(span?.agentKeys),
  );

  const calls = [];
  const dispatch = async (agentKey) => {
    calls.push(agentKey);
    return { answer: `${agentKey} answered` };
  };
  // This asker can reach domains and hosting, but not ssl.
  const result = await fanOut(ALLOWED, span.requests, dispatch, fixtureAgentReachable(new Set(["domains", "hosting"])), AGENT_REFUSAL);

  const ssl = result.parts.find((p) => p.key === "ssl");
  ok(
    "…and fanOut turns it into a REFUSED part with a message naming 'ssl' — a real field, never a dropped array entry",
    ssl?.verdict === "refused" && ssl.refusalReason === "agent_not_permitted" && ssl.refusalMessage?.includes("ssl"),
    JSON.stringify(ssl),
  );
  ok("the two reachable agents still answer — a partial span is not an all-or-nothing refusal", result.okCount === 2);
  ok("hasGaps is true, so a caller cannot treat the combined answer as complete", result.hasGaps === true && result.refusedCount === 1);
  ok("the unreachable agent's dispatcher was NEVER invoked", !calls.includes("ssl"), `calls=${JSON.stringify(calls)}`);
}
{
  // Both-unreachable control — CP8's own caution: an all-refused run must
  // still exercise real refusal logic on every item, not pass vacuously.
  const span = detectAgentSpan(ALLOWED, "check the domain, hosting and SSL for client X", DEPARTMENT_KEY, REAL_ROSTER);
  const calls = [];
  const result = await fanOut(
    ALLOWED,
    span.requests,
    async (k) => {
      calls.push(k);
      return { answer: "x" };
    },
    fixtureAgentReachable(new Set()),
    AGENT_REFUSAL,
  );
  ok(
    "an asker who can reach NONE of the three still gets all three named, all refused, nothing dispatched",
    span.agentKeys.length === 3 && result.refusedCount === 3 && result.okCount === 0 && calls.length === 0,
    JSON.stringify({ keys: span.agentKeys, refused: result.refusedCount, calls }),
  );
}
{
  // identity_not_allowed still refuses outright, at this altitude too.
  ok(
    "detectAgentSpan itself refuses to run for a not-allowed identity — defensive, should be unreachable via the real request path",
    detectAgentSpan(NOT_ALLOWED, "check the domain, hosting and SSL for client X", DEPARTMENT_KEY, REAL_ROSTER) === null,
  );
}

console.log("");

// ---------------------------------------------------------------------------
// Section 5 — THE LIVE HALF: the real makeAgentReachCheck, real employee, real grant
// ---------------------------------------------------------------------------
section("5. LIVE — makeAgentReachCheck (door-agent.ts), the SAME factory route.ts uses, against a real employee");

const env = loadEnvLocal();
const hasCredentials = Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);

if (!hasCredentials) {
  console.log("  SKIPPED — no Supabase credentials in this environment (expected in CI / npm run gate).");
} else {
  const sb = v2Client(env);

  const { data: candidates, error: candErr } = await sb
    .from("employees")
    .select("id, email, role_key")
    .eq("active", true)
    .neq("role_key", "suspended")
    .limit(1);
  if (candErr) throw new Error(`employees: ${candErr.message}`);
  const person = candidates?.[0];

  if (!person) {
    notExercised.push("the live makeAgentReachCheck proof — no active, non-suspended employee found");
  } else {
    const reach = makeAgentReachCheck(sb, { employee: { id: person.id }, isServiceCaller: false });
    const reachesRecords = await reach("records");
    ok(
      `makeAgentReachCheck: a real employee (${person.email}, ${person.role_key}) resolves to a real boolean for the real 'records' agent — the same call decideAgent() makes live`,
      typeof reachesRecords === "boolean",
      `reaches records=${reachesRecords}`,
    );

    // Cross-check against the raw RPC directly — no drift between the
    // factory and the function it wraps.
    const { data: rpcResult, error: rpcErr } = await sb.rpc("employee_reaches_assistant", {
      p_employee_id: person.id,
      p_assistant_key: "records",
    });
    if (rpcErr) {
      notExercised.push(`employee_reaches_assistant RPC — ${rpcErr.message}`);
    } else {
      ok(
        "makeAgentReachCheck agrees with the raw employee_reaches_assistant() RPC — no drift between the factory and the function it wraps",
        reachesRecords === rpcResult,
        `factory=${reachesRecords} rpc=${rpcResult}`,
      );
    }

    // The service-caller exemption, live-shaped: no RPC round trip at all.
    let rpcCalledForServiceCaller = false;
    const spySb = {
      rpc: (...args) => {
        rpcCalledForServiceCaller = true;
        return sb.rpc(...args);
      },
    };
    const serviceReach = makeAgentReachCheck(spySb, { employee: null, isServiceCaller: true });
    const serviceResult = await serviceReach("ssl");
    ok(
      "a service caller reaches every agent with ZERO Supabase round trips — the exemption is structural, not merely permissive",
      serviceResult === true && rpcCalledForServiceCaller === false,
    );
  }
}

console.log("");

// ---------------------------------------------------------------------------
// Section 6 — LIVE, INFORMATIONAL: what the real corpus's real questions do
// ---------------------------------------------------------------------------
section("6. LIVE, INFORMATIONAL — the real human corpus, swept and REPORTED (not asserted) — see this file's header for why");

if (!hasCredentials) {
  console.log("  SKIPPED — no Supabase credentials in this environment.");
} else {
  const sb = v2Client(env);
  const { data: rows, error } = await sb.from("ai_conversations").select("question").eq("source", "human").limit(2000);
  if (error) throw new Error(`ai_conversations: ${error.message}`);
  const distinct = [...new Set((rows ?? []).map((r) => String(r.question ?? "").trim().toLowerCase()).filter(Boolean))];

  const flagged = [];
  for (const q of distinct) {
    const span = detectAgentSpan(ALLOWED, q, DEPARTMENT_KEY, REAL_ROSTER);
    if (span) flagged.push({ q, agentKeys: span.agentKeys });
  }
  console.log(`  live: ${distinct.length} distinct real human questions checked`);
  console.log(`  ${flagged.length} flagged as a multi-agent span:`);
  for (const f of flagged) console.log(`    · [${f.agentKeys.join("+")}] "${f.q}"`);

  // The one thing this section CAN assert with confidence: the named
  // regression is not among the flagged set, on the LIVE table too — not
  // just the frozen "when is snm hosting and maintenance expiring?" literal.
  ok(
    "the named regression question, if present in the live table, is NOT among the flagged set",
    !flagged.some((f) => f.q.includes("snm hosting and maintenance expiring")),
    JSON.stringify(flagged.map((f) => f.q)),
  );
}

console.log(`\n${pass} passed, ${fail} failed`);
if (notExercised.length) {
  console.log("\nNOT EXERCISED:");
  for (const n of notExercised) console.log(`  · ${n}`);
}
console.log("");

process.exitCode = fail === 0 ? 0 : 1;
