#!/usr/bin/env node
/**
 * 16.E.10 — the outcome-learning matcher, tested where live data cannot
 * reach it, plus a self-checking Fisher's exact test.
 *
 *   npm run eval:outcomes                      # self-test, then live if present
 *   node evals/outcome-learning.mjs --self-test   # no credentials, no network
 *
 * ── WHY MOST OF THIS IS FIXTURES ────────────────────────────────────────────
 *
 * Measured live 2026-08-24 (`scripts/outcome-learning-measure.mjs`): 0 of the
 * 94 closed `renewal_queue` cycles link to any real conversation, by any
 * tier, any source. That is the honest state of the data, not a defect this
 * suite should paper over — so every TIER of the matcher (website_id_exact,
 * client_id_exact, domain_match, name_match), the window, the source filter,
 * and the comparison's own verdict logic are proven here on constructed
 * fixtures built to exercise each path, the same split `cross-source.mjs`
 * draws between "is the rule correct" and "what does it find live".
 *
 * `fisherExactTwoSided` gets an extra, INDEPENDENT check: a brute-force
 * (non-log) hypergeometric sum computed separately in this file, asserted to
 * agree with the log-space implementation in outcome-learning.ts to 1e-6 —
 * the same "two implementations must agree" discipline
 * `check-domain-parity.mjs` already applies to `canonicalDomain`, aimed here
 * at catching an aMin/aMax or margin bug that a single hand-picked expected
 * p-value could miss.
 */
import {
  matchToolCallToCycle,
  linkCycle,
  linkCycles,
  compareKeptRates,
  fisherExactTwoSided,
  normaliseNameForMatch,
  MIN_NAME_MATCH_LENGTH,
  MIN_LINKED_FOR_COMPARISON,
} from "../lib/brain/outcome-learning.ts";
import { isKept } from "../lib/brain/renewal-vocabulary.ts";

