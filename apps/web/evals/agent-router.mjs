#!/usr/bin/env node
/**
 * §16.F.15 — agent-within-department routing: channel binding → rules → cheap
 * classifier, composed with BOTH reachability gates.
 *
 *   node evals/agent-router.mjs
 *
 * Proves:
 *
 *   1. decideAgentFromChannelBinding — in memory, exhaustive branches.
 *   2. decideAgentFromRules / matchAgentRules — the anchored, high-precision
 *      shapes, the ambiguity refusal, the two disqualifier decisions that each
 *      catch a REAL question from this system's own history, and the roster
 *      filter that makes a rule naming an absent agent inert rather than wrong.
 *   3. extractAgentLabel IS extractDepartmentLabel — asserted by reference, so
 *      a future copy-paste fails here instead of drifting.
 *   4. The cascade ORDER, with call-counting spies.
 *   5. THE REACHABILITY COMPOSITION — an unreachable agent is REFUSED, the
 *      cascade never falls through to a different step, and the fallback is
 *      ONLY EVER the department's declared default, never a reachable
 *      specialist that happened to match the same question.
 *   6. THE LIVE HALF — the real 8-agent roster, a real employee's reach through
 *      the REAL `employee_reaches_assistant()` (0108), real tool-set
 *      differentiation through the REAL `assistant_permitted_tools()` (0117), a
 *      real SUSPENDED person refused every agent, every real channel still
 *      resolving to `mira` (nothing wired, asserted rather than promised), and
 *      a sweep of EVERY real human question ever asked through the rules.
 *
 * ── THE HONEST LIMIT, STATED FIRST ──────────────────────────────────────────
 *
 * **NO REAL PERSON IS REFUSED ANY SPECIALIST TODAY.** Measured live: the only
 * roles any active employee holds are `staff` (112), `maintenance` (8),
 * `super_admin` (1) and `suspended` (5) — and 0152 grants all seven specialists
 * to the first three on each role's own description, while a suspended person
 * fails `security.allowed` before the agent gate is ever consulted. The roles
 * that ARE refused some of them (`viewer`, `support`, `sales`,
 * `project_manager`, `digital_marketing`) are real rows with real grants and
 * zero people on them. This file proves the refusal against CONSTRUCTED
 * identities and reports that; `npm run agent-router:probe` proves the same
 * refusal through the REAL RPC against an employee constructed on a REAL role
 * inside a rolled-back transaction — the technique `agent-registry-probe.mjs`
 * §6c established for exactly this gap. Reported as NOT EXERCISED here rather
 * than skipped silently.
 */
import { loadEnvLocal, v2Client } from "../scripts/corpus-measure.mjs";

const {
  decideAgentFromChannelBinding,
  decideAgentFromRules,
  matchAgentRules,
  decideAgentFromClassifier,
  extractAgentLabel,
  decideAgent,
} = await import("../lib/brain/agent-router.ts");
const { extractDepartmentLabel } = await import("../lib/brain/supervisor.ts");
// resolveIdentityFromContext, NOT resolveIdentity — the
// resolveIdentity()/refreshSettings() crash trap ROADMAP.md's struck 16.F.8
// entry documents in full.
const { resolveIdentityFromContext } = await import("../lib/brain/access.ts");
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

console.log("\n16.F.15 — AGENT-WITHIN-DEPARTMENT ROUTING: BINDING → RULES → CLASSIFIER\n");

/** The real seven plus mira, as `decideAgent` wants them. */
const SEVEN = ["records", "tickets", "renewals", "hosting", "domains", "ssl", "troubleshooting"];
const ROSTER = [
  { key: "mira", departmentKey: "maintenance", isDefault: true },
  ...SEVEN.map((key) => ({ key, departmentKey: "maintenance" })),
];

function identity(overrides) {
  return {
    employee: {
      id: "00000000-0000-0000-0000-0000000000f1",
      full_name: "Probe Person",
      email: "probe@example.com",
      role_key: "staff",
      is_super_admin: false,
    },
    capabilities: new Set(["client.records", "department.maintenance"]),
    isServiceCaller: false,
    allowed: true,
    ...overrides,
  };
}

/** Through the REAL gateway builder — fanout.mjs's and supervisor.mjs's own rule: a hand-rolled literal only proves it was duck-shaped. */
function context(overrides) {
  return buildSecurityContext({
    identity: identity(overrides),
    resolvedTools: new Set(["find_client", "client_360"]),
    channelKey: "mira-api",
    agentKey: "mira",
    departmentKey: "maintenance",
    origin: "evals/agent-router",
  });
}

const MAINTENANCE = context({});
const NO_DEPARTMENT = context({ capabilities: new Set(["client.records"]) });
const NOT_ALLOWED = context({ capabilities: new Set(), allowed: false, reason: "suspended" });

/** Reaches everything. */
const reachAll = async () => true;
/** Reaches nothing. */
const reachNone = async () => false;
/** Reaches exactly the named set — the shape a real role grant produces. */
const reachOnly = (...keys) => {
  const set = new Set(keys);
  return async (k) => set.has(k);
};

