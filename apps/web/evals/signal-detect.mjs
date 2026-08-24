#!/usr/bin/env node
/**
 * THE SIGNAL DEFINITIONS, TESTED ON THE CASES THAT ALMOST GOT THEM WRONG.
 *
 * ROADMAP 16.E.1, migration 0119.
 *
 *   npm run eval:signals                       # fixtures, then the live table
 *   node evals/signal-detect.mjs --self-test   # no credentials, no network
 *   node evals/signal-detect.mjs --seed-failure  # PROVE this suite can fail
 *
 * ── EVERY FIXTURE IS A REAL ROW ─────────────────────────────────────────────
 *
 * Not invented. Each one is taken from the live v2 ledger, because the whole
 * argument of 16.E.1 is that this signal is already sitting in the data, and a
 * suite built from imagined questions would test an imagined detector. The
 * three that matter most are the ones a naive rule gets WRONG:
 *
 *   `ping` -> `ping`, same person, 24 seconds apart, first answer fine.
 *       An exact-key match. It is not a signal, and 6 of the 6 matches the
 *       naive rule produces on live data are this shape.
 *
 *   `Contact person of pactrims.org` -> `contact person of omoomo.com.sg`.
 *       Similarity **0.40** — higher than one of the two real re-asks — and
 *       the item names this exact shape as the thing that must not count.
 *       Only the inadequacy gate excludes it.
 *
 *   `expiring_maintenance{days_ahead:0}` returning zero rows.
 *       "Nothing expires today" is an ANSWER. 2 of the 44 zero-row calls in
 *       the ledger are this, and a dead-end rule that counted them would be
 *       filing correct behaviour as failure.
 *
 * ── CP8: AN EMPTY TABLE CANNOT CORROBORATE ──────────────────────────────────
 *
 * The live half reports **NOT EXERCISED** — never a pass — when the table is
 * missing or a signal type has no rows. A detector with nothing to detect is a
 * path nobody has proven.
 */
import { pathToFileURL } from "node:url";
import {
  detectAll,
  detectReasks,
  detectDeadEnds,
  detectRefusals,
  similarity,
  needleOf,
  answerSaysNotFound,
  askerKey,
  normaliseQuestion,
  SIGNAL_TYPES,
  SIGNAL_ORIGINS,
  LOOKUP_TOOLS,
  REFUSAL_SIGNAL_REASONS,
  REASK_WINDOW_MINUTES,
  REASK_MIN_SIMILARITY,
} from "../lib/brain/signal-detect.ts";
import { normaliseQuestion as cacheNormalise } from "../lib/brain/answer-cache-key.ts";
import { loadEnvLocal, v2Client, selectAll } from "../scripts/corpus-measure.mjs";

const SEED_FAILURE = process.argv.includes("--seed-failure");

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
// Fixtures. Times are relative to a fixed base so a gap is readable inline.
// ---------------------------------------------------------------------------
const T0 = Date.parse("2026-08-20T09:00:00.000Z");
const at = (minutes) => new Date(T0 + minutes * 60_000).toISOString();

const ALICE = "11111111-1111-1111-1111-111111111111";
const BOB = "22222222-2222-2222-2222-222222222222";

/**
 * WHAT --seed-failure BREAKS, AND WHY THAT PARTICULAR THING.
 *
 * It removes the inadequacy gate's evidence from the fixture that SHOULD be a
 * re-ask: the first answer now finds Care Corner, and the search behind it
 * returns three rows instead of none. Nothing about the two questions changes —
 * they are still the same person, 2.7 minutes apart, at similarity 0.33. If the
 * gate is what makes this a signal, the suite goes red. It does, on **eight**
 * assertions across both the re-ask cases and the dead-end cases.
 *
 * Seeding the failure into the ARGUMENT rather than into an assertion is the
 * point. Flipping an `expected` value proves only that `check()` compares
 * things; this proves the detector is load-bearing.
 *
 * **The first version of this seed was too weak and is worth recording.** It
 * changed only the answer text, and exactly ONE check went red — because the
 * zero-row trace still satisfied the gate on its own, so the re-ask was still
 * correctly detected and only its `evidence` label changed. A seed that leaves
 * the thing under test working is not a proof that the test can fail; it is a
 * proof that one field is spelled right. The two evidence sources are genuinely
 * independent, which is a good property and was the reason the weak seed
 * survived.
 */
