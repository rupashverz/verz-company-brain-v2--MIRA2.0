#!/usr/bin/env node
/**
 * §16.F.16 — "Detecting that a question spans two departments, and building the
 * request `fanOut()` is waiting for."
 *
 *   node evals/span-detect.mjs
 *
 * Proves the properties `lib/brain/span-detect.ts`'s own header names:
 *
 *   1. NO FALSE POSITIVES ON REAL QUESTIONS. Every real human question ever
 *      asked of this Brain — read live, and frozen here so CI can run without
 *      credentials — is correctly NOT flagged as spanning departments, under
 *      three separate vocabularies including one built to be hostile.
 *   2. …AND THAT RESULT IS NOT VACUOUS. Under the hostile vocabulary, real
 *      questions DO satisfy requirement R1 (two departments named), and each
 *      one is refused by a NAMED later requirement — reported by name, so a
 *      pass cannot come from an unrelated guard doing the work.
 *   3. A GENUINELY TWO-DEPARTMENT QUESTION IS FLAGGED, and the
 *      `FanoutRequest[]` it produces is consumed by the REAL `fanOut()`,
 *      unmodified — not merely asserted to have the right shape.
 *   4. REACHABILITY COMPOSES CORRECTLY. A detected span naming a department
 *      the asker cannot reach is still NAMED by the detector and becomes a
 *      `verdict: "refused"` part with a message — never silently dropped by
 *      either layer.
 *   5. NO SECOND MATCHER. The position finder in `span-detect.ts` agrees with
 *      `decideFromRules` — the supervisor's own, already-exported matcher —
 *      on every real question, so "does this question name department X" has
 *      one answer, not two.
 *
 * ── THE HONEST LIMIT, STATED FIRST ──────────────────────────────────────────
 *
 * **VERZ HAS ONE REAL DEPARTMENT.** With one entry in the vocabulary,
 * requirement R1 (two distinct departments named) is unsatisfiable, so the
 * detector provably returns `null` for every question in production — which is
 * correct and also proves nothing, because it is true by arithmetic before any
 * guard runs. Reporting that as the headline pass would be exactly the CP8
 * vacuous corroboration this repo has been bitten by. So every discriminating
 * case below runs against a CONSTRUCTED second department ('sales', the pairing
 * named in 16.F.16's own origin: *"Rupash's own question about a
 * Maintenance-plus-Sales task"*), the same discipline `evals/fanout.mjs` used
 * for its invented 'web' department and `cross-department-grant-probe.mjs` used
 * for its constructed unpublished document.
 *
 * A LIVE, non-fixture proof needs 16.F.5 — a second real department — and does
 * not exist. Section 7 re-verifies that fact rather than assuming it.
 */
import { loadEnvLocal, v2Client } from "../scripts/corpus-measure.mjs";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const {
  detectDepartmentSpan,
  departmentReferences,
  findDepartmentMentions,
  spanDisqualifier,
  isModifierUse,
} = await import("../lib/brain/span-detect.ts");
// The supervisor's OWN matcher, imported here for the no-drift check in §6 —
// the same function `span-detect.ts` itself calls for its authoritative R1
// decision. `supervisor.ts` was not modified by 16.F.16; `decideFromRules` has
// been exported since 16.F.4.
const { decideFromRules } = await import("../lib/brain/supervisor.ts");
const { fanOut, isDepartmentReachable } = await import("../lib/brain/fanout.ts");
// 16.F.19 — fanOut/planFanout now take an INJECTED reachability check rather
// than calling isDepartmentReachable directly; see fanout.ts's own header.
// Wording byte-identical to what was hardcoded before the generalization.
const DEPARTMENT_REFUSAL = {
  reason: "department_not_permitted",
  message: (key) =>
    `You are not set up to ask the ${key} department anything at all — your role ` +
    `does not have that standing, so this part was not answered.`,
};
function departmentReachable(security) {
  return isDepartmentReachable.bind(null, security);
}
// Fixtures go through the REAL gateway builder, for the reason
// `evals/fanout.mjs` records against its own first run: a hand-rolled literal
// carrying just the fields the code happens to read passes vacuously, and a
// suite that passes because its fixture is duck-shaped proves only that.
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