// ---------------------------------------------------------------------------
section("1. STEP 1 — decideAgentFromChannelBinding, in memory, every branch");
// ---------------------------------------------------------------------------

ok(
  "a bound door names its agent, exactly",
  decideAgentFromChannelBinding({ boundAgentKey: "ssl", boundAgentDepartmentKey: "maintenance" }) === "ssl",
);
ok(
  "a routing door (boundAgentKey null): null — falls through to step 2",
  decideAgentFromChannelBinding({ boundAgentKey: null, boundAgentDepartmentKey: null }) === null,
);
ok(
  "boundAgentKey set, department missing (should not happen — department_key is NOT NULL since 0129 — guarded anyway): null, fails closed",
  decideAgentFromChannelBinding({ boundAgentKey: "ssl", boundAgentDepartmentKey: null }) === null,
);
ok(
  "department set, boundAgentKey null (a caller-constructed impossible state): null",
  decideAgentFromChannelBinding({ boundAgentKey: null, boundAgentDepartmentKey: "maintenance" }) === null,
);

// ---------------------------------------------------------------------------
section("2. STEP 2 — the rules: real shapes, real ambiguity, real disqualifiers");
// ---------------------------------------------------------------------------

const rule = (q) => decideAgentFromRules("maintenance", q, ROSTER);

// Each of these is a VERBATIM question from ai_conversations (source='human').
for (const [q, expected] of [
  ["when does momentum.asia hosting expire?", "hosting"],
  ["when is snm hosting expiring?", "hosting"],
  ["tell which which hosting expiring today ?", "hosting"],
  ["what is the expiry of verzdesign.com domain?", "domains"],
  ["when does tan wei auto's domain expire?", "domains"],
  ["who is our contact there in tan wei auto's ?", "records"],
  ["do you know the contact person of carecorner ?", "records"],
  ["what services this client has with us - pequimcapital.com.sg", "records"],
  ["why not telling about the recent tickets or all tickets?", "tickets"],
  ["is their maintenance still active?", "renewals"],
  ["do we have any client whose maintenance expering in next 2 days ?", "renewals"],
  ["for beautylanguage.com - what is their contract value, and how many service credit hours remain?", "renewals"],
  ["in two sentences, what does verz's sop say about clearing a cloudflare cache?", "troubleshooting"],
  ["what is verz's process for a cloudflare cache purge?", "troubleshooting"],
]) {
  ok(`REAL question routes to \`${expected}\``, rule(q) === expected, `"${q.slice(0, 62)}" → ${rule(q)}`);
}

ok("an SSL-shaped question routes to `ssl`", rule("when does the ssl certificate for abc.com expire?") === "ssl");

console.log("");
console.log("  AMBIGUITY — two remits named means none is chosen (16.A.6.2's own rule)");
for (const [q, both] of [
  ["when is snm hosting and maintenance expiring?", ["hosting", "renewals"]],
  ["do you see any domain or hosting records that expired in the year 2024 or earlier?", ["domains", "hosting"]],
  ["tell me about sree narayana mission's hosting and ssl, and anything i should know before calling them.", ["ssl", "hosting"]],
  ["what services snm has with us along with their expiry dates and any recent support tickets?", ["tickets", "records"]],
]) {
  const hits = matchAgentRules("maintenance", q, ROSTER);
  ok(
    `REAL compound question names ${both.join(" + ")} and therefore routes to NEITHER`,
    rule(q) === null && hits.length === 2 && both.every((b) => hits.includes(b)),
    `hits=[${hits.join(",")}]`,
  );
}

console.log("");
console.log("  THE DISQUALIFIER — a who-at-Verz question belongs to no specialist");
{
  // The sharp one: without INTERNAL_ROUTING_RE this routes to `domains` on the
  // bare word "domain", confidently and wrongly. Proven by showing the marker
  // really does fire on the same text once the who-shape is removed.
  const real = "who i can contact for domain renewal ?";
  ok(
    "REAL question 'who i can contact for domain renewal ?' routes NOWHERE — an escalation question, answered from escalation_routes",
    rule(real) === null && matchAgentRules("maintenance", real, ROSTER).length === 0,
  );
  ok(
    "…and the control proves the disqualifier is what did it: the same words without the who-shape DO match `domains`",
    rule("when is the domain renewal for abc.com ?") === "domains",
  );
}
ok(
  "REAL question 'who handles maintenance renewals ?' routes NOWHERE, not to `renewals`",
  rule("who handles maintenance renewals ?") === null,
);
ok(
  "…but a CLIENT-contact question is NOT disqualified — 'who is our contact' must still reach `records`",
  rule("who is our contact there in tan wei auto's ?") === "records",
);
ok(
  "'contact person of pactrims.org?' is not disqualified either",
  rule("contact person of [pactrims.org](http://pactrims.org/)?") === "records",
);