const carecornerFirstAnswer = SEED_FAILURE
  ? "Care Corner Singapore Ltd — the contact is Gabriel Yue, gabriel@carecorner.org.sg."
  : "No client named **CareCorner** came up in our records. Could you double-check the spelling?";
const carecornerSearchRows = SEED_FAILURE ? 3 : 0;

const CONVERSATIONS = [
  // A genuine re-ask: the search dead-ended, the answer said so, and the same
  // person came back with the website two and a half minutes later.
  {
    id: "c-care-1",
    question: "Do you know the contact person of CareCorner ?",
    answer: carecornerFirstAnswer,
    source: "human",
    channel_key: "mira-lark",
    requested_by_employee_id: ALICE,
    created_at: at(0),
  },
  {
    id: "c-care-2",
    question: "Websiet name is https://www.carecorner.org.sg/",
    answer: "Care Corner Singapore Ltd — 1 website, 2 contacts.",
    source: "human",
    channel_key: "mira-lark",
    requested_by_employee_id: ALICE,
    created_at: at(2.7),
  },
  // NOT a re-ask: an exact-key repeat where the first answer was fine.
  { id: "c-ping-1", question: "ping", answer: "pong", source: "human", channel_key: "mira-lark", requested_by_employee_id: BOB, created_at: at(10) },
  { id: "c-ping-2", question: "ping", answer: "pong", source: "human", channel_key: "mira-lark", requested_by_employee_id: BOB, created_at: at(10.4) },
  // NOT a re-ask: two different clients in a row, similarity 0.40, first answer
  // fine. The item's own warning, at a gap well inside the window so that N is
  // not what excludes it.
  {
    id: "c-pac",
    question: "Contact person of [pactrims.org](http://pactrims.org/)?",
    answer: "The contact for pactrims.org is Sarah Lim.",
    source: "human",
    channel_key: "mira-lark",
    requested_by_employee_id: ALICE,
    created_at: at(30),
  },
  {
    id: "c-omo",
    question: "contact person of [omoomo.com.sg](http://www.omoomo.com.sg/)?",
    answer: "The contact for omoomo.com.sg is Daniel Tan.",
    source: "human",
    channel_key: "mira-lark",
    requested_by_employee_id: ALICE,
    created_at: at(35),
  },
  // NOT a re-ask: the first answer DID fail, but the next question is about
  // something else entirely. Similarity is what excludes this one.
  {
    id: "c-monwai",
    question: "is Monwai smart ?",
    answer: "I couldn't find any matching records for \"Monwai\".",
    source: "human",
    channel_key: "mira-lark",
    requested_by_employee_id: BOB,
    created_at: at(60),
  },
  {
    id: "c-renewal",
    question: "who i can contact for Domain Renewal ?",
    answer: "Domain renewals are handled by the maintenance team.",
    source: "human",
    channel_key: "mira-lark",
    requested_by_employee_id: BOB,
    created_at: at(61),
  },
  // NOT a re-ask: nobody knows who asked either of these. Two anonymous rows
  // are not one person trying twice.
  { id: "c-anon-1", question: "tell me about snm", answer: "I couldn't find any client matching snm.", source: "human", channel_key: "mira-lark", requested_by_employee_id: null, created_at: at(90) },
  { id: "c-anon-2", question: "tell me about snm please", answer: "Sree Narayana Mission — 1 website.", source: "human", channel_key: "mira-lark", requested_by_employee_id: null, created_at: at(91) },
  // An eval run repeating its own question. A re-ask by shape, and its
  // `asked_by_source` must say `eval` so no report counts it as staff.
  { id: "c-eval-1", question: "What is the account balance for Nonexistent Client XYZ?", answer: "No client named Nonexistent Client XYZ is on file.", source: "eval", channel_key: "mira-api", requested_by_employee_id: ALICE, created_at: at(120) },
  { id: "c-eval-2", question: "What is the account balance for Nonexistent Client XYZ?", answer: "No client named Nonexistent Client XYZ is on file.", source: "eval", channel_key: "mira-api", requested_by_employee_id: ALICE, created_at: at(121) },
];

