#!/usr/bin/env node
/**
 * §16.F.4 — deterministic supervisor: channel binding → rules → cheap
 * classifier, in that order, composed with reachability.
 *
 *   node evals/supervisor.mjs
 *
 * Proves:
 *
 *   1. decideFromChannelBinding — in memory, exhaustive branches, AND against
 *      REAL live `channels`/`assistants` rows (the one step with real data to
 *      prove against — see supervisor.ts's own header).
 *   2. decideFromRules — deterministic, word-boundary, first-match-wins,
 *      against CONSTRUCTED fixtures (no real routing channel exists).
 *   3. extractDepartmentLabel / decideFromClassifier — the two rules carried
 *      over from router.ts's own extractLabel (content beats reasoning, last
 *      mention wins), the "never a model call for nothing" guard, and
 *      fail-to-null on error — against CONSTRUCTED fixtures.
 *   4. decideSupervisor's cascade ORDER — a resolved earlier step is never
 *      second-guessed by a later one, proven with call-counting spies, not
 *      merely asserted.
 *   5. THE REACHABILITY COMPOSITION THE ITEM ASKS FOR — a step's proposal
 *      naming a department this asker cannot reach is refused, never handed
 *      back as a decision, and the cascade does NOT fall through to try
 *      another step instead.
 *
 * ── WHY THIS IS TWO KINDS OF CHECK IN ONE FILE, THE SAME SPLIT fanout.mjs USES
 *
 * `supervisor.ts` imports nothing but `./access.ts` (types) and
 * `./fanout.ts` (`isDepartmentReachable`) — no Supabase, no LLM adapter — so
 * every section below except the last runs entirely in memory, against
 * constructed fixtures, with no database and no model call. Section 6 is the
 * one genuinely live thing worth checking: that `decideFromChannelBinding`
 * reproduces the correct department for every REAL channel today, and that
 * `decideSupervisor`'s end-to-end path resolves correctly for a REAL
 * employee's REAL resolved identity.
 *
 * ── THE HONEST LIMIT, STATED FIRST (the same discipline fanout.mjs opens with)
 *
 * **VERZ HAS ONE REAL DEPARTMENT, ONE REAL AGENT, AND ZERO ROUTING CHANNELS.**
 * Steps 2 and 3 (rules, classifier) have no live case to run against at all —
 * every fixture below with a second department or a routing channel is
 * constructed, matching `fanout.mjs`'s own invented `department.web`
 * capability. And because `department.maintenance` is granted to every role
 * except `suspended` (0129), and a suspended person already fails
 * `identity.allowed` before the department gate is even consulted, there is
 * NO real employee today whose channel-binding decision would be REFUSED
 * live — the identical shape `department-gate-probe.mjs`'s own header already
 * names for the RPC this file's `settle()` composes with. Reported as NOT
 * EXERCISED, not skipped silently.
 */
import { loadEnvLocal, v2Client } from "../scripts/corpus-measure.mjs";

const {
  decideFromChannelBinding,
  decideFromRules,
  extractDepartmentLabel,
  decideFromClassifier,
  decideSupervisor,
} = await import("../lib/brain/supervisor.ts");
// resolveIdentityFromContext, NOT resolveIdentity — deliberately, matching
// fanout.mjs's own avoidance of the resolveIdentity()/refreshSettings()
// crash trap (ROADMAP.md's struck 16.F.8 entry documents it in full).
const { resolveIdentityFromContext } = await import("../lib/brain/access.ts");
// 16.F.10 (wave 19). `decideSupervisor`/`settle` take the gateway's
// `SecurityContext` now, because `settle` delegates to `isDepartmentReachable`
// in fanout.ts and that function moved with it. Fixtures go through the REAL
// builder for the same reason fanout.mjs's do: this is JavaScript, and the
// first run after the signature changed passed 41/41 unchanged against the old
// hand-rolled identity literals — which proves only that they were duck-shaped.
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