console.log("");
console.log("  REJECTED MARKERS — each was considered and dropped because a REAL question proves it wrong");
ok(
  "`https` is NOT an ssl marker: the real follow-up 'websiet name is https://www.carecorner.org.sg/' routes nowhere",
  rule("websiet name is https://www.carecorner.org.sg/") === null,
);
ok(
  "`server` is NOT a hosting marker: 'i am getting a 500 server error' is not routed to hosting",
  rule("i am getting a 500 server error") !== "hosting",
);
ok(
  "the verb 'expire' is a marker for NO agent — an expiry question naming no line type routes nowhere",
  rule("good ! can help to check the expiry date of snm") === null,
);

console.log("");
console.log("  ROSTER FILTERING and edges");
ok(
  "a rule naming an agent this department's roster does NOT hold is inert, never returned",
  decideAgentFromRules("maintenance", "when does the ssl certificate expire?", [
    { key: "mira", departmentKey: "maintenance", isDefault: true },
    { key: "hosting", departmentKey: "maintenance" },
  ]) === null,
);
ok(
  "an agent belonging to ANOTHER department in the roster is ignored, not matched",
  decideAgentFromRules("maintenance", "when does the ssl certificate expire?", [
    { key: "ssl", departmentKey: "web" },
  ]) === null,
);
ok("a department with no rule table at all skips step 2", decideAgentFromRules("web", "ssl certificate", ROSTER) === null);
ok("a blank question matches nothing", rule("   ") === null);
ok("WORD-BOUNDARY, not substring — 'certain' must not fire the `cert` marker", rule("are you certain about that") === null);
ok("small talk names no shape", rule("who are you?") === null && rule("ping") === null);

// ---------------------------------------------------------------------------
section("3. STEP 3 — the classifier parser is the SAME function, not a copy");
// ---------------------------------------------------------------------------

ok(
  "extractAgentLabel IS extractDepartmentLabel — the same function object, asserted by reference so a future copy-paste fails here",
  extractAgentLabel === extractDepartmentLabel,
);
ok(
  "CONTENT BEATS REASONING carries over unchanged at this altitude",
  extractAgentLabel("ssl", "this could be a hosting question", SEVEN) === "ssl",
);
ok(
  "LAST MENTION WINS carries over unchanged",
  extractAgentLabel("might be hosting, but really it is domains", undefined, SEVEN) === "domains",
);
ok(
  "an agent NOT in the candidate list is never returned, even verbatim",
  extractAgentLabel("this is definitely billing", undefined, SEVEN) === null,
);
{
  let calls = 0;
  const spy = async () => { calls++; return { content: "ssl" }; };
  const blank = await decideAgentFromClassifier("   ", SEVEN, spy);
  ok("a blank question short-circuits BEFORE the classifier is called", blank === null && calls === 0, `calls=${calls}`);
  const none = await decideAgentFromClassifier("a real question", [], spy);
  ok("an empty candidate list short-circuits BEFORE the classifier is called", none === null && calls === 0, `calls=${calls}`);
}
{
  const throwing = async () => { throw new Error("simulated: cheap-tier provider unavailable"); };
  ok("a THROWING classifier degrades to null, never a guessed agent", (await decideAgentFromClassifier("q", SEVEN, throwing)) === null);
  const rejecting = () => Promise.reject(new Error("simulated rejection"));
  ok("a REJECTING classifier degrades the same way", (await decideAgentFromClassifier("q", SEVEN, rejecting)) === null);
}

// ---------------------------------------------------------------------------
section("4. THE CASCADE ORDER — an earlier resolved step is never second-guessed");
// ---------------------------------------------------------------------------