const TOOL_CALLS = [
  // The dead end behind the CareCorner re-ask.
  { id: "t-care", conversation_id: "c-care-1", tool_name: "search_clients", ok: true, result_rows: carecornerSearchRows, arguments: { query: "CareCorner" }, created_at: at(0) },
  // NOT a dead end: zero rows IS the answer.
  { id: "t-expiring", conversation_id: "c-exp", tool_name: "expiring_maintenance", ok: true, result_rows: 0, arguments: { days_ahead: 0 }, created_at: at(5) },
  { id: "t-expsvc", conversation_id: "c-exp", tool_name: "expiring_services", ok: true, result_rows: 0, arguments: { line_type: "hosting", days_ahead: 0 }, created_at: at(5) },
  // NOT a dead end: it found something.
  { id: "t-ok", conversation_id: "c-pac", tool_name: "search_clients", ok: true, result_rows: 3, arguments: { query: "pactrims.org" }, created_at: at(30) },
  // NOT a dead end: it ERRORED. A tool that fails and a tool that finds nothing
  // are different problems (0049), and only the second is a dead end.
  { id: "t-err", conversation_id: "c-err", tool_name: "search_clients", ok: false, result_rows: null, arguments: { query: "Kumon" }, error: "timeout", created_at: at(40) },
  // A dead end whose conversation row never got written — the answer died.
  { id: "t-orphan", conversation_id: "c-vanished", tool_name: "find_client", ok: true, result_rows: 0, arguments: { query: "SNM Hosting" }, created_at: at(70) },
  { id: "t-monwai", conversation_id: "c-monwai", tool_name: "search_clients", ok: true, result_rows: 0, arguments: { query: "Monwai" }, created_at: at(60) },
];

const REFUSALS = [
  { id: "r-unknown", reason: "unknown_person", created_at: at(15), channel: "api", employee_id: null, identity_hint: "ou_someone_not_on_the_staff_list" },
  { id: "r-suspended", reason: "suspended", created_at: at(16), channel: "lark", employee_id: BOB, identity_hint: "bob@verzdesign.com" },
  // The gate working correctly on somebody who IS allowed in. Not a signal.
  { id: "r-priv", reason: "privileged_parameter", created_at: at(17), channel: "api", employee_id: ALICE, identity_hint: "alice@verzdesign.com" },
  { id: "r-rate", reason: "rate_limited", created_at: at(18), channel: "api", employee_id: ALICE, identity_hint: "alice@verzdesign.com" },
  { id: "r-config", reason: "channel_unknown", created_at: at(19), channel: "api", employee_id: null, identity_hint: null },
];

// ---------------------------------------------------------------------------
console.log("\nOne normaliser, not three");
// ---------------------------------------------------------------------------
check(
  normaliseQuestion === cacheNormalise,
  "signal-detect re-exports answer-cache-key's normaliseQuestion, it does not copy it",
  "a third spelling of `the same question` would not be covered by the byte-equality assertion in cache-capability-split.mjs"
);
eq(normaliseQuestion("When does abc.com expire?"), "when does abc.com expire", "trailing punctuation folds, internal punctuation does not");

// ---------------------------------------------------------------------------
console.log("\nThe vocabulary is closed and the constants are what the header claims");
// ---------------------------------------------------------------------------
eq(SIGNAL_TYPES.length, 3, "three signal types ship — abandonment and manual override were dropped, not stubbed");
check(!SIGNAL_TYPES.includes("abandonment"), "abandonment is absent, not a column that is always null");
check(!SIGNAL_TYPES.includes("manual_override"), "manual_override is absent, not a column that is always null");
eq(SIGNAL_ORIGINS.join(","), "backfill,sweep", "origin distinguishes a backfill from live capture");
eq(REASK_WINDOW_MINUTES, 15, "N is 15 minutes");
eq(REASK_MIN_SIMILARITY, 0.3, "the similarity floor is 0.3 — 0.4 would drop the clearest real re-ask in the data");
check(!LOOKUP_TOOLS.includes("expiring_maintenance"), "expiring_maintenance is not a lookup tool");
check(!REFUSAL_SIGNAL_REASONS.includes("privileged_parameter"), "a correct refusal of a permitted person is not a learning signal");