console.log("\n16.F.4 — DETERMINISTIC SUPERVISOR: CHANNEL BINDING → RULES → CHEAP CLASSIFIER\n");

/** Same shape fanout.mjs's own identity() helper uses. */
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

/** 16.F.10 — the same fixture, put through the REAL gateway builder. */
function context(overrides) {
  return buildSecurityContext({
    identity: identity(overrides),
    resolvedTools: new Set(["find_client", "client_360"]),
    channelKey: "mira-api",
    agentKey: "mira",
    departmentKey: "maintenance",
    origin: "evals/supervisor",
  });
}

const MAINTENANCE_ONLY = context({ capabilities: new Set(["client.records", "department.maintenance"]) });
const WEB_ONLY = context({ capabilities: new Set(["client.records", "department.web"]) });
const NOT_ALLOWED = context({ capabilities: new Set(), allowed: false, reason: "suspended" });

// ---------------------------------------------------------------------------
// Section 1 — decideFromChannelBinding, in memory, exhaustive branches
// ---------------------------------------------------------------------------
section("1. STEP 1 — decideFromChannelBinding, in memory, every branch");

ok(
  "a bound channel with a known department: that department, exactly",
  decideFromChannelBinding({ boundAgentKey: "mira", boundAgentDepartmentKey: "maintenance" }) === "maintenance",
);
ok(
  "a routing channel (boundAgentKey null): null — falls through to step 2",
  decideFromChannelBinding({ boundAgentKey: null, boundAgentDepartmentKey: null }) === null,
);
ok(
  "boundAgentKey set but boundAgentDepartmentKey missing (should not happen given department_key NOT NULL, 0129 — guarded anyway): null, fails closed rather than trusting one field alone",
  decideFromChannelBinding({ boundAgentKey: "mira", boundAgentDepartmentKey: null }) === null,
);
ok(
  "boundAgentDepartmentKey set but boundAgentKey null (a caller-constructed impossible state): null",
  decideFromChannelBinding({ boundAgentKey: null, boundAgentDepartmentKey: "maintenance" }) === null,
);

console.log("");

// ---------------------------------------------------------------------------
// Section 2 — decideFromRules, constructed fixtures
// ---------------------------------------------------------------------------
section("2. STEP 2 — decideFromRules, constructed (no real routing channel exists)");

const RULES = [
  { departmentKey: "sales", keywords: ["sales", "the sales team"] },
  { departmentKey: "web", keywords: ["web team", "website redesign"] },
];

ok("a keyword match resolves its department", decideFromRules("please ask sales about this quote", RULES) === "sales");
ok(
  "WORD-BOUNDARY, not substring — 'wholesales' must not match the keyword 'sales'",
  decideFromRules("wholesales figures for last quarter", RULES) === null,
);
ok(
  "a different unrelated word ('salesforce') must not match 'sales' either",
  decideFromRules("can we integrate salesforce", RULES) === null,
);
ok("case-insensitive", decideFromRules("SALES question please", RULES) === "sales");
ok("no rule matches: null, falls through to step 3", decideFromRules("what is abc.com's SSL expiry", RULES) === null);
ok("a blank question: null, never matched to anything", decideFromRules("   ", RULES) === null);
ok("an empty rule list: null", decideFromRules("ask sales anything", []) === null);
{
  const orderedRules = [
    { departmentKey: "first", keywords: ["shared"] },
    { departmentKey: "second", keywords: ["shared"] },
  ];
  ok(
    "first matching rule wins when two rules could both match — deterministic, not the 'more specific' one",
    decideFromRules("this has the shared keyword", orderedRules) === "first",
  );
}

console.log("");

// ---------------------------------------------------------------------------
// Section 3 — extractDepartmentLabel: router.ts's two rules, generalised
// ---------------------------------------------------------------------------
section("3. STEP 3a — extractDepartmentLabel: content-beats-reasoning, last-mention-wins");

const CANDIDATES = ["maintenance", "sales", "web"];