{
  let calls = 0;
  const spy = async () => { calls++; return { content: "ssl" }; };
  const d = await decideAgent(MAINTENANCE, {
    departmentKey: "maintenance",
    question: "when does the ssl certificate expire?", // would ALSO match a rule
    channel: { boundAgentKey: "mira", boundAgentDepartmentKey: "maintenance" },
    roster: ROSTER,
    reaches: reachAll,
    classify: { call: spy },
  });
  ok(
    "channel binding wins over a rule AND a classifier that would both name `ssl` — neither is run",
    d.verdict === "decided" && d.method === "channel_binding" && d.agentKey === "mira" && calls === 0,
    JSON.stringify(d),
  );
}
{
  let calls = 0;
  const spy = async () => { calls++; return { content: "records" }; };
  const d = await decideAgent(MAINTENANCE, {
    departmentKey: "maintenance",
    question: "when does the ssl certificate for abc.com expire?",
    channel: { boundAgentKey: null, boundAgentDepartmentKey: null },
    roster: ROSTER,
    reaches: reachAll,
    classify: { call: spy },
  });
  ok(
    "no binding, a rule matches: the rule wins and the classifier is never invoked",
    d.verdict === "decided" && d.method === "rule" && d.agentKey === "ssl" && calls === 0,
    JSON.stringify(d),
  );
}
{
  const d = await decideAgent(MAINTENANCE, {
    departmentKey: "maintenance",
    question: "tell me everything about pequimcapital.com.sg", // a REAL question no rule matches
    channel: { boundAgentKey: null, boundAgentDepartmentKey: null },
    roster: ROSTER,
    reaches: reachAll,
    classify: { call: async () => ({ content: "records" }) },
  });
  ok(
    "no binding, no rule: the classifier runs and resolves, candidates defaulting to the department's own roster",
    d.verdict === "decided" && d.method === "classifier" && d.agentKey === "records",
    JSON.stringify(d),
  );
}
{
  const d = await decideAgent(MAINTENANCE, {
    departmentKey: "maintenance",
    question: "tell me about snm",
    channel: { boundAgentKey: null, boundAgentDepartmentKey: null },
    roster: ROSTER,
    reaches: reachAll,
  });
  ok(
    "no binding, no rule, no classifier supplied: UNDECIDED with the default named as the fallback — never a silent pick",
    d.verdict === "undecided" && d.agentKey === undefined && d.fallbackAgentKey === "mira",
    JSON.stringify(d),
  );
}
{
  const d = await decideAgent(MAINTENANCE, {
    departmentKey: "maintenance",
    question: "tell me about snm",
    channel: { boundAgentKey: null, boundAgentDepartmentKey: null },
    roster: ROSTER,
    reaches: reachAll,
    classify: { call: async () => ({ content: "I really don't know" }) },
  });
  ok("a classifier naming nothing recognisable: undecided, not a guess", d.verdict === "undecided", JSON.stringify(d));
}
{
  const d = await decideAgent(MAINTENANCE, {
    departmentKey: "maintenance",
    question: "anything",
    channel: { boundAgentKey: null, boundAgentDepartmentKey: null },
    roster: ROSTER,
    reaches: reachAll,
    // A caller-supplied candidate list naming an agent outside this department.
    classify: { candidates: ["billing"], call: async () => ({ content: "billing" }) },
  });
  ok(
    "a classifier answer outside this DEPARTMENT is discarded even when the caller put it in the candidate list — the vocabulary is closed where it is USED, not only where it is built",
    d.verdict === "undecided",
    JSON.stringify(d),
  );
}

// ---------------------------------------------------------------------------
section("5. REACHABILITY — refused, never rerouted; the fallback is ONLY the default");
// ---------------------------------------------------------------------------