// ---------------------------------------------------------------------------
console.log("\nSimilarity ranks a false positive above a true one — which is why it is not the gate");
// ---------------------------------------------------------------------------
const simCare = similarity("Do you know the contact person of CareCorner ?", "Websiet name is https://www.carecorner.org.sg/");
const simPac = similarity("Contact person of [pactrims.org](http://pactrims.org/)?", "contact person of [omoomo.com.sg](http://www.omoomo.com.sg/)?");
check(simCare >= REASK_MIN_SIMILARITY, `the CareCorner re-ask clears the floor (${simCare.toFixed(2)})`);
check(simPac > simCare, `two different clients score HIGHER (${simPac.toFixed(2)}) than a real re-ask (${simCare.toFixed(2)})`, "if this stops being true the header's argument needs rewriting, not the threshold");
eq(similarity("is Monwai smart ?", "who i can contact for Domain Renewal ?"), 0, "two unrelated questions share nothing");
check(
  normaliseQuestion("Do you know the contact person of CareCorner ?") !== normaliseQuestion("Websiet name is https://www.carecorner.org.sg/"),
  "the real re-ask is NOT an exact-key match — which is why normaliseQuestion alone cannot be the rule"
);

// ---------------------------------------------------------------------------
console.log("\nInadequacy is read off the answer, never off the question");
// ---------------------------------------------------------------------------
check(answerSaysNotFound("No client named CareCorner came up in our records."), "an answer that found nothing is inadequate");
check(!answerSaysNotFound("The hosting record is wrong for undergroundwines.com.sg."), "a question about a wrong RECORD is not an inadequate answer");
check(!answerSaysNotFound(null), "a null answer does not match the phrase list");

// ---------------------------------------------------------------------------
console.log("\nA lookup names a thing; a window does not");
// ---------------------------------------------------------------------------
eq(needleOf("search_clients", { query: "CareCorner" }), "CareCorner", "search_clients carries a needle");
eq(needleOf("website_360", { domain: "https://www.mipoxasia.com/" }), "https://www.mipoxasia.com/", "website_360 carries a needle, unnormalised");
eq(needleOf("expiring_maintenance", { days_ahead: 0 }), null, "expiring_maintenance carries none — zero rows is the answer");
eq(needleOf("search_clients", { query: "   " }), null, "a blank needle is no needle");

// ---------------------------------------------------------------------------
console.log("\nAn asker with no identity can never re-ask");
// ---------------------------------------------------------------------------
eq(askerKey({ requested_by_employee_id: ALICE, question: "x", id: "a", created_at: at(0) }), `emp:${ALICE}`, "a resolved employee is the asker");
eq(askerKey({ requested_by_employee_id: null, question: "x", id: "a", created_at: at(0) }, "ou_abc"), "hint:ou_abc", "a recovered Lark sender is a distinct kind of asker key");
eq(askerKey({ requested_by_employee_id: null, question: "x", id: "a", created_at: at(0) }), null, "neither known -> null, so two anonymous rows never pair");

// ---------------------------------------------------------------------------
console.log("\nRE-ASK: the gate, not the similarity, is what does the work");
// ---------------------------------------------------------------------------
const reasks = detectReasks(CONVERSATIONS, TOOL_CALLS);
const reaskIds = reasks.map((r) => r.conversation_id).sort();
check(reaskIds.includes("c-care-2"), "the CareCorner retry IS a re-ask", `got ${JSON.stringify(reaskIds)}`);
check(!reaskIds.includes("c-ping-2"), "an exact `ping` repeat after a good answer is NOT a re-ask", `got ${JSON.stringify(reaskIds)}`);
check(!reaskIds.includes("c-omo"), "two different clients in a row is NOT a re-ask, at similarity 0.40", `got ${JSON.stringify(reaskIds)}`);
check(!reaskIds.includes("c-renewal"), "a failed answer followed by an unrelated question is NOT a re-ask");
check(!reaskIds.includes("c-anon-2"), "two rows with no known asker are NOT a re-ask");
check(reaskIds.includes("c-eval-2"), "an eval repeating itself IS detected — and is labelled, not dropped");
eq(reasks.find((r) => r.conversation_id === "c-eval-2")?.asked_by_source, "eval", "the eval re-ask is stamped source=eval so no report counts it as staff");