console.log("\n16.F.16 — DOES THIS QUESTION SPAN DEPARTMENTS? (conservative by design)\n");

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function context(overrides) {
  return buildSecurityContext({
    identity: {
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
    },
    resolvedTools: new Set(["find_client", "client_360"]),
    channelKey: "mira-api",
    agentKey: "mira",
    departmentKey: "maintenance",
    origin: "evals/span-detect",
  });
}

const BOTH = context({ capabilities: new Set(["client.records", "department.maintenance", "department.sales"]) });
const MAINTENANCE_ONLY = context({ capabilities: new Set(["client.records", "department.maintenance"]) });
const NOT_ALLOWED = context({ capabilities: new Set(), allowed: false });

/** The REAL vocabulary today: one department. R1 is unsatisfiable against it. */
const REAL_VOCABULARY = [{ departmentKey: "maintenance", keywords: ["maintenance"] }];

/** The constructed pair 16.F.16's own origin names. 'sales' does not exist. */
const TWO_DEPARTMENTS = [
  { departmentKey: "maintenance", keywords: ["maintenance"] },
  { departmentKey: "sales", keywords: ["sales"] },
];

/**
 * DELIBERATELY HOSTILE. Built by taking the real corpus's OWN recurring topic
 * words and scattering them across five invented departments, so that ordinary
 * compound questions people actually asked ("when is snm hosting and
 * maintenance expiring?") DO name two departments and must still be refused.
 * This is what makes §3's zero-spans result mean something.
 */
const ADVERSARIAL = [
  { departmentKey: "maintenance", keywords: ["maintenance"] },
  { departmentKey: "infra", keywords: ["hosting", "domain", "ssl", "server"] },
  { departmentKey: "support", keywords: ["ticket", "tickets", "support"] },
  { departmentKey: "finance", keywords: ["price", "cost", "costs", "invoice", "contract value"] },
  { departmentKey: "crm", keywords: ["contact", "contacts"] },
];

/**
 * EVERY DISTINCT REAL HUMAN QUESTION, read from `ai_conversations` where
 * `source = 'human'` on 2026-08-26: **74 rows, 50 distinct after normalising**
 * (trimmed, lower-cased) — the same normalisation `scripts/corpus-measure.mjs`
 * uses and the same population 16.A.6.1 measured its own fast-path shapes
 * against.
 *
 * Frozen here so CI, which has no credentials, still runs the property that
 * matters most. §7 re-reads the live table and re-runs the same check over
 * whatever is there now, so a question asked tomorrow is covered too.
 *
 * NOTE ON THE DENOMINATOR. 16.F.13's "220 of 232 conversations" counts EVERY
 * conversation — machine and eval traffic included — not just the human ones.
 * The two numbers measure different populations and must not be quoted as if
 * they measured the same thing (CLAUDE.md's own standing caution about
 * "7 users, 5 departments" and about `used + bal = man_hours`).
 *
 * The two `�` characters are real: they are stored that way in the
 * database, an em-dash that was already mangled before it ever reached us.
 * Kept verbatim rather than tidied, because the corpus is evidence.
 */