{
  const d = await decideAgent(MAINTENANCE, {
    departmentKey: "maintenance",
    question: "when does the ssl certificate for abc.com expire?",
    channel: { boundAgentKey: null, boundAgentDepartmentKey: null },
    roster: ROSTER,
    reaches: reachOnly("mira", "hosting", "records"), // the shape a real `digital_marketing`-style grant produces
  });
  ok(
    "a rule naming an unreachable agent is REFUSED, agent_not_permitted, and `agentKey` names the REFUSED agent — never a substitute",
    d.verdict === "refused" && d.method === "rule" && d.agentKey === "ssl" && d.refusalReason === "agent_not_permitted",
    JSON.stringify(d),
  );
  ok(
    "…and the fallback offered is the DEFAULT (`mira`), not `hosting` or `records`, both of which this asker CAN reach",
    d.fallbackAgentKey === "mira",
    `fallbackAgentKey=${d.fallbackAgentKey}`,
  );
}
{
  // THE NO-REROUTE PROPERTY, at its sharpest. The door names an unreachable
  // `ssl`; a RULE in the same call would resolve to `records`, which IS
  // reachable. It must still refuse at step 1.
  const q = "who is our contact there in tan wei auto's ?";
  const wouldHaveMatched = decideAgentFromRules("maintenance", q, ROSTER);
  ok("control: the rule really would have matched `records` had the cascade fallen through", wouldHaveMatched === "records");
  const d = await decideAgent(MAINTENANCE, {
    departmentKey: "maintenance",
    question: q,
    channel: { boundAgentKey: "ssl", boundAgentDepartmentKey: "maintenance" },
    roster: ROSTER,
    reaches: reachOnly("mira", "records"),
  });
  ok(
    "…and yet decideAgent refuses at channel_binding rather than silently answering out of a DIFFERENT, reachable specialist's prompt and tool set",
    d.verdict === "refused" && d.method === "channel_binding" && d.agentKey === "ssl" && d.fallbackAgentKey === "mira",
    JSON.stringify(d),
  );
}
{
  let calls = 0;
  const d = await decideAgent(MAINTENANCE, {
    departmentKey: "maintenance",
    question: "when does the ssl certificate expire?",
    channel: { boundAgentKey: null, boundAgentDepartmentKey: null },
    roster: ROSTER,
    reaches: reachOnly("mira", "records"),
    classify: { call: async () => { calls++; return { content: "records" }; } },
  });
  ok(
    "a refused RULE does not fall through to the classifier as a second chance — it is never invoked",
    d.verdict === "refused" && d.method === "rule" && d.agentKey === "ssl" && calls === 0,
    `classifierCalls=${calls}`,
  );
}
{
  const d = await decideAgent(MAINTENANCE, {
    departmentKey: "maintenance",
    question: "anything",
    channel: { boundAgentKey: "ssl", boundAgentDepartmentKey: "maintenance" },
    roster: ROSTER,
    reaches: reachNone, // cannot reach the default either
  });
  ok(
    "when even the DEFAULT is unreachable, no fallback is named at all rather than one being invented",
    d.verdict === "refused" && d.fallbackAgentKey === undefined && /No general agent is available/.test(d.refusalMessage ?? ""),
    JSON.stringify(d),
  );
}
{
  const d = await decideAgent(MAINTENANCE, {
    departmentKey: "maintenance",
    question: "anything",
    channel: { boundAgentKey: "ssl", boundAgentDepartmentKey: "maintenance" },
    roster: ROSTER,
    // reaches omitted entirely
  });
  ok(
    "an OMITTED reach check refuses everything — an absent permission check fails CLOSED, the opposite polarity to SecurityContext.capabilities and deliberately so",
    d.verdict === "refused" && d.refusalReason === "agent_not_permitted",
    JSON.stringify(d),
  );
}
{
  const boom = async () => { throw new Error("simulated: employee_reaches_assistant unavailable"); };
  const d = await decideAgent(MAINTENANCE, {
    departmentKey: "maintenance",
    question: "anything",
    channel: { boundAgentKey: "ssl", boundAgentDepartmentKey: "maintenance" },
    roster: ROSTER,
    reaches: boom,
  });
  ok("a THROWING reach check refuses rather than escaping as a rejected promise", d.verdict === "refused" && d.refusalReason === "agent_not_permitted");
}
{
  const d = await decideAgent(MAINTENANCE, {
    departmentKey: "maintenance",
    question: "anything",
    channel: { boundAgentKey: "web-agent", boundAgentDepartmentKey: "web" },
    roster: ROSTER,
    reaches: reachAll,
  });
  ok(
    "a door bound to an agent in ANOTHER department is REFUSED (department_mismatch), never ignored in favour of a rule",
    d.verdict === "refused" && d.method === "channel_binding" && d.refusalReason === "department_mismatch",
    JSON.stringify(d),
  );
}
{
  const d = await decideAgent(NO_DEPARTMENT, {
    departmentKey: "maintenance",
    question: "anything",
    channel: { boundAgentKey: "mira", boundAgentDepartmentKey: "maintenance" },
    roster: ROSTER,
    reaches: reachAll,
  });
  ok(
    "LEVEL 1 is re-checked here too: an asker who cannot reach the DEPARTMENT is refused before any agent is considered, even with reachAll",
    d.verdict === "refused" && d.refusalReason === "department_not_permitted" && d.agentKey === undefined,
    JSON.stringify(d),
  );
}
{
  const d = await decideAgent(NOT_ALLOWED, {
    departmentKey: "maintenance",
    question: "anything",
    channel: { boundAgentKey: "mira", boundAgentDepartmentKey: "maintenance" },
    roster: ROSTER,
    reaches: reachAll,
  });
  ok(
    "identity.allowed=false refuses before ANY step, reason='identity_not_allowed' — a broader fact than agent_not_permitted",
    d.verdict === "refused" && d.refusalReason === "identity_not_allowed" && d.method === undefined,
    JSON.stringify(d),
  );
}
{
  const twoDefaults = [
    { key: "mira", departmentKey: "maintenance", isDefault: true },
    { key: "records", departmentKey: "maintenance", isDefault: true },
    { key: "ssl", departmentKey: "maintenance" },
  ];
  const d = await decideAgent(MAINTENANCE, {
    departmentKey: "maintenance",
    question: "when does the ssl certificate expire?",
    channel: { boundAgentKey: null, boundAgentDepartmentKey: null },
    roster: twoDefaults,
    reaches: reachOnly("mira", "records"),
  });
  ok(
    "TWO declared defaults name NO fallback — refusing to guess which generalist a department falls back to, the same rule the specialists get",
    d.verdict === "refused" && d.fallbackAgentKey === undefined,
    JSON.stringify(d),
  );
}
{
  const d = await decideAgent(MAINTENANCE, {
    departmentKey: "maintenance",
    question: "when does the ssl certificate expire?",
    channel: { boundAgentKey: null, boundAgentDepartmentKey: null },
    roster: ROSTER,
    reaches: reachAll,
  });
  ok(
    "a DECIDED verdict carries no fallback — there is nothing to fall back from",
    d.verdict === "decided" && d.fallbackAgentKey === undefined,
    JSON.stringify(d),
  );
}

console.log(`\n(in-memory sections complete)\n`);

// ---------------------------------------------------------------------------
section("6. THE LIVE DATABASE — real roster, real reach, real tool sets, real questions");
// ---------------------------------------------------------------------------

const env = loadEnvLocal();
const hasCredentials = Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);