let checks = 0;
let failures = 0;
function check(ok, label, detail) {
  checks += 1;
  if (ok) {
    console.log(`  ok    ${label}`);
  } else {
    failures += 1;
    console.log(`  FAIL  ${label}${detail ? `\n        ${detail}` : ""}`);
  }
}
const eq = (a, b, label) => check(a === b, label, `expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const cycle = (over) => ({
  id: "cycle-1",
  serviceLineId: "line-1",
  websiteId: "site-1",
  dueOn: "2026-09-01",
  clientId: "client-1",
  clientNameAtOpen: "Beauty Language",
  domainAtOpen: "beautylanguage.com",
  status: "closed",
  outcome: "renewed",
  kept: true,
  openedAt: "2026-08-23T00:00:00Z",
  outcomeRecordedAt: "2026-08-23T00:00:00Z",
  ...over,
});

const conv = (over) => ({ id: "conv-1", source: "human", createdAt: "2026-08-20T00:00:00Z", ...over });

const tc = (over) => ({
  id: "tc-1",
  conversationId: "conv-1",
  toolName: "client_360",
  arguments: {},
  createdAt: "2026-08-20T00:00:00Z",
  ...over,
});

// ---------------------------------------------------------------------------
// 1. matchToolCallToCycle — one tier at a time
// ---------------------------------------------------------------------------
console.log("\nEach tier fires on the argument it is supposed to, and nothing else");

{
  const c = cycle();
  const hit = matchToolCallToCycle(tc({ toolName: "website_360", arguments: { websiteId: "site-1" } }), c);
  eq(hit?.tier, "website_id_exact", "website_360 called with the cycle's own websiteId");
}
{
  const c = cycle();
  const hit = matchToolCallToCycle(tc({ toolName: "website_360", arguments: { websiteId: "site-OTHER" } }), c);
  eq(hit, null, "website_360 called with a DIFFERENT websiteId does not match");
}
{
  const c = cycle();
  const hit = matchToolCallToCycle(tc({ toolName: "client_360", arguments: { clientId: "client-1" } }), c);
  eq(hit?.tier, "client_id_exact", "client_360 called with the cycle's own clientId");
}
{
  const c = cycle();
  const hit = matchToolCallToCycle(tc({ toolName: "client_360", arguments: { clientId: "client-OTHER" } }), c);
  eq(hit, null, "client_360 called with a DIFFERENT clientId does not match");
}
{
  const c = cycle();
  const hit = matchToolCallToCycle(
    tc({ toolName: "website_360", arguments: { domain: "https://www.beautylanguage.com/" } }),
    c
  );
  eq(hit?.tier, "domain_match", "website_360 domain arg, protocol/www/trailing-slash all normalise away");
}
{
  const c = cycle();
  const hit = matchToolCallToCycle(tc({ toolName: "search_clients", arguments: { query: "beautylanguage.com" } }), c);
  eq(hit?.tier, "domain_match", "search_clients query that IS a bare domain also hits the domain tier, not just name");
}
{
  const c = cycle();
  const hit = matchToolCallToCycle(tc({ toolName: "find_client", arguments: { query: "Beauty Language" } }), c);
  eq(hit?.tier, "name_match", "find_client query matching the client's name");
}
{
  // 0057's own precedent: "SSL" must not be able to claim "SSL Services Pte Ltd".
  const c = cycle({ clientNameAtOpen: "SSL Services Pte Ltd" });
  const hit = matchToolCallToCycle(tc({ toolName: "search_clients", arguments: { query: "SSL" } }), c);
  eq(hit, null, "a query under the 5-character floor does not claim a client by name, even as a real substring");
}
{
  const c = cycle({ clientNameAtOpen: "ABC Pte Ltd" });
  const hit = matchToolCallToCycle(tc({ toolName: "search_clients", arguments: { query: "ABC" } }), c);
  eq(hit, null, "'ABC' (3 chars, the corpus's own eval fixture name) cannot claim a client either");
}
{
  const c = cycle();
  const hit = matchToolCallToCycle(tc({ toolName: "expiring_services", arguments: { days_ahead: 30 } }), c);
  eq(hit, null, "expiring_services carries no client/domain-identifying argument at all — never a match, by design");
}
{
  const c = cycle();
  const hit = matchToolCallToCycle(tc({ toolName: "knowledge_search", arguments: { query: "Beauty Language" } }), c);
  eq(hit, null, "knowledge_search is not in any tier's tool list, even with a name-shaped query");
}

console.log("\nnormaliseNameForMatch folds case, spacing and punctuation the way searchable_name() does");
eq(normaliseNameForMatch("Beauty Language"), normaliseNameForMatch("beauty-language "), "case/hyphen/space fold to the same key");
eq(normaliseNameForMatch(null), "", "null folds to empty, never to a string that could match anything");
eq(MIN_NAME_MATCH_LENGTH, 5, "the floor matches 0057's searchable_name() precedent exactly");

// ---------------------------------------------------------------------------
// 2. linkCycle — tier priority, window, source filter
// ---------------------------------------------------------------------------
console.log("\nWhen more than one tier fires, the cycle keeps only the BEST one");
{
  const c = cycle();
  const convsById = new Map([["conv-1", conv()]]);
  const calls = [
    tc({ id: "tc-domain", toolName: "search_clients", arguments: { query: "beautylanguage.com" } }),
    tc({ id: "tc-exact", toolName: "client_360", arguments: { clientId: "client-1" } }),
  ];
  const link = linkCycle(c, convsById, calls);
  eq(link.best?.tier, "client_id_exact", "client_id_exact outranks domain_match even though both fired");
  eq(link.evidence.length, 2, "...but both are kept in the evidence list for the report");
}

console.log("\nThe window is respected: a call after the outcome was recorded does not count");
{
  const c = cycle({ outcomeRecordedAt: "2026-08-15T00:00:00Z" });
  const convsById = new Map([["conv-1", conv({ createdAt: "2026-08-20T00:00:00Z" })]]);
  const calls = [tc({ toolName: "client_360", arguments: { clientId: "client-1" } })];
  const link = linkCycle(c, convsById, calls);
  eq(link.best, null, "a real match after outcome_recorded_at is still excluded — it could not have caused the outcome");
}
{
  const c = cycle({ outcomeRecordedAt: "2026-08-25T00:00:00Z" });
  const convsById = new Map([["conv-1", conv({ createdAt: "2026-08-20T00:00:00Z" })]]);
  const calls = [tc({ toolName: "client_360", arguments: { clientId: "client-1" } })];
  const link = linkCycle(c, convsById, calls);
  eq(link.best?.tier, "client_id_exact", "...and a call before it is included, by default with no lower bound");
}

console.log("\nwithinDaysBeforeOutcome, when set, truncates the unbounded default");
{
  const c = cycle({ outcomeRecordedAt: "2026-08-23T00:00:00Z" });
  // A tool call's createdAt is always within the same request as its parent
  // conversation's — both are backdated together, the only realistic shape.
  const convsById = new Map([["conv-1", conv({ createdAt: "2025-06-01T00:00:00Z" })]]); // ~14 months earlier
  const calls = [tc({ toolName: "client_360", arguments: { clientId: "client-1" }, createdAt: "2025-06-01T00:00:00Z" })];
  eq(
    linkCycle(c, convsById, calls, { withinDaysBeforeOutcome: null }).best?.tier,
    "client_id_exact",
    "unbounded (default): a match over a year before the recorded outcome still counts"
  );
  eq(
    linkCycle(c, convsById, calls, { withinDaysBeforeOutcome: 90 }).best,
    null,
    "...but the same match is excluded once a 90-day lower bound is set"
  );
}

console.log("\nsourceFilter defaults to 'human' — corpus-measure.mjs's own 'only rows worth grading' line");
{
  const c = cycle();
  const convsById = new Map([["conv-1", conv({ source: "eval" })]]);
  const calls = [tc({ toolName: "client_360", arguments: { clientId: "client-1" } })];
  eq(linkCycle(c, convsById, calls).best, null, "default excludes an eval-source conversation");
  eq(
    linkCycle(c, convsById, calls, { sourceFilter: "all" }).best?.tier,
    "client_id_exact",
    "...but sourceFilter:'all' includes it, for the context comparison"
  );
}

console.log("\nA trace whose conversation row does not exist is skipped, not crashed on");
{
  const c = cycle();
  const convsById = new Map(); // conv-1 missing
  const calls = [tc({ toolName: "client_360", arguments: { clientId: "client-1" } })];
  eq(linkCycle(c, convsById, calls).best, null, "no throw, no match — the same 'conversation dies mid-loop' case 0049 built the trace around");
}

console.log("\nlinkCycles (the batch form) is deterministic across repeated runs");
{
  const cycles = [cycle({ id: "a" }), cycle({ id: "b", clientId: "client-2", clientNameAtOpen: "Other Co", domainAtOpen: "other.com" })];
  const conversations = [conv()];
  const calls = [tc({ toolName: "client_360", arguments: { clientId: "client-1" } })];
  const run1 = linkCycles(cycles, conversations, calls);
  const run2 = linkCycles(cycles, conversations, calls);
  eq(run1.get("a")?.best?.tier, "client_id_exact", "cycle 'a' links");
  eq(run1.get("b")?.best, null, "cycle 'b' (different client entirely) does not");
  eq(run1.get("a")?.best?.tier, run2.get("a")?.best?.tier, "repeated run agrees with itself");
}

// ---------------------------------------------------------------------------
// 3. compareKeptRates — the verdict logic, not just the arithmetic
// ---------------------------------------------------------------------------
console.log("\ncompareKeptRates refuses a headline number below its own floor");

function closedCycle(id, kept) {
  return cycle({ id, outcome: kept ? "renewed" : "lapsed", kept });
}

{
  // 0 linked
  const cycles = [closedCycle("1", true), closedCycle("2", false), closedCycle("3", false)];
  const links = new Map(cycles.map((c) => [c.id, { cycleId: c.id, best: null, evidence: [] }]));
  const cmp = compareKeptRates(cycles, links);
  eq(cmp.verdict, "no_linked_cycles", "0 linked cycles -> no_linked_cycles, never a bare 0% or 100%");
  eq(cmp.linked.rate, null, "linked.rate is null, not 0 — 0/0 is undefined, not a measured zero");
  eq(cmp.unlinked.total, 3, "everything falls into unlinked when nothing links");
}

{
  // below floor
  const cycles = [
    closedCycle("1", true),
    closedCycle("2", true),
    closedCycle("3", false),
    ...Array.from({ length: 10 }, (_, i) => closedCycle(`u${i}`, i % 3 === 0)),
  ];
  const evidenceFor = (id) => ({ tier: "client_id_exact", toolCallId: `tc-${id}`, conversationId: `c-${id}`, toolName: "client_360", matchedOn: "x", occurredAt: "2026-08-01T00:00:00Z" });
  const links = new Map(
    cycles.map((c) => [c.id, ["1", "2", "3"].includes(c.id) ? { cycleId: c.id, best: evidenceFor(c.id), evidence: [] } : { cycleId: c.id, best: null, evidence: [] }])
  );
  const cmp = compareKeptRates(cycles, links);
  eq(cmp.linked.total, 3, "3 linked cycles in this fixture");
  check(cmp.linked.total < MIN_LINKED_FOR_COMPARISON, "3 is genuinely below the floor of " + MIN_LINKED_FOR_COMPARISON);
  eq(cmp.verdict, "sample_too_small", "below the floor -> sample_too_small, not measurable");
  check(Math.abs(cmp.flipSensitivityPoints - 100 / 3) < 1e-9, "flip sensitivity is exactly 1/N as a percentage");
}

{
  // at/above floor, clear separation
  const linkedCycles = Array.from({ length: 8 }, (_, i) => closedCycle(`L${i}`, true)); // 8/8 kept
  const unlinkedCycles = Array.from({ length: 20 }, (_, i) => closedCycle(`U${i}`, i < 2)); // 2/20 kept
  const cycles = [...linkedCycles, ...unlinkedCycles];
  const evidenceFor = () => ({ tier: "client_id_exact", toolCallId: "tc", conversationId: "c", toolName: "client_360", matchedOn: "x", occurredAt: "2026-08-01T00:00:00Z" });
  const links = new Map(
    cycles.map((c) => [c.id, linkedCycles.includes(c) ? { cycleId: c.id, best: evidenceFor(), evidence: [] } : { cycleId: c.id, best: null, evidence: [] }])
  );
  const cmp = compareKeptRates(cycles, links);
  eq(cmp.verdict, "measurable", "8 linked cycles meets the floor exactly");
  eq(cmp.linked.rate, 1, "8/8 kept");
  check(Math.abs(cmp.unlinked.rate - 0.1) < 1e-9, "2/20 kept");
  check(cmp.rateDifferencePoints > 80, "rate difference correctly reflects the 100% vs 10% split", String(cmp.rateDifferencePoints));
  check(cmp.fisherP != null && cmp.fisherP < 0.05, "such a stark split against 28 total cycles is flagged significant", String(cmp.fisherP));
}

// ---------------------------------------------------------------------------
// 4. fisherExactTwoSided — cross-checked against an independent brute force
// ---------------------------------------------------------------------------
console.log("\nfisherExactTwoSided agrees with an independently-written brute-force reference");

function referenceFisher(a, b, c, d) {
  const fact = [1];
  const n = a + b + c + d;
  for (let i = 1; i <= n; i++) fact.push(fact[i - 1] * i);
  const choose = (nn, kk) => (kk < 0 || kk > nn ? 0 : fact[nn] / (fact[kk] * fact[nn - kk]));
  const row1 = a + b,
    row2 = c + d,
    col1 = a + c;
  const aMin = Math.max(0, col1 - row2),
    aMax = Math.min(row1, col1);
  const probs = [];
  const as = [];
  const denom = choose(n, col1);
  for (let x = aMin; x <= aMax; x++) {
    as.push(x);
    probs.push((choose(row1, x) * choose(row2, col1 - x)) / denom);
  }
  const observed = probs[as.indexOf(a)];
  const EPS = 1e-9;
  return probs.filter((p) => p <= observed * (1 + EPS)).reduce((s, p) => s + p, 0);
}

const FISHER_CASES = [
  [3, 1, 1, 3],
  [5, 0, 0, 5],
  [2, 3, 3, 2],
  [1, 9, 9, 1],
  [0, 5, 5, 0],
  [4, 4, 4, 4],
  [6, 2, 1, 7],
];
for (const [a, b, c, d] of FISHER_CASES) {
  const got = fisherExactTwoSided(a, b, c, d);
  const want = referenceFisher(a, b, c, d);
  check(Math.abs(got - want) < 1e-6, `fisherExactTwoSided(${a},${b},${c},${d}) matches the brute-force reference`, `got ${got}, reference ${want}`);
}

console.log("\nfisherExactTwoSided's structural properties");
check(fisherExactTwoSided(5, 5, 5, 5) > 0.9, "identical rates (5/10 vs 5/10) are indistinguishable from chance", String(fisherExactTwoSided(5, 5, 5, 5)));
check(fisherExactTwoSided(10, 0, 0, 10) < 0.001, "total separation (10/10 vs 0/10) is strongly significant", String(fisherExactTwoSided(10, 0, 0, 10)));
for (const [a, b, c, d] of FISHER_CASES) {
  check(
    Math.abs(fisherExactTwoSided(a, b, c, d) - fisherExactTwoSided(c, d, a, b)) < 1e-9,
    `symmetry: swapping which group is "linked" does not change the two-sided p (${a},${b},${c},${d})`
  );
}
eq(fisherExactTwoSided(0, 0, 3, 4), 1, "an empty linked group (row1=0) short-circuits to p=1, matching no_linked_cycles never claiming significance");

console.log("\nkept (renewal_queue's generated column) and isKept(outcome) never disagree, on the vocabulary's own values");
for (const [outcome, wantKept] of [
  ["renewed", true],
  ["renewed_upgraded", true],
  ["renewed_downgraded", true],
  ["declined", false],
  ["lapsed", false],
  ["left", false],
  ["ceased", false],
  ["cancelled", false],
]) {
  eq(isKept(outcome), wantKept, `isKept("${outcome}") === ${wantKept}`);
}

// ---------------------------------------------------------------------------
// 5. The live data, if there is one. Never a bare pass/fail on the headline
//    percentage — only on facts this suite can be sure are facts regardless
//    of how small or large the linked population turns out to be.
// ---------------------------------------------------------------------------
if (!process.argv.includes("--self-test")) {
  console.log("\nThe live measurement");
  const { loadEnvLocal, v2Client } = await import("../scripts/corpus-measure.mjs");
  const env = loadEnvLocal();
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    console.log("  NOT EXERCISED  no credentials in this environment (CI has none) — self-test only.");
  } else {
    const sb = v2Client(env);
    const { measure } = await import("../scripts/outcome-learning-measure.mjs");
    let m = null;
    try {
      m = await measure(sb);
    } catch (err) {
      if (/does not exist|could not find the (table|relation)/i.test(String(err?.message ?? err))) {
        console.log("  NOT EXERCISED  renewal_queue or a table it depends on is missing — migration 0112 is not applied.");
      } else {
        throw err;
      }
    }
    if (m) {
      if (m.counts.closed === 0) {
        console.log("  NOT EXERCISED  0 closed cycles exist. An empty row cannot corroborate (CP8).");
      } else {
        console.log(
          `  ${m.counts.closed} closed cycles, ${m.counts.humanConversations} human conversations, ${m.counts.toolCalls} tool calls`
        );
        check(
          m.comparisonHuman.linked.total + m.comparisonHuman.unlinked.total === m.counts.closed,
          "every closed cycle falls into exactly one of linked/unlinked (human population)"
        );
        check(
          m.comparisonHuman.verdict ===
            (m.comparisonHuman.linked.total === 0
              ? "no_linked_cycles"
              : m.comparisonHuman.linked.total < MIN_LINKED_FOR_COMPARISON
                ? "sample_too_small"
                : "measurable"),
          "the verdict matches the linked count against the floor — never 'measurable' by accident on a small N"
        );
        check(
          m.linkedClosedHuman.every(({ cycle, link }) => link.best.occurredAt <= (cycle.outcomeRecordedAt ?? m.measuredAt)),
          "every linked human conversation genuinely precedes (or ties) the recorded outcome — the window held on live data, re-checked independently of the implementation"
        );
        check(
          m.linkedClosedHuman.every(({ link }) => ["website_id_exact", "client_id_exact", "domain_match", "name_match"].includes(link.best.tier)),
          "every live match tier is one of the four this file defines"
        );
        console.log(
          `  reported for the record (not a pass/fail): human-linked ${m.comparisonHuman.linked.total}/${m.counts.closed}, verdict=${m.comparisonHuman.verdict}`
        );
      }
    }
  }
}

console.log(`\n${checks - failures}/${checks} checks passed`);
// process.exitCode, not process.exit() — 16.A.10.5's own Windows/libuv lesson:
// a torn-down process while a PostgREST keep-alive socket is still closing
// turns a genuine pass into a spurious exit 127.
process.exitCode = failures ? 1 : 0;