ok(
  "a clean single-word answer resolves directly",
  extractDepartmentLabel("maintenance", undefined, CANDIDATES) === "maintenance",
);
ok(
  "CONTENT BEATS REASONING — a reasoning channel naming a different department must not override a clear content answer",
  extractDepartmentLabel("sales", "this looks like it could be maintenance work", CANDIDATES) === "sales",
);
ok(
  "LAST MENTION WINS within one text — a model that reasons through options names its choice last",
  extractDepartmentLabel("this could be sales, but on reflection it is really web", undefined, CANDIDATES) === "web",
);
ok(
  "empty content falls back to the reasoning channel — the shape a tight maxTokens cap produces",
  extractDepartmentLabel("", "thinking... this is a maintenance question", CANDIDATES) === "maintenance",
);
ok(
  "nothing recognisable in either channel: null, never a guess",
  extractDepartmentLabel("I'm not sure, could be anything", "still thinking", CANDIDATES) === null,
);
ok(
  "a word NOT in the candidate list is never returned, even if it appears verbatim — matches router.ts's own closed-vocabulary discipline",
  extractDepartmentLabel("this is definitely marketing", undefined, CANDIDATES) === null,
);

console.log("");
section("3b. STEP 3b — decideFromClassifier: never a model call for nothing, fails to null on error");

{
  let calls = 0;
  const spy = async () => {
    calls++;
    return { content: "maintenance" };
  };
  const resultBlank = await decideFromClassifier("   ", CANDIDATES, spy);
  ok("a blank question short-circuits BEFORE the classifier is ever called", resultBlank === null && calls === 0, `calls=${calls}`);
}
{
  let calls = 0;
  const spy = async () => {
    calls++;
    return { content: "maintenance" };
  };
  const resultNoCandidates = await decideFromClassifier("a real question", [], spy);
  ok("an empty candidate list short-circuits BEFORE the classifier is ever called", resultNoCandidates === null && calls === 0, `calls=${calls}`);
}
{
  const throwing = async () => {
    throw new Error("simulated: cheap-tier provider unavailable");
  };
  const result = await decideFromClassifier("ask about renewals", CANDIDATES, throwing);
  ok("a THROWING classifier call degrades to null, never a rejected promise", result === null);
}
{
  const rejecting = () => Promise.reject(new Error("simulated rejection"));
  const result = await decideFromClassifier("ask about renewals", CANDIDATES, rejecting);
  ok("a REJECTING (not throwing) classifier call degrades the same way", result === null);
}
{
  const real = async (question, candidates) => ({ content: `given "${question}", I'd say ${candidates[1]}` });
  const result = await decideFromClassifier("some question", CANDIDATES, real);
  ok(
    "a successful call flows through extractDepartmentLabel correctly, with the real question and candidates passed through",
    result === "sales",
    `result=${result}`,
  );
}

console.log("");

// ---------------------------------------------------------------------------
// Section 4 — decideSupervisor: cascade ORDER, proven with call-counting spies
// ---------------------------------------------------------------------------
section("4. THE CASCADE ORDER — a resolved earlier step is never second-guessed by a later one");