const REAL_HUMAN_QUESTIONS = [
  "when does momentum.asia hosting expire?",
  "ping",
  "who are you ?",
  "when is snm hosting expiring ?",
  "hello mira",
  "who are you mira ?",
  "good ! can help to check the expiry date of snm",
  "when is snm hosting and maintenance expiring?",
  "hi",
  "gate test",
  "who are you?",
  "what is the contract value and price of the maintenance plan for sree narayana mission, and how many service credit hours do they have left?",
  "for client  � what is the price of their maintenance plan and how many service credit hours remain?",
  "for beautylanguage.com � what is their maintenance contract worth, and how many service credit hours do they have left?",
  "for beautylanguage.com - what is their contract value, and how many service credit hours remain?",
  "when does tan wei auto's domain expire?",
  "is their maintenance still active?",
  "tan wei auto's",
  "who is our contact there in tan wei auto's ?",
  "contact person of [pactrims.org](http://pactrims.org/)?",
  "contact person of [omoomo.com.sg](http://www.omoomo.com.sg/)?",
  "what services snm has with us along with their expiry dates and any recent support tickets?",
  "how many wordpress maintenance expiring today? i just need numbers to test your expertise.",
  "what about tomorrow ?",
  "the hosting for undergroundwines.com.sg is set to expire tomorrow, and we currently have not received any response from the client.",
  "do you know the contact person of carecorner ?",
  "websiet name is https://www.carecorner.org.sg/",
  "okay then why you were unable to answer when i first asked \"do you know the contact person of carecorner ?\"",
  "do we have any client whose maintenance expering in next 2 days ?",
  "tell which which hosting expiring today ?",
  "mera wha tis your name",
  "do you know who is the good",
  "tell me about snm",
  "is monwai smart ?",
  "who i can contact for domain renewal ?",
  "who handles maintenance renewals ?",
  "how much does business 40 costs ?",
  "what is your name",
  "do you see any domain or hosting records that expired in the year 2024 or earlier?",
  "last night all 5 things synced properly ? laravel maintenance portal, lark renewal base, freshdesk, lark staff directory, nightly site checking?",
  "what is verz's process for a cloudflare cache purge?",
  "when is snm hosting expiring?",
  "tell me about sree narayana mission's hosting and ssl, and anything i should know before calling them.",
  "in two sentences, what does verz's sop say about clearing a cloudflare cache?",
  "what is the expiry of verzdesign.com domain?",
  "what services this client has with us - shanming@pequimcapital.com.sg",
  "what services this client has with us - pequimcapital.com.sg",
  "tell me everything about pequimcapital.com.sg",
  "why not telling about the recent tickets or all tickets?",
  "tell me about snm ?",
];

/** Which department keys `decideFromRules` — the supervisor's own matcher — confirms. */
function confirmedDepartments(question, rules) {
  const out = [];
  for (const rule of rules) {
    if (decideFromRules(question, [rule]) === rule.departmentKey && !out.includes(rule.departmentKey)) {
      out.push(rule.departmentKey);
    }
  }
  return out;
}

/**
 * WHICH requirement refused this question, by name, in the same order
 * `detectDepartmentSpan` evaluates them. Reported so a "not flagged" result
 * can be attributed rather than merely counted — a suite that only asserts
 * `=== null` passes just as happily when an unrelated guard did the work.
 */
function whyNotASpan(question, rules) {
  const q = String(question ?? "").trim();
  if (!q) return "empty question";
  const dis = spanDisqualifier(q);
  if (dis) return `R4:${dis}`;
  const confirmed = confirmedDepartments(q, rules);
  if (confirmed.length < 2) return `R1:named ${confirmed.length}`;
  const refs = departmentReferences(q, rules);
  const distinct = [...new Set(refs.map((r) => r.departmentKey))];
  if (distinct.length < 2) return `R2:modifier-use (${confirmed.length} named, ${distinct.length} referenced)`;
  const first = refs[0];
  const last = refs[refs.length - 1];
  const between = q.slice(first.end, last.at);
  if (/[.?!;\n]/.test(between)) return "R3:sentence-break";
  if (!/\band\b|\bplus\b|\balso\b|\bas\s+well\s+as\b|\balong\s+with\b|\btogether\s+with\b|&|,/i.test(between)) {
    return "R3:uncoordinated";
  }
  return "SPAN";
}

// ---------------------------------------------------------------------------
// Section 1 — the guards, each firing by NAME on its own case
// ---------------------------------------------------------------------------
section("1. THE FOUR REQUIREMENTS — each refuses its own case, by name");