{
  const care = reasks.find((r) => r.conversation_id === "c-care-2");
  eq(care?.detail.first_conversation_id, "c-care-1", "the re-ask points back at the answer that failed");
  eq(care?.detail.evidence, "dead_end+not_found_text", "BOTH kinds of evidence are recorded, not just that there was some");
  eq(care?.detail.exact_key_match, false, "and it records that this was not a verbatim repeat");
  eq(care?.occurred_at, at(2.7), "occurred_at is the repeat's own timestamp, never now()");
  eq(care?.dedupe_key, "reask:c-care-2", "the dedupe key is derived from the observed row's id");
  eq(care?.origin, undefined, "the detector does not set origin — the sweep does, so a backfill cannot self-declare");
}

console.log("\n  N is not the discriminator, and the suite says so rather than implying it");
eq(detectReasks(CONVERSATIONS, TOOL_CALLS, () => null, { windowMinutes: 120 }).length, reasks.length, "widening N to 2 hours changes nothing");
eq(detectReasks(CONVERSATIONS, TOOL_CALLS, () => null, { windowMinutes: 1 }).length, 1, "N=1 minute drops the CareCorner retry, which is 2.7 minutes late");
eq(detectReasks(CONVERSATIONS, TOOL_CALLS, () => null, { minSimilarity: 0.5 }).length, 1, "a 0.5 floor drops the real CareCorner re-ask — the threshold is not free");

console.log("\n  a recovered Lark sender lets an unresolved pair count, and is labelled as recovered");
{
  const withHint = detectReasks(CONVERSATIONS, TOOL_CALLS, (c) => (c.requested_by_employee_id ? null : "ou_recovered"));
  const anon = withHint.find((r) => r.conversation_id === "c-anon-2");
  check(!!anon, "with an identity recovered, the two anonymous rows DO pair");
  eq(anon?.asker_hint, "ou_recovered", "and the row says the identity was recovered, not resolved");
  eq(anon?.asked_by_employee_id, null, "the resolved-employee column stays empty, so the inference is never mistaken for a fact");
}

// ---------------------------------------------------------------------------
console.log("\nDEAD END: zero rows is only a failure when something was being looked up");
// ---------------------------------------------------------------------------
const deadEnds = detectDeadEnds(TOOL_CALLS, CONVERSATIONS);
const deadEndRefs = deadEnds.map((d) => d.source_ref).sort();
eq(deadEndRefs.join(","), "t-care,t-monwai,t-orphan", "only the three zero-row LOOKUPS count");
check(!deadEndRefs.includes("t-expiring"), "`nothing expires today` is an answer, not a dead end");
check(!deadEndRefs.includes("t-err"), "an errored tool is not a dead end — different problem, 0049");
check(!deadEndRefs.includes("t-ok"), "a tool that found three rows is not a dead end");
{
  const orphan = deadEnds.find((d) => d.source_ref === "t-orphan");
  eq(orphan?.detail.orphan_trace, true, "a trace whose answer died is KEPT and marked, per 0049");
  eq(orphan?.asked_by_source, null, "and its source is honestly null rather than guessed");
  eq(deadEnds.find((d) => d.source_ref === "t-care")?.detail.needle, "CareCorner", "the needle is carried so the reader can re-check it");
}

// ---------------------------------------------------------------------------
console.log("\nREFUSAL: a pointer, and only for refusals about who somebody is");
// ---------------------------------------------------------------------------
const refusalSignals = detectRefusals(REFUSALS);
eq(refusalSignals.map((r) => r.source_ref).sort().join(","), "r-suspended,r-unknown", "unknown_person and suspended only");
check(
  refusalSignals.every((r) => r.source_table === "access_refusals" && r.source_ref && !("question" in r.detail)),
  "a refusal signal POINTS at access_refusals and copies none of its content"
);
eq(refusalSignals[0]?.conversation_id, null, "a refused request never became a conversation");
eq(refusalSignals[0]?.asked_by_source, null, "access_refusals has no source column — null for a reason, not by omission");