if (!hasCredentials) {
  console.log("  SKIPPED — no Supabase credentials in this environment (expected in CI).");
  console.log("  Nothing below was checked. Reporting it as a pass would be the vacuous");
  console.log("  corroboration CP8 names.");
} else {
  const sb = v2Client(env);

  const { data: depts, error: dErr } = await sb.from("departments").select("key,status");
  if (dErr) throw new Error(`departments: ${dErr.message}`);
  ok(
    "exactly one ACTIVE department exists ('maintenance') — re-verified, not assumed",
    depts.length === 1 && depts[0].key === "maintenance" && depts[0].status === "active",
    JSON.stringify(depts),
  );

  const { data: agents, error: aErr } = await sb.from("assistants").select("key,department_key,status");
  if (aErr) throw new Error(`assistants: ${aErr.message}`);
  ok(
    "0152 IS APPLIED: eight real agents, all owned by 'maintenance' — this is the change since 16.F.9's own header was written",
    agents.length === 8 && agents.every((a) => a.department_key === "maintenance") && SEVEN.every((k) => agents.some((a) => a.key === k)),
    `${agents.length} agents: ${agents.map((a) => a.key).join(" ")}`,
  );

  // THE LIVE ROSTER — built from the real rows, not from this file's fixture.
  const liveRoster = agents.map((a) => ({ key: a.key, departmentKey: a.department_key, isDefault: a.key === "mira" }));

  const { data: channels, error: cErr } = await sb.from("channels").select("key,kind,assistant_key,status");
  if (cErr) throw new Error(`channels: ${cErr.message}`);
  // 16.F.17 (2026-08-26) deliberately flipped mira-lark to routing, so this
  // file no longer asserts a single hardcoded binding state for every real
  // door — that claim was true for 16.F.15.1's own scope (the decision
  // function existing changes nothing live) and stopped being the right
  // thing to assert the moment a door was meant to change. What stays true
  // regardless of which doors route: exactly three real channel rows exist,
  // reported here rather than promised, and the NEXT check below proves
  // decideAgentFromChannelBinding reproduces every one of them correctly —
  // bound or routing — which is the property this file actually owns.
  ok(
    "exactly three real channel rows exist, whatever each one's current binding",
    channels.length === 3,
    channels.map((c) => `${c.key}→${c.assistant_key ?? "NULL(routes)"}`).join(" "),
  );

  // Every real door, through the real step 1.
  {
    const byKey = new Map(agents.map((a) => [a.key, a.department_key]));
    let allCorrect = true;
    const details = [];
    for (const c of channels) {
      const decided = decideAgentFromChannelBinding({
        boundAgentKey: c.assistant_key,
        boundAgentDepartmentKey: c.assistant_key ? byKey.get(c.assistant_key) ?? null : null,
      });
      if (decided !== c.assistant_key) allCorrect = false;
      details.push(`${c.key}→${decided}`);
    }
    ok(
      `decideAgentFromChannelBinding reproduces channels.assistant_key exactly for all ${channels.length} REAL doors`,
      allCorrect,
      details.join(" "),
    );
  }

  // ── A REAL EMPLOYEE, through the REAL employee_reaches_assistant() ────────
  const { data: people, error: pErr } = await sb
    .from("employees")
    .select("id, full_name, email, role_key")
    .eq("active", true)
    .eq("role_key", "staff")
    .not("email", "is", null)
    .order("full_name")
    .limit(1);
  if (pErr) throw new Error(`employees: ${pErr.message}`);
  const person = people?.[0];

  if (!person) {
    notExercised.push("the live reach composition — no active staff employee with an email was found");
  } else {
    /** THE REAL RPC, injected as the AgentReachCheck the module asks for. */
    const liveReaches = async (agentKey) => {
      const { data, error } = await sb.rpc("employee_reaches_assistant", {
        p_employee_id: person.id,
        p_assistant_key: agentKey,
      });
      if (error) throw new Error(`employee_reaches_assistant(${agentKey}): ${error.message}`);
      return data === true;
    };

    const reachMap = {};
    for (const k of ["mira", ...SEVEN]) reachMap[k] = await liveReaches(k);
    ok(
      `a REAL employee (${person.full_name}, ${person.role_key}) reaches all eight agents through the REAL employee_reaches_assistant() — the role that reaches every specialist`,
      Object.values(reachMap).every((v) => v === true),
      JSON.stringify(reachMap),
    );

    // The end-to-end decision, on a real identity, against the real roster.
    const { data: ctx, error: ctxErr } = await sb.rpc("resolve_access_context", {
      p_lark_open_id: null,
      p_email: person.email,
      p_assistant_key: null,
      p_channel_key: null,
    });
    if (ctxErr) throw new Error(`resolve_access_context: ${ctxErr.message}`);
    const identityLive = resolveIdentityFromContext(ctx ?? {}, { assistantKey: null });
    const securityLive = buildSecurityContext({
      identity: identityLive,
      resolvedTools: undefined,
      channelKey: "mira-lark",
      agentKey: "mira",
      departmentKey: "maintenance",
      origin: "evals/agent-router live",
    });
    ok(
      `resolved a REAL identity for ${person.email}`,
      Boolean(identityLive.employee) && identityLive.allowed,
      JSON.stringify({ allowed: identityLive.allowed, caps: [...identityLive.capabilities].sort() }),
    );

    {
      const d = await decideAgent(securityLive, {
        departmentKey: "maintenance",
        question: "when does the ssl certificate for abc.com expire?",
        channel: { boundAgentKey: null, boundAgentDepartmentKey: null }, // a routing door, constructed — none exists live
        roster: liveRoster,
        reaches: liveReaches,
      });
      ok(
        "END TO END on a REAL identity, REAL roster and the REAL reach RPC: an SSL question resolves to the `ssl` agent via `rule`",
        d.verdict === "decided" && d.method === "rule" && d.agentKey === "ssl",
        JSON.stringify(d),
      );
    }
    {
      const d = await decideAgent(securityLive, {
        departmentKey: "maintenance",
        question: "anything at all",
        channel: { boundAgentKey: "mira", boundAgentDepartmentKey: "maintenance" },
        roster: liveRoster,
        reaches: liveReaches,
      });
      ok(
        "…and the REAL mira-lark binding still resolves to `mira` for that same real person — today's behaviour, unchanged",
        d.verdict === "decided" && d.method === "channel_binding" && d.agentKey === "mira",
        JSON.stringify(d),
      );
    }

    // ── REAL TOOL-SET DIFFERENTIATION, through the REAL resolver ────────────
    const { data: caps } = await sb.rpc("employee_capabilities", { p_employee_id: person.id, p_channel_key: null });
    const capKeys = new Set((caps ?? []).map((c) => c.capability_key));
    const offeredOn = async (agentKey) => {
      const { data, error } = await sb.rpc("assistant_permitted_tools", { p_assistant_key: agentKey });
      if (error) throw new Error(`assistant_permitted_tools(${agentKey}): ${error.message}`);
      return data.filter((t) => capKeys.has(t.capability_key)).map((t) => t.tool_name).sort();
    };
    const onMira = await offeredOn("mira");
    const perAgent = {};
    for (const k of SEVEN) perAgent[k] = await offeredOn(k);
    console.log(`  · ${person.full_name} is offered ${onMira.length} tools on mira; ` +
      SEVEN.map((k) => `${k} ${perAgent[k].length}`).join(", "));
    ok(
      "ROUTING TO A SPECIALIST GENUINELY CHANGES WHAT IT MAY REACH — every one of the seven offers this real person strictly fewer tools than mira, all proper subsets",
      SEVEN.every((k) => perAgent[k].length < onMira.length && perAgent[k].every((t) => onMira.includes(t))),
      SEVEN.map((k) => `${k}=${perAgent[k].length}`).join(" "),
    );
    ok(
      "…and the seven are not seven copies under seven names: their tool sets are not all identical",
      new Set(SEVEN.map((k) => perAgent[k].join("|"))).size > 1,
      `${new Set(SEVEN.map((k) => perAgent[k].join("|"))).size} distinct sets across the seven`,
    );
    ok(
      "the FALLBACK IS WIDER, NOT NARROWER, and this asserts it rather than leaving it to be discovered: mira's set is a strict superset of every specialist's",
      SEVEN.every((k) => perAgent[k].length < onMira.length),
      `mira=${onMira.length}`,
    );
  }

  // ── A REAL SUSPENDED PERSON: a REAL refusal from the REAL RPC ─────────────
  const { data: susp } = await sb
    .from("employees")
    .select("id, full_name")
    .eq("active", true)
    .eq("role_key", "suspended")
    .limit(1);
  if (!susp?.[0]) {
    notExercised.push("a real suspended person refused by the real RPC — no active suspended employee found");
  } else {
    const s = susp[0];
    const reached = [];
    for (const k of ["mira", ...SEVEN]) {
      const { data, error } = await sb.rpc("employee_reaches_assistant", { p_employee_id: s.id, p_assistant_key: k });
      if (error) throw new Error(`employee_reaches_assistant: ${error.message}`);
      if (data === true) reached.push(k);
    }
    ok(
      "a REAL suspended employee is refused ALL EIGHT agents by the REAL employee_reaches_assistant() — a real refusal from a real person, live",
      reached.length === 0,
      `${s.full_name} reaches [${reached.join(",")}]`,
    );

    // ── THE REFUSAL COMPOSITION, DRIVEN BY A REAL `false` ───────────────────
    //
    // WHAT IS REAL HERE, AND WHAT IS NOT, because the distinction is the whole
    // value of this check. The reach function is the REAL
    // `employee_reaches_assistant()` RPC, bound to a REAL employee id, and it
    // really does return false — that is the row above. What is CONSTRUCTED is
    // only the surrounding identity's `allowed`/`capabilities`, and it has to
    // be: a suspended person is refused at `identity_not_allowed` one altitude
    // higher, so the agent gate is never reached for them at all.
    //
    // This is therefore the closest thing to a live agent-gate refusal that is
    // available WITHOUT writing to the database — and it is a real `false` from
    // the real function rather than a stubbed one. The fully-real version needs
    // an employee constructed on a REAL role inside a rolled-back transaction,
    // which is `npm run agent-router:probe`; PostgREST cannot see an
    // uncommitted transaction, which is why that lives in a script and not
    // here. Reported in NOT EXERCISED below either way.
    const liveFalse = async (agentKey) => {
      const { data, error } = await sb.rpc("employee_reaches_assistant", {
        p_employee_id: s.id,
        p_assistant_key: agentKey,
      });
      if (error) throw new Error(`employee_reaches_assistant: ${error.message}`);
      return data === true;
    };
    const constructedAllowed = buildSecurityContext({
      identity: identity({}), // allowed, holds department.maintenance
      resolvedTools: undefined,
      channelKey: "mira-lark",
      agentKey: "mira",
      departmentKey: "maintenance",
      origin: "evals/agent-router live-false",
    });
    const d = await decideAgent(constructedAllowed, {
      departmentKey: "maintenance",
      question: "when does the ssl certificate for abc.com expire?",
      channel: { boundAgentKey: null, boundAgentDepartmentKey: null },
      roster: liveRoster,
      reaches: liveFalse,
    });
    ok(
      "a REAL `false` from the REAL employee_reaches_assistant() drives the cascade to REFUSED — naming the refused agent, reason agent_not_permitted, with NO fallback because the default is refused by that same real function too",
      d.verdict === "refused" &&
        d.method === "rule" &&
        d.agentKey === "ssl" &&
        d.refusalReason === "agent_not_permitted" &&
        d.fallbackAgentKey === undefined,
      JSON.stringify(d),
    );
  }

  // ── THE WHOLE REAL QUESTION HISTORY, SWEPT THROUGH THE RULES ──────────────
  {
    let rowsAll = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await sb.from("ai_conversations").select("question,source").range(from, from + 999);
      if (error) throw new Error(`ai_conversations: ${error.message}`);
      rowsAll = rowsAll.concat(data);
      if (data.length < 1000) break;
    }
    const distinct = new Set(
      rowsAll.filter((r) => r.source === "human").map((r) => (r.question ?? "").trim().replace(/\s+/g, " ").toLowerCase()).filter(Boolean)
    );
    const rosterKeys = new Set(liveRoster.map((a) => a.key));
    const tally = {};
    let outsideRoster = 0;
    let ambiguous = 0;
    for (const q of distinct) {
      const hits = matchAgentRules("maintenance", q, liveRoster);
      if (hits.some((h) => !rosterKeys.has(h))) outsideRoster++;
      if (hits.length > 1) ambiguous++;
      const decided = decideAgentFromRules("maintenance", q, liveRoster);
      const label = decided ?? (hits.length > 1 ? "(ambiguous → generalist)" : "(no shape → generalist)");
      tally[label] = (tally[label] ?? 0) + 1;
    }
    console.log(`  · swept ${distinct.size} distinct REAL human questions:`);
    for (const [k, v] of Object.entries(tally).sort((a, b) => b[1] - a[1])) console.log(`      ${String(v).padStart(3)}  ${k}`);
    ok(
      `no real question in the entire history routes to an agent outside the live roster (${distinct.size} distinct swept)`,
      outsideRoster === 0,
      `outsideRoster=${outsideRoster}`,
    );
    ok(
      "the ambiguity guard actually fires on real traffic rather than being decorative — at least one real question names two remits and is therefore routed to neither",
      ambiguous > 0,
      `${ambiguous} genuinely ambiguous real questions`,
    );
  }

  notExercised.push(
    "a LIVE agent REFUSAL for a real, non-suspended person — no real employee is refused any specialist: the only roles held by active people are staff (112), maintenance (8), super_admin (1) and suspended (5), and 0152 grants all seven to the first three on each role's own description, while a suspended person fails security.allowed before the agent gate runs. What IS proven above is the next best thing and a real one: a real `false` from the REAL employee_reaches_assistant() for a REAL employee drives the real cascade to a real refusal. The fully-real version needs an employee constructed on a REAL role inside a rolled-back transaction — `npm run agent-router:probe`, the technique agent-registry-probe.mjs §6c established",
  );
  notExercised.push(
    "…and that probe COULD NOT RUN in this checkout: the `pg` package is not installed anywhere here, so no direct Postgres connection is reachable and PostgREST cannot see an uncommitted transaction. This is a PRE-EXISTING environment gap, not a defect of this lane — `npm run agent-registry:probe` (16.F.9's own, whose 45 checks are quoted in ROADMAP.md) reports exactly the same NOT EXERCISED against the same tree today. Both probes are correct and wired; both need `pg` present to say anything",
  );
  notExercised.push(
    "steps 2 and 3 dispatched by a REAL live door, from THIS file — this file calls decideAgent/decideFromRules directly, never through resolveDoor/resolveAgentForDoor, so a door-level proof isn't this file's own shape. mira-lark IS a real routing door now (16.F.17, 2026-08-26), and evals/door-routing.mjs proves exactly this — a rule match and a classifier match, both reached through the real resolveAgentForDoor composition, not a hand-dispatched call.",
  );
  notExercised.push(
    "a real cheap-tier classifier call — the model call is injected by design (this module stays raw-Node loadable), and a real implementation belongs with the live-wiring half of 16.F.15",
  );
}

console.log(`\n${pass} passed, ${fail} failed`);
if (notExercised.length) {
  console.log("\nNOT EXERCISED (constructed or in-memory only, never observed live):");
  for (const n of notExercised) console.log(`  · ${n}`);
}
console.log("");

// `process.exitCode`, NEVER `process.exit()` — the Windows/libuv trap this repo
// has already hit with a Supabase keep-alive socket still closing.
process.exitCode = fail === 0 ? 0 : 1;