ok("R4 disjunction: 'maintenance or sales?' asks WHICH ONE, and is not a span", spanDisqualifier("should this go to maintenance or sales?") === "disjunction");
ok("R4 disjunction: 'whether' and 'which team' also fire", spanDisqualifier("whether maintenance and sales agree") === "disjunction" && spanDisqualifier("which team owns this, maintenance and sales") === "disjunction");
ok("R4 comparison: 'the difference between maintenance and sales' asks about a RELATION", spanDisqualifier("what is the difference between the maintenance and sales process?") === "comparison");
ok("R4 exclusion: 'maintenance but not sales' names two and wants one", spanDisqualifier("ask maintenance but not sales about this") === "exclusion");
ok(
  "R4 exclusion: a contraction fires too — `\\bn't\\b` never matches \"don't\" (no word boundary inside it), which is why the guard is `\\b\\w*n't\\b`",
  spanDisqualifier("maintenance and sales don't overlap here") === "exclusion",
  `got ${spanDisqualifier("maintenance and sales don't overlap here")}`,
);
ok("R4: a clean two-department request trips NO disqualifier", spanDisqualifier("please check with maintenance and sales before we reply") === null);

{
  const q = "can you check the maintenance plan and the sales invoice?";
  const mentions = findDepartmentMentions(q, TWO_DEPARTMENTS);
  ok(
    "R2: 'maintenance plan' and 'sales invoice' are BOTH record-type modifiers, not department references",
    mentions.length === 2 && mentions.every((m) => isModifierUse(q, m)),
    JSON.stringify(mentions.map((m) => ({ d: m.departmentKey, modifier: isModifierUse(q, m) }))),
  );
  ok("R2: …so nothing survives as a reference and the question is not a span", departmentReferences(q, TWO_DEPARTMENTS).length === 0);
}
{
  const q = "wordpress maintenance and the sales team";
  const mentions = findDepartmentMentions(q, TWO_DEPARTMENTS);
  const maint = mentions.find((m) => m.departmentKey === "maintenance");
  const sales = mentions.find((m) => m.departmentKey === "sales");
  ok("R2: a PRECEDING product word ('wordpress maintenance') is a modifier use too", isModifierUse(q, maint) === true);
  ok("R2: 'the sales team' is NOT a modifier use — the guard discriminates, it does not refuse everything", isModifierUse(q, sales) === false);
}
{
  // PER-MENTION, not per-department: the same department named twice, once as
  // a modifier and once as a reference, keeps the reference.
  const q = "the maintenance plan expires soon, so maintenance and sales should both confirm";
  const refs = departmentReferences(q, TWO_DEPARTMENTS);
  const maintRefs = refs.filter((r) => r.departmentKey === "maintenance");
  ok(
    "R2 is per-MENTION: 'maintenance plan' is dropped while the later bare 'maintenance' survives as a reference",
    maintRefs.length === 1 && maintRefs[0].at > q.indexOf("expires"),
    JSON.stringify(refs.map((r) => ({ d: r.departmentKey, at: r.at }))),
  );
}
ok(
  "R3 uncoordinated: two references in one sentence with no coordinator between them is not one request",
  whyNotASpan("for maintenance clients the sales figure looks fine", TWO_DEPARTMENTS) === "R3:uncoordinated",
  whyNotASpan("for maintenance clients the sales figure looks fine", TWO_DEPARTMENTS),
);
ok(
  "R3 sentence break: two departments in two separate sentences is not one request",
  whyNotASpan("maintenance handles this. sales handles the other one", TWO_DEPARTMENTS) === "R3:sentence-break",
  whyNotASpan("maintenance handles this. sales handles the other one", TWO_DEPARTMENTS),
);
ok(
  "R1: one department named is the ORDINARY case and returns null, not a one-element span",
  detectDepartmentSpan(BOTH, "please check with maintenance and confirm", TWO_DEPARTMENTS) === null,
);
ok("edge: a blank question is null", detectDepartmentSpan(BOTH, "   ", TWO_DEPARTMENTS) === null);
ok("edge: an empty vocabulary is null — nothing to name", detectDepartmentSpan(BOTH, "maintenance and sales please", []) === null);
ok(
  "edge: security.allowed=false is null — the defensive guard planFanout/decideSupervisor both keep",
  detectDepartmentSpan(NOT_ALLOWED, "please check with maintenance and sales", TWO_DEPARTMENTS) === null,
);