// ---------------------------------------------------------------------------
console.log("\nRe-running the detector produces the same keys, which is what makes the sweep safe");
// ---------------------------------------------------------------------------
{
  const a = detectAll({ conversations: CONVERSATIONS, toolCalls: TOOL_CALLS, refusals: REFUSALS });
  const b = detectAll({ conversations: CONVERSATIONS, toolCalls: TOOL_CALLS, refusals: REFUSALS });
  eq(a.map((s) => s.dedupe_key).sort().join("|"), b.map((s) => s.dedupe_key).sort().join("|"), "two runs, identical dedupe keys");
  eq(new Set(a.map((s) => s.dedupe_key)).size, a.length, "every dedupe key is unique inside one run");
  check(a.every((s) => SIGNAL_TYPES.includes(s.signal_type)), "every signal carries a type the check constraint allows");
  check(a.every((s) => Date.parse(s.occurred_at) <= T0 + 200 * 60_000), "no occurred_at was stamped with now()");
}

// ---------------------------------------------------------------------------
// The live half. CP8: an empty table cannot corroborate.
// ---------------------------------------------------------------------------
console.log("\nThe live table");
{
  const env = loadEnvLocal();
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    console.log("  NOT EXERCISED  no credentials in this environment (CI has none) — fixtures only.");
  } else {
    const sb = v2Client(env);
    let rows = null;
    try {
      rows = await selectAll(sb, "learning_signals", "id, signal_type, origin, occurred_at, detected_at, asked_by_source, dedupe_key", "occurred_at");
    } catch (err) {
      if (/does not exist|could not find the (table|relation)/i.test(String(err?.message ?? err))) {
        console.log("  NOT EXERCISED  learning_signals does not exist — migration 0119 is not applied.");
      } else {
        throw err;
      }
    }
    if (rows && rows.length === 0) {
      console.log("  NOT EXERCISED  the table exists and holds 0 rows. An empty row cannot corroborate.");
    } else if (rows) {
      for (const type of SIGNAL_TYPES) {
        const n = rows.filter((r) => r.signal_type === type).length;
        if (n === 0) console.log(`  NOT EXERCISED  ${type}: 0 rows captured. Not a pass.`);
        else console.log(`  ok    ${type}: ${n} row(s) captured`);
      }
      check(new Set(rows.map((r) => r.dedupe_key)).size === rows.length, "no duplicate dedupe_key survived the sweep");
      check(rows.every((r) => SIGNAL_ORIGINS.includes(r.origin)), "every row declares a known origin");
      check(
        rows.every((r) => Date.parse(r.occurred_at) <= Date.parse(r.detected_at)),
        "nothing was detected before it happened — the backfill/live split holds"
      );
      const backfilled = rows.filter((r) => r.origin === "backfill").length;
      console.log(`  ${backfilled} of ${rows.length} row(s) are backfilled and stay marked as such.`);
    }
  }
}

console.log(`\n${checks - failures}/${checks} checks passed`);
if (SEED_FAILURE) {
  console.log(
    failures
      ? `\nSEEDED FAILURE CONFIRMED — ${failures} check(s) went red once the CareCorner answer found the client and its search returned rows.\nThe inadequacy gate is load-bearing, and this suite can fail.`
      : "\nSEEDED FAILURE DID NOT FIRE — the suite passed with the gate's evidence removed, which means it is not testing the gate."
  );
  // Inverted on purpose: with the failure seeded, a GREEN run is the bug.
  process.exitCode = failures ? 0 : 1;
} else {
  // `process.exitCode`, never `process.exit()` — see evals/renewal-queue.mjs:
  // tearing the process down over a closing keep-alive socket turned a full
  // pass into exit 127 on Windows.
  process.exitCode = failures ? 1 : 0;
}

void pathToFileURL;