{
  let classifierCalls = 0;
  const spy = async () => {
    classifierCalls++;
    return { content: "web" }; // would resolve differently if it ran
  };
  const decision = await decideSupervisor(MAINTENANCE_ONLY, {
    question: "ask sales about this", // would ALSO match a rule for a different department
    channel: { boundAgentKey: "mira", boundAgentDepartmentKey: "maintenance" },
    rules: [{ departmentKey: "sales", keywords: ["sales"] }],
    classify: { candidates: CANDIDATES, call: spy },
  });
  ok(
    "channel binding wins over a rule AND a classifier that would both propose something else — neither is even run",
    decision.verdict === "decided" && decision.method === "channel_binding" && decision.departmentKey === "maintenance" && classifierCalls === 0,
    JSON.stringify(decision),
  );
}
{
  let classifierCalls = 0;
  const spy = async () => {
    classifierCalls++;
    return { content: "web" };
  };
  const decision = await decideSupervisor(MAINTENANCE_ONLY, {
    question: "please ask sales about this quote",
    channel: { boundAgentKey: null, boundAgentDepartmentKey: null }, // routing door
    rules: [{ departmentKey: "sales", keywords: ["sales"] }],
    classify: { candidates: CANDIDATES, call: spy },
  });
  ok(
    "no binding, a rule matches: the rule wins over the classifier, which is never invoked",
    decision.verdict === "refused" && decision.method === "rule" && decision.departmentKey === "sales" && classifierCalls === 0,
    JSON.stringify(decision),
  );
}
{
  const decision = await decideSupervisor(MAINTENANCE_ONLY, {
    question: "something about domain renewals",
    channel: { boundAgentKey: null, boundAgentDepartmentKey: null },
    rules: [{ departmentKey: "sales", keywords: ["quota", "pipeline"] }], // does not match
    classify: { candidates: ["maintenance", "sales"], call: async () => ({ content: "maintenance" }) },
  });
  ok(
    "no binding, no rule match: the classifier runs and resolves",
    decision.verdict === "decided" && decision.method === "classifier" && decision.departmentKey === "maintenance",
    JSON.stringify(decision),
  );
}
{
  const decision = await decideSupervisor(MAINTENANCE_ONLY, {
    question: "an unresolvable question",
    channel: { boundAgentKey: null, boundAgentDepartmentKey: null },
    rules: [],
    // no classify supplied at all
  });
  ok(
    "no binding, no rules, no classifier supplied: undecided — never a silent default",
    decision.verdict === "undecided" && decision.method === undefined && decision.departmentKey === undefined,
    JSON.stringify(decision),
  );
}
{
  const decision = await decideSupervisor(MAINTENANCE_ONLY, {
    question: "an unresolvable question",
    channel: { boundAgentKey: null, boundAgentDepartmentKey: null },
    rules: [],
    classify: { candidates: ["maintenance", "sales"], call: async () => ({ content: "I really don't know" }) },
  });
  ok(
    "no binding, no rules, classifier runs but names nothing recognisable: undecided, not a guess",
    decision.verdict === "undecided",
    JSON.stringify(decision),
  );
}

console.log("");

// ---------------------------------------------------------------------------
// Section 5 — THE REACHABILITY COMPOSITION the item explicitly asks for
// ---------------------------------------------------------------------------
section("5. REACHABILITY COMPOSITION — an unreachable proposal is refused, never returned as a decision, and never falls through");