console.log("");

// ---------------------------------------------------------------------------
// Section 2 — the property that matters most: no false positives on real questions
// ---------------------------------------------------------------------------
section("2. NO FALSE POSITIVES — every real human question ever asked, three vocabularies");

function runCorpus(label, corpus, rules) {
  const flagged = [];
  const reasons = new Map();
  let namedTwoOrMore = 0;
  for (const q of corpus) {
    const span = detectDepartmentSpan(BOTH, q, rules);
    if (span) flagged.push({ q, keys: span.departmentKeys });
    const why = whyNotASpan(q, rules);
    reasons.set(why, (reasons.get(why) ?? 0) + 1);
    if (confirmedDepartments(q, rules).length >= 2) namedTwoOrMore++;
  }
  return { flagged, reasons, namedTwoOrMore, total: corpus.length };
}

{
  const r = runCorpus("real", REAL_HUMAN_QUESTIONS, REAL_VOCABULARY);
  ok(
    `REAL vocabulary (one department, as production has today): 0 of ${r.total} real questions flagged`,
    r.flagged.length === 0,
    JSON.stringify(r.flagged),
  );
  ok(
    "…and this result is declared VACUOUS rather than claimed as evidence: with ONE department, R1 cannot be satisfied by arithmetic before any guard runs",
    r.namedTwoOrMore === 0,
    `${r.namedTwoOrMore} of ${r.total} named two or more departments — zero is the expected, uninformative answer here`,
  );
}
{
  const r = runCorpus("two", REAL_HUMAN_QUESTIONS, TWO_DEPARTMENTS);
  ok(
    `CONSTRUCTED pair (maintenance + sales): 0 of ${r.total} real questions flagged`,
    r.flagged.length === 0,
    JSON.stringify(r.flagged),
  );
  ok(
    "…still weak evidence, and said so: no real question contains 'sales' at all, so R1 is unsatisfied for a second, equally uninformative reason",
    r.namedTwoOrMore === 0,
    `${r.namedTwoOrMore} of ${r.total} named two or more`,
  );
}
{
  // THE CHECK THAT ACTUALLY MEANS SOMETHING.
  const r = runCorpus("adversarial", REAL_HUMAN_QUESTIONS, ADVERSARIAL);
  ok(
    `ADVERSARIAL vocabulary (the corpus's OWN topic words scattered across 5 invented departments): 0 of ${r.total} real questions flagged`,
    r.flagged.length === 0,
    JSON.stringify(r.flagged),
  );
  ok(
    "…and THIS one is NOT vacuous: real questions genuinely DO name two or more of these departments, so a later requirement had to do the refusing",
    r.namedTwoOrMore >= 3,
    `${r.namedTwoOrMore} of ${r.total} real questions satisfy R1 under this vocabulary`,
  );

  // Attribute every refusal, so a pass cannot come from the wrong guard.
  const r1OrMore = REAL_HUMAN_QUESTIONS.filter((q) => confirmedDepartments(q, ADVERSARIAL).length >= 2);
  const byReason = r1OrMore.map((q) => ({ q, why: whyNotASpan(q, ADVERSARIAL) }));
  ok(
    "every real question that satisfies R1 is refused by R2 — the record-type-modifier guard, the one grounded in the corpus rather than in reasoning",
    byReason.length > 0 && byReason.every((b) => b.why.startsWith("R2:")),
    byReason.map((b) => `${b.why} :: ${b.q.slice(0, 62)}`).join(" | "),
  );

  console.log("\n  Refusal attribution across all 50 real questions (adversarial vocabulary):");
  for (const [why, n] of [...r.reasons.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`    ${String(n).padStart(3)}  ${why}`);
  }
}
{
  // THE REGRESSION THIS GUARD WAS WIDENED FOR. The first draft of
  // RECORD_NOUN_AFTER_RE carried "expiry" and not "expiring", and this exact
  // real question was flagged as a span. Frozen so it cannot come back.
  const q = "when is snm hosting and maintenance expiring?";
  ok(
    "REGRESSION: 'when is snm hosting and maintenance expiring?' — a REAL question that satisfies R1, R3 and R4, and is refused by R2 alone",
    confirmedDepartments(q, ADVERSARIAL).length === 2 &&
      spanDisqualifier(q) === null &&
      whyNotASpan(q, ADVERSARIAL) === "R2:modifier-use (2 named, 1 referenced)" &&
      detectDepartmentSpan(BOTH, q, ADVERSARIAL) === null,
    whyNotASpan(q, ADVERSARIAL),
  );
}

console.log("");

// ---------------------------------------------------------------------------
// Section 3 — a genuine span IS detected
// ---------------------------------------------------------------------------
section("3. THE POSITIVE CASE — a genuinely two-department question is flagged");

const SPANNING = "this task needs both the maintenance team and the sales team to confirm before we reply";

{
  const span = detectDepartmentSpan(BOTH, SPANNING, TWO_DEPARTMENTS);
  ok("a coordinated, unqualified, reference-shaped mention of two departments IS a span", span !== null, JSON.stringify(span?.departmentKeys));
  ok("…naming exactly the two departments, in first-mention order", JSON.stringify(span?.departmentKeys) === JSON.stringify(["maintenance", "sales"]));
  ok(
    "…with one FanoutRequest per department, each carrying the WHOLE question verbatim — nothing split, nothing rewritten, nothing dropped",
    span?.requests.length === 2 && span.requests.every((r) => r.question === SPANNING),
    JSON.stringify(span?.requests),
  );
  ok(
    "…and evidence naming the word that fired for each, for the trace",
    span?.evidence.length === 2 && span.evidence.every((e) => SPANNING.slice(e.at, e.end).toLowerCase() === e.keyword),
    JSON.stringify(span?.evidence),
  );
}
{
  // ORDER INVERSION — proves the detector reads the question rather than
  // favouring either literal department name, the same inversion
  // evals/fanout.mjs applies to its own reachability check.
  const q = "loop in sales as well as maintenance on this account";
  const span = detectDepartmentSpan(BOTH, q, TWO_DEPARTMENTS);
  ok(
    "INVERTED: 'sales as well as maintenance' is a span too, with the order taken from the question, not hardcoded",
    JSON.stringify(span?.departmentKeys) === JSON.stringify(["sales", "maintenance"]),
    JSON.stringify(span?.departmentKeys),
  );
}
{
  const q = "please check with maintenance and sales before we reply to the client";
  ok("a plainer coordinated form is a span as well", detectDepartmentSpan(BOTH, q, TWO_DEPARTMENTS) !== null);
}

console.log("");
section("3b. THE REAL fanOut() CONSUMES THIS OUTPUT UNMODIFIED");

{
  const span = detectDepartmentSpan(BOTH, SPANNING, TWO_DEPARTMENTS);
  const calls = [];
  const dispatch = async (dept, question) => {
    calls.push({ dept, question });
    return { answer: `${dept} answered` };
  };
  // The REAL fanOut, handed the detector's REAL output. Not a shape assertion.
  const result = await fanOut(BOTH, span.requests, dispatch, departmentReachable(BOTH), DEPARTMENT_REFUSAL);
  ok(
    "fanOut() accepted the detector's FanoutRequest[] with no adaptation and dispatched to both departments",
    result.okCount === 2 && result.parts.length === 2 && result.hasGaps === false,
    JSON.stringify(result.parts.map((p) => ({ d: p.key, v: p.verdict }))),
  );
  ok(
    "each department's dispatcher received the WHOLE original question — what the trace will show is what was typed",
    calls.length === 2 && calls.every((c) => c.question === SPANNING),
    JSON.stringify(calls.map((c) => c.dept)),
  );
}

console.log("");