{
  // Channel is bound to 'web'; this asker can reach only 'maintenance'.
  const decision = await decideSupervisor(MAINTENANCE_ONLY, {
    question: "anything",
    channel: { boundAgentKey: "web-agent", boundAgentDepartmentKey: "web" },
  });
  ok(
    "a channel-bound department this asker cannot reach: refused, department_not_permitted, names 'web'",
    decision.verdict === "refused" &&
      decision.method === "channel_binding" &&
      decision.departmentKey === "web" &&
      decision.refusalReason === "department_not_permitted" &&
      decision.refusalMessage?.includes("web"),
    JSON.stringify(decision),
  );
}
{
  // THE NO-FALLBACK PROPERTY: the bound department ('web') is unreachable,
  // but a RULE in the same call would resolve to 'maintenance', which IS
  // reachable. The cascade must still refuse at step 1 — never silently
  // reroute to a different, reachable department for the same question.
  let ruleWouldHaveMatched = false;
  const decision = await decideSupervisor(MAINTENANCE_ONLY, {
    question: "a maintenance question",
    channel: { boundAgentKey: "web-agent", boundAgentDepartmentKey: "web" },
    rules: [{ departmentKey: "maintenance", keywords: ["maintenance"] }],
  });
  ruleWouldHaveMatched = decideFromRules("a maintenance question", [{ departmentKey: "maintenance", keywords: ["maintenance"] }]) === "maintenance";
  ok(
    "control: the rule really would have matched 'maintenance' if the cascade had fallen through to it",
    ruleWouldHaveMatched,
  );
  ok(
    "…and yet decideSupervisor refuses at channel_binding rather than silently trying the rule and succeeding on a DIFFERENT department — asking the wrong department's agent a question because the right one is unreachable would be its own correctness bug",
    decision.verdict === "refused" && decision.method === "channel_binding" && decision.departmentKey === "web",
    JSON.stringify(decision),
  );
}
{
  // Rule proposes an unreachable department; classifier (if it ran) would
  // propose a reachable one. Must still refuse, never fall through to step 3.
  let classifierCalls = 0;
  const decision = await decideSupervisor(MAINTENANCE_ONLY, {
    question: "ask web team about the redesign",
    channel: { boundAgentKey: null, boundAgentDepartmentKey: null },
    rules: [{ departmentKey: "web", keywords: ["web team"] }],
    classify: {
      candidates: ["maintenance", "web"],
      call: async () => {
        classifierCalls++;
        return { content: "maintenance" };
      },
    },
  });
  ok(
    "a rule proposing an unreachable department is refused, and the classifier is NEVER invoked as a fallback",
    decision.verdict === "refused" && decision.method === "rule" && decision.departmentKey === "web" && classifierCalls === 0,
    JSON.stringify(decision),
  );
}
{
  // The classifier itself proposing an unreachable department.
  const decision = await decideSupervisor(MAINTENANCE_ONLY, {
    question: "something ambiguous",
    channel: { boundAgentKey: null, boundAgentDepartmentKey: null },
    rules: [],
    classify: { candidates: ["maintenance", "web"], call: async () => ({ content: "web" }) },
  });
  ok(
    "a classifier proposing an unreachable department: refused, department_not_permitted, names 'web'",
    decision.verdict === "refused" && decision.method === "classifier" && decision.departmentKey === "web" && decision.refusalReason === "department_not_permitted",
    JSON.stringify(decision),
  );
}
{
  // INVERTED identity — proves the check reads the actual capability set
  // rather than favouring either literal department name, matching
  // fanout.mjs's own inversion check.
  const decision = await decideSupervisor(WEB_ONLY, {
    question: "anything",
    channel: { boundAgentKey: "mira", boundAgentDepartmentKey: "maintenance" },
  });
  ok(
    "INVERTED: a WEB_ONLY identity is refused the identical maintenance-bound channel a MAINTENANCE_ONLY identity would be granted",
    decision.verdict === "refused" && decision.refusalReason === "department_not_permitted",
    JSON.stringify(decision),
  );
}
{
  const decision = await decideSupervisor(NOT_ALLOWED, {
    question: "anything",
    channel: { boundAgentKey: "mira", boundAgentDepartmentKey: "maintenance" },
    rules: [{ departmentKey: "maintenance", keywords: ["anything"] }],
    classify: { candidates: ["maintenance"], call: async () => ({ content: "maintenance" }) },
  });
  ok(
    "identity.allowed=false refuses BEFORE any step runs at all, reason='identity_not_allowed' — a broader fact than department_not_permitted",
    decision.verdict === "refused" && decision.refusalReason === "identity_not_allowed" && decision.method === undefined,
    JSON.stringify(decision),
  );
}

console.log(`\n(in-memory sections complete)\n`);

// ---------------------------------------------------------------------------
// Section 6 — THE LIVE HALF: real channels, real assistants, a real employee
// ---------------------------------------------------------------------------
section("6. THE LIVE DATABASE — decideFromChannelBinding against every real channel, decideSupervisor against a real identity");

const env = loadEnvLocal();
const hasCredentials = Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);