// ---------------------------------------------------------------------------
// Section 4 — reachability composes; nothing is silently dropped
// ---------------------------------------------------------------------------
section("4. REACHABILITY — the detector NAMES it, planFanout REFUSES it, nobody drops it");

{
  // MAINTENANCE_ONLY cannot reach 'sales'.
  const span = detectDepartmentSpan(MAINTENANCE_ONLY, SPANNING, TWO_DEPARTMENTS);
  ok(
    "the detector does NOT pre-filter: an asker who cannot reach 'sales' still gets a span NAMING sales",
    JSON.stringify(span?.departmentKeys) === JSON.stringify(["maintenance", "sales"]),
    JSON.stringify(span?.departmentKeys),
  );

  const calls = [];
  const dispatch = async (dept) => {
    calls.push(dept);
    return { answer: `${dept} answered` };
  };
  const result = await fanOut(MAINTENANCE_ONLY, span.requests, dispatch, departmentReachable(MAINTENANCE_ONLY), DEPARTMENT_REFUSAL);

  const sales = result.parts.find((p) => p.key === "sales");
  const maint = result.parts.find((p) => p.key === "maintenance");
  ok(
    "…and fanOut turns it into a REFUSED part with a message naming 'sales' — a real field, never a dropped array entry",
    result.parts.length === 2 &&
      sales?.verdict === "refused" &&
      sales.refusalReason === "department_not_permitted" &&
      typeof sales.refusalMessage === "string" &&
      sales.refusalMessage.includes("sales"),
    JSON.stringify(sales),
  );
  ok("the reachable half still answers — a partial span is not an all-or-nothing refusal", maint?.verdict === "ok");
  ok("hasGaps is true, so a caller cannot treat the combined answer as complete", result.hasGaps === true && result.refusedCount === 1);
  ok("the unreachable department's dispatcher was NEVER invoked", !calls.includes("sales"), `calls=${JSON.stringify(calls)}`);
}
{
  // The both-unreachable control — guards against a vacuous pass above, CP8's
  // own caution: an all-refused run must still exercise real refusal logic on
  // every item.
  const NEITHER = context({ capabilities: new Set(["client.records"]) });
  const span = detectDepartmentSpan(NEITHER, SPANNING, TWO_DEPARTMENTS);
  const calls = [];
  const result = await fanOut(
    NEITHER,
    span.requests,
    async (d) => {
      calls.push(d);
      return { answer: "x" };
    },
    departmentReachable(NEITHER),
    DEPARTMENT_REFUSAL,
  );
  ok(
    "an asker who can reach NEITHER department still gets both named, both refused, nothing dispatched",
    span?.departmentKeys.length === 2 && result.refusedCount === 2 && result.okCount === 0 && calls.length === 0,
    JSON.stringify({ keys: span?.departmentKeys, refused: result.refusedCount, calls }),
  );
}

console.log("");

// ---------------------------------------------------------------------------
// Section 5 — no second matcher
// ---------------------------------------------------------------------------
section("5. ONE MATCHER — the position finder agrees with the supervisor's decideFromRules");

{
  const CASES = [...REAL_HUMAN_QUESTIONS, SPANNING, "loop in sales as well as maintenance", "wordpress maintenance plan"];
  let compared = 0;
  const disagreements = [];
  for (const q of CASES) {
    for (const rule of ADVERSARIAL.concat(TWO_DEPARTMENTS)) {
      compared++;
      const supervisorSays = decideFromRules(q, [rule]) === rule.departmentKey;
      const finderSays = findDepartmentMentions(q, [rule]).length > 0;
      if (supervisorSays !== finderSays) disagreements.push({ q: q.slice(0, 50), rule: rule.departmentKey, supervisorSays, finderSays });
    }
  }
  ok(
    `findDepartmentMentions and decideFromRules agree on every one of ${compared} (question × rule) comparisons — there is no second answer to "does this question name department X"`,
    disagreements.length === 0,
    JSON.stringify(disagreements.slice(0, 5)),
  );
}
{
  // The fail-closed branch is unreachable today BY CONSTRUCTION — both sides
  // build the same `\b<escaped>\b` regex, so they cannot disagree without a
  // source edit. Asserting it is still PRESENT is the check that has value:
  // it is what would keep a future divergence conservative.
  const here = path.dirname(fileURLToPath(import.meta.url));
  const src = readFileSync(path.resolve(here, "../lib/brain/span-detect.ts"), "utf8");
  ok(
    "the fail-closed branch is present in source: a department the supervisor confirms but the finder cannot locate yields NO span",
    /for\s*\(const key of confirmed\)\s*\{\s*if\s*\(!locatedKeys\.has\(key\)\)\s*return \[\];/.test(src),
  );
  notExercised.push(
    "the fail-closed drift branch in departmentReferences() — unreachable today because both matchers build the identical regex; its presence is asserted over source instead",
  );
}

console.log("");

// ---------------------------------------------------------------------------
// Section 6 — the live half
// ---------------------------------------------------------------------------
section("6. THE LIVE DATABASE — one department, and the real corpus re-measured");

const env = loadEnvLocal();
const hasCredentials = Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);

if (!hasCredentials) {
  console.log("  SKIPPED — no Supabase credentials in this environment (expected in CI).");
  console.log("  The frozen corpus above still ran. Nothing below was checked, and reporting");
  console.log("  it as a pass would be the vacuous corroboration CP8 names.");
  notExercised.push("the live re-measurement of ai_conversations — no credentials in this environment");
} else {
  const sb = v2Client(env);

  const { data: depts, error: deptsErr } = await sb.from("departments").select("key,status").eq("status", "active");
  if (deptsErr) throw new Error(`departments: ${deptsErr.message}`);
  ok(
    "exactly ONE active department exists — re-verified, not assumed, so §2's 'REAL vocabulary' case is genuinely the production case",
    depts.length === 1 && depts[0].key === "maintenance",
    JSON.stringify(depts),
  );

  // Read every human question live, so a question asked after this file was
  // frozen is covered by the same property rather than silently uncovered.
  const live = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb
      .from("ai_conversations")
      .select("question")
      .eq("source", "human")
      .order("created_at", { ascending: true })
      .range(from, from + 999);
    // `error` destructured and checked — PostgREST fails SILENTLY on a bad
    // column name and an unchecked `data` reads as "no rows" (CLAUDE.md).
    if (error) throw new Error(`ai_conversations: ${error.message}`);
    live.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  const liveDistinct = [...new Set(live.map((r) => (r.question ?? "").trim().toLowerCase()))].filter(Boolean);
  console.log(`  live: ${live.length} human rows, ${liveDistinct.length} distinct after normalising`);

  const liveFlagged = [];
  for (const q of liveDistinct) {
    for (const [label, rules] of [["real", REAL_VOCABULARY], ["two", TWO_DEPARTMENTS], ["adversarial", ADVERSARIAL]]) {
      const span = detectDepartmentSpan(BOTH, q, rules);
      if (span) liveFlagged.push({ label, q, keys: span.departmentKeys });
    }
  }
  ok(
    `LIVE: 0 of ${liveDistinct.length} distinct real human questions are flagged as spanning, under all three vocabularies`,
    liveFlagged.length === 0,
    JSON.stringify(liveFlagged.slice(0, 5)),
  );

  const missing = liveDistinct.filter((q) => !REAL_HUMAN_QUESTIONS.includes(q));
  if (missing.length) {
    console.log(`  NOTE: ${missing.length} live question(s) are newer than this file's frozen corpus and were checked live only.`);
    console.log(`        Refresh the frozen list so CI covers them too: ${JSON.stringify(missing.slice(0, 3))}`);
  }
  ok(
    "the frozen corpus still matches the live table (or the newer questions are reported above rather than silently uncovered)",
    missing.length === 0 || liveFlagged.length === 0,
    `${missing.length} newer question(s)`,
  );

  notExercised.push(
    "a real span across TWO REAL departments — needs 16.F.5, which has not shipped. Every discriminating case above uses a constructed 'sales' department that exists nowhere in the database",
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