if (!hasCredentials) {
  console.log("  SKIPPED — no Supabase credentials in this environment (expected in CI).");
  console.log("  Nothing below was checked. This run says nothing about the live schema,");
  console.log("  and reporting it as a pass would be the vacuous corroboration CP8 names.");
} else {
  const sb = v2Client(env);

  // Re-verify the live facts this file's own header and supervisor.ts's own
  // header both claim, rather than trusting either — the same discipline
  // every probe/eval in this family applies to its own opening paragraph.
  const { data: depts, error: deptsErr } = await sb.from("departments").select("key,status");
  if (deptsErr) throw new Error(`departments: ${deptsErr.message}`);
  ok(
    "exactly one ACTIVE department exists today ('maintenance') — re-verified, not assumed",
    depts.length === 1 && depts[0].key === "maintenance" && depts[0].status === "active",
    JSON.stringify(depts),
  );

  const { data: assistants, error: asstErr } = await sb.from("assistants").select("key,department_key,status");
  if (asstErr) throw new Error(`assistants: ${asstErr.message}`);
  ok(
    // 16.F.9 (2026-08-25) split mira into eight — re-measured rather than
    // assumed, per this line's own rule. Still exactly one DEPARTMENT (16.F.5
    // has not shipped), which is what this eval's own routing logic cares
    // about — every one of the eight is owned by 'maintenance'.
    "eight real agents exist today, all owned by the one real department ('maintenance')",
    assistants.length === 8 &&
      assistants.every((a) => a.department_key === "maintenance") &&
      assistants.some((a) => a.key === "mira"),
    JSON.stringify(assistants),
  );
  const agentDepartment = new Map(assistants.map((a) => [a.key, a.department_key]));

  const { data: channels, error: chErr } = await sb.from("channels").select("key,kind,assistant_key,status");
  if (chErr) throw new Error(`channels: ${chErr.message}`);
  const routingChannels = (channels ?? []).filter((c) => c.assistant_key === null);
  // 16.F.17 (2026-08-26) deliberately flipped mira-lark to routing, so this
  // reports the live split rather than asserting zero -- 0147's own
  // self-check is about the AGENT-routing column existing at all and stays
  // true regardless; DEPARTMENT-routing (this file's own scope) is still
  // unwired, which the checks below prove directly rather than inferring
  // from a channel count.
  ok(
    "at least one real channel row exists to check the next assertion against",
    (channels ?? []).length > 0,
    `${(channels ?? []).length} channel(s) total, ${routingChannels.length} agent-routing`,
  );

  if ((channels ?? []).length === 0) {
    notExercised.push("decideFromChannelBinding against real channel rows — no channels found");
  } else {
    let allCorrect = true;
    const details = [];
    for (const c of channels) {
      const boundAgentDepartmentKey = c.assistant_key ? agentDepartment.get(c.assistant_key) ?? null : null;
      const decided = decideFromChannelBinding({ boundAgentKey: c.assistant_key, boundAgentDepartmentKey });
      const expected = c.assistant_key ? boundAgentDepartmentKey : null;
      if (decided !== expected) allCorrect = false;
      details.push(`${c.key}: assistant_key=${c.assistant_key} → decided=${decided} (expected ${expected})`);
    }
    ok(
      `decideFromChannelBinding is correct for all ${channels.length} REAL channel(s), reproducing assistants.department_key exactly`,
      allCorrect,
      details.join(" | "),
    );
  }

  // A real, active, non-suspended employee — any will do; this proves the
  // end-to-end wiring (real identity → decideSupervisor → correct decision),
  // not a claim about a specific person.
  const { data: candidates, error: candErr } = await sb
    .from("employees")
    .select("id, email, role_key")
    .eq("active", true)
    .neq("role_key", "suspended")
    .limit(1);
  if (candErr) throw new Error(`employees: ${candErr.message}`);
  const person = candidates?.[0];

  if (!person) {
    notExercised.push("decideSupervisor end-to-end against a real identity — no active, non-suspended employee found");
  } else {
    const { data: ctx, error: ctxErr } = await sb.rpc("resolve_access_context", {
      p_lark_open_id: null,
      p_email: person.email,
      p_assistant_key: null,
      p_channel_key: null,
    });
    if (ctxErr) throw new Error(`resolve_access_context: ${ctxErr.message}`);
    const identityLive = resolveIdentityFromContext(ctx ?? {}, { assistantKey: null });
    ok(`resolved a real identity for ${person.email} (role=${person.role_key})`, Boolean(identityLive.employee), JSON.stringify({ allowed: identityLive.allowed, caps: [...identityLive.capabilities] }));

    const larkChannel = (channels ?? []).find((c) => c.key === "mira-lark");
    if (!larkChannel) {
      notExercised.push("decideSupervisor against the real mira-lark channel — channel row not found");
    } else {
      const securityLive = buildSecurityContext({
        identity: identityLive,
        resolvedTools: undefined,
        channelKey: larkChannel.key,
        agentKey: larkChannel.assistant_key,
        departmentKey: larkChannel.assistant_key ? agentDepartment.get(larkChannel.assistant_key) ?? null : null,
        origin: "evals/supervisor live",
      });
      const decision = await decideSupervisor(securityLive, {
        question: "when does abc.com expire", // irrelevant when channel binding resolves before this is ever read
        channel: {
          boundAgentKey: larkChannel.assistant_key,
          boundAgentDepartmentKey: larkChannel.assistant_key ? agentDepartment.get(larkChannel.assistant_key) ?? null : null,
        },
      });
      // 16.F.17 (2026-08-26) deliberately flipped mira-lark to AGENT routing
      // — a decision this file does not make and does not need to reproduce.
      // What it still owns is DEPARTMENT routing, one altitude up, and that IS
      // affected: mira-lark's `boundAgentKey` is null now, so `channel`
      // carries `{boundAgentKey: null, ...}` and decideSupervisor's own step 1
      // correctly does not resolve via channel_binding any more.
      //
      // MEASURED RATHER THAN ASSUMED, and the first version of this fix
      // assumed wrong: with exactly one active department, `decideSupervisor`
      // does NOT fall back to it the way `decideAgent` falls back to a
      // roster's declared default agent — there is no equivalent "declared
      // default department" input here, so a channel with no binding and a
      // department-ambiguous question genuinely comes back `undecided`. That
      // is the honest, correct outcome (refuse rather than guess, the same
      // discipline `decideAgent` applies one level down), not a regression —
      // whatever calls this live (nothing does yet) owns deciding what
      // 'undecided' means for a single-department system, the same way
      // 16.F.17 left routed-agent fallback to `resolveAgentForDoor`, not to
      // `decideAgent` itself.
      const expectBinding = larkChannel.assistant_key !== null;
      ok(
        expectBinding
          ? `decideSupervisor resolves the REAL mira-lark channel to 'maintenance' via channel_binding, while it is bound`
          : `decideSupervisor correctly comes back UNDECIDED for the REAL mira-lark channel now that it routes — no binding to read, no rule or classifier resolves this question, and there is no single-department fallback to silently apply`,
        expectBinding
          ? decision.verdict === "decided" && decision.method === "channel_binding" && decision.departmentKey === "maintenance"
          : decision.verdict === "undecided" && decision.departmentKey == null,
        JSON.stringify({ ...decision, larkBoundAgentKey: larkChannel.assistant_key }),
      );
    }
  }

  notExercised.push(
    "a LIVE refusal (verdict='refused', department_not_permitted) against a real employee — department.maintenance is granted to every role except suspended (0129), and a suspended person already fails identity.allowed before the department gate runs, so no real employee today can produce this outcome; proven only against the constructed MAINTENANCE_ONLY/WEB_ONLY identities in sections 4-5 above, the same limit department-gate-probe.mjs's own header names for the RPC this composes with",
  );
  notExercised.push(
    "decideFromRules / decideFromClassifier against a REAL routing channel or REAL second department — neither exists yet (16.F.5, or a routing channel actually being created); proven only against constructed fixtures in sections 2-3 above",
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
