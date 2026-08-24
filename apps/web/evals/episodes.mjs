#!/usr/bin/env node
/**
 * THE EPISODE OUTCOME RULE, TESTED ON THE CASE THAT ALMOST GETS IT WRONG.
 *
 * ROADMAP 16.E.13, migration 0140.
 *
 *   node evals/episodes.mjs                  # fixtures, then the live table
 *   node evals/episodes.mjs --seed-failure    # PROVE this suite can fail
 *
 * ── THE PIVOTAL FIXTURES ─────────────────────────────────────────────────────
 *
 * `deriveOutcome` is `notFoundText OR deadEndCalls > 0`. An implementation
 * that only read one side would still pass every "obvious" fixture — a
 * conversation that is both confident AND fully populated, or both
 * not-found AND empty, looks the same to a detector reading only half the
 * evidence. So two fixtures isolate ONE signal each, with the OTHER signal
 * held deliberately clean:
 *
 *   c-pivot-tool   a confident-sounding answer, no not-found language at
 *                  all, whose sole search came back with zero rows. If
 *                  outcome only read the answer text, this would wrongly
 *                  read as 'answered'.
 *   c-pivot-text   an answer that says it found nothing, whose tool calls
 *                  all came back with real rows. If outcome only read the
 *                  tool calls, this would wrongly read as 'answered'.
 *
 * `--seed-failure` flips c-pivot-tool's search result count (0 -> 3 rows)
 * and c-pivot-text's answer wording (not-found -> confident) — corrupting
 * the DATA, not the assertions. The assertions stay written for the true,
 * non-seeded case, so the real function — still running its real logic —
 * now produces a different, correctly-computed-for-the-corrupted-data answer,
 * and the unchanged assertions go red. A green run under `--seed-failure`
 * would mean these checks are not actually reading the fixtures.
 *
 * ── WHY REAL EMAIL/DOMAIN FIXTURES DO NOT APPEAR HERE, UNLIKE signal-detect ──
 *
 * signal-detect.mjs's fixtures are lifted verbatim from the live ledger
 * because ITS whole argument is that the signal already sits in real data.
 * `deriveOutcome` is a smaller, purely mechanical function over fields
 * (`answer`, `ok`, `result_rows`, `tool_name`, `arguments`) whose behaviour
 * does not depend on any client's real name — a constructed fixture exercises
 * the same code path with less noise. The live section below still checks the
 * real table once 0140 is applied and backfilled.
 */
import { pathToFileURL } from "node:url";
import {
  deriveOutcome,
  buildEpisodes,
  EPISODE_OUTCOMES,
  EPISODE_ORIGINS,
  answerSaysNotFound,
  needleOf,
  LOOKUP_TOOLS,
} from "../lib/brain/episodes.ts";
import { answerSaysNotFound as directAnswerSaysNotFound } from "../lib/brain/signal-detect.ts";
import { loadEnvLocal, v2Client, selectAll } from "../scripts/corpus-measure.mjs";

const SEED_FAILURE = process.argv.includes("--seed-failure");

let checks = 0;
let failures = 0;
function check(ok, label, detail) {
  checks += 1;
  if (ok) console.log(`  ok    ${label}`);
  else {
    failures += 1;
    console.log(`  FAIL  ${label}${detail ? `\n        ${detail}` : ""}`);
  }
}
const eq = (a, b, label) => check(a === b, label, `expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);

// ---------------------------------------------------------------------------
console.log("\nConstants match what the migration's CHECK constraints allow");
// ---------------------------------------------------------------------------
eq(EPISODE_OUTCOMES.join(","), "answered,no_match", "two outcomes ship — a question's ending, not a task's success/failure");
eq(EPISODE_ORIGINS.join(","), "backfill,sweep", "origin distinguishes a backfill from live capture, same vocabulary as learning_signals");

// ---------------------------------------------------------------------------
console.log("\nOne dead-end rule, not two — episodes.ts re-exports signal-detect.ts, it does not copy it");
// ---------------------------------------------------------------------------
check(
  answerSaysNotFound === directAnswerSaysNotFound,
  "episodes.ts's answerSaysNotFound IS signal-detect.ts's, by reference",
  "a second copy of the not-found phrase list is how readFixtureDates() happened"
);
check(LOOKUP_TOOLS.includes("search_clients") && !LOOKUP_TOOLS.includes("expiring_maintenance"), "the reused LOOKUP_TOOLS list still excludes window-based tools");

// ---------------------------------------------------------------------------
console.log("\nBoth halves of the OR are independently load-bearing");
// ---------------------------------------------------------------------------
const T0 = Date.parse("2026-08-24T09:00:00.000Z");
const at = (m) => new Date(T0 + m * 60_000).toISOString();

const pivotToolRows = SEED_FAILURE ? 3 : 0;
const pivotTextAnswer = SEED_FAILURE
  ? "Zylo Consulting Pte Ltd — 2 plans, 1 hosting line."
  : 'I couldn\'t find any matching records for "Zylo".';

const CONVERSATIONS = [
  // Plain and clean: no not-found language, and (below) no tool calls at all.
  { id: "c-plain", answer: "Beauty Language Pte Ltd — 2 plans, 3 lines, 1 ticket.", created_at: at(0) },
  // Not-found text, no tool calls at all — the text alone must be enough.
  { id: "c-textonly", answer: "No client named Quorvex came up in our records.", created_at: at(1) },
  // A confident answer whose only tool call errored — an errored call is a
  // different problem from an empty one (0049) and must not count.
  { id: "c-errored", answer: "Kumon franchise records — 4 plans.", created_at: at(2) },
  // A confident answer whose only tool call was a WINDOW query (zero rows IS
  // the answer) — must stay 'answered'.
  { id: "c-window", answer: "Nothing is expiring in the next 7 days.", created_at: at(3) },
  // Several tool calls, only one of which is a genuine dead end — the count
  // must reflect exactly one, not zero and not three.
  {
    id: "c-mixed",
    answer: "Found the hosting line, but no matching SSL record for that domain.",
    created_at: at(4),
  },
  // PIVOTAL — isolates the tool-call signal. Answer text is deliberately
  // confident throughout; only the search result count changes with the seed.
  { id: "c-pivot-tool", answer: "Zylo Consulting Pte Ltd — 2 plans, 1 hosting line.", created_at: at(5) },
  // PIVOTAL — isolates the answer-text signal. Tool calls are deliberately
  // all populated throughout; only the answer wording changes with the seed.
  { id: "c-pivot-text", answer: pivotTextAnswer, created_at: at(6) },
];

const TOOL_CALLS = [
  { conversation_id: "c-errored", tool_name: "search_clients", ok: false, result_rows: null, arguments: { query: "Kumon" } },
  { conversation_id: "c-window", tool_name: "expiring_maintenance", ok: true, result_rows: 0, arguments: { days_ahead: 7 } },
  { conversation_id: "c-mixed", tool_name: "client_360", ok: true, result_rows: 4, arguments: { client_id: "x" } },
  { conversation_id: "c-mixed", tool_name: "website_360", ok: true, result_rows: 0, arguments: { domain: "no-ssl-here.com" } },
  { conversation_id: "c-pivot-tool", tool_name: "search_clients", ok: true, result_rows: pivotToolRows, arguments: { query: "Zylo" } },
  { conversation_id: "c-pivot-text", tool_name: "search_clients", ok: true, result_rows: 5, arguments: { query: "Zylo" } },
  // Interleaved calls for OTHER conversations, to prove buildEpisodes groups
  // by conversation_id rather than leaking the whole ledger into every row.
  { conversation_id: "c-plain", tool_name: "search_clients", ok: true, result_rows: 2, arguments: { query: "Beauty Language" } },
  { conversation_id: "unrelated-conversation", tool_name: "search_clients", ok: true, result_rows: 0, arguments: { query: "Nope" } },
];

const episodes = buildEpisodes(CONVERSATIONS, TOOL_CALLS);
const episodeFor = (id) => episodes.find((e) => e.conversation_id === id);

eq(episodes.length, CONVERSATIONS.length, "one episode per conversation, no more, no fewer");
check(!episodes.some((e) => e.conversation_id === "unrelated-conversation"), "an episode is never built for a conversation that was not in the input list");

eq(episodeFor("c-plain")?.outcome, "answered", "no not-found text, no dead end -> answered");
eq(episodeFor("c-plain")?.outcome_detail.dead_end_tool_calls, 0, "c-plain's own search found 2 rows, not a dead end");

eq(episodeFor("c-textonly")?.outcome, "no_match", "not-found text alone is enough, even with zero tool calls");
eq(episodeFor("c-textonly")?.outcome_detail.not_found_text, true, "detail records which evidence fired");

eq(episodeFor("c-errored")?.outcome, "answered", "an ERRORED tool call is not a dead end — different problem (0049)");
eq(episodeFor("c-errored")?.outcome_detail.dead_end_tool_calls, 0, "ok:false is excluded from the count entirely");

eq(episodeFor("c-window")?.outcome, "answered", "zero rows from a WINDOW tool (expiring_maintenance) is the answer, not a dead end");

eq(episodeFor("c-mixed")?.outcome, "no_match", "one genuine dead end among several calls is enough to flip the outcome");
eq(episodeFor("c-mixed")?.outcome_detail.dead_end_tool_calls, 1, "exactly the one website_360 zero-row lookup counts, not client_360's four rows");

console.log(`\n  pivotal fixtures (seed ${SEED_FAILURE ? "ON" : "off"} — c-pivot-tool sees ${pivotToolRows} row(s))`);
check(episodeFor("c-pivot-tool")?.outcome === "no_match", "c-pivot-tool: a confident-sounding answer over an EMPTY search is still no_match", `got ${episodeFor("c-pivot-tool")?.outcome}`);
check(episodeFor("c-pivot-text")?.outcome === "no_match", "c-pivot-text: not-found wording over a FULLY POPULATED search is still no_match", `got ${episodeFor("c-pivot-text")?.outcome}`);

// ---------------------------------------------------------------------------
console.log("\nbuildEpisodes never mutates its inputs, and is stable across two runs");
// ---------------------------------------------------------------------------
{
  const before = JSON.stringify(CONVERSATIONS);
  buildEpisodes(CONVERSATIONS, TOOL_CALLS);
  eq(JSON.stringify(CONVERSATIONS), before, "the conversation fixtures are untouched after a run");

  const a = buildEpisodes(CONVERSATIONS, TOOL_CALLS);
  const b = buildEpisodes(CONVERSATIONS, TOOL_CALLS);
  eq(
    a.map((e) => `${e.conversation_id}:${e.outcome}`).join("|"),
    b.map((e) => `${e.conversation_id}:${e.outcome}`).join("|"),
    "two runs over the same ledger produce identical outcomes — the sweep's upsert depends on this"
  );
  check(a.every((e) => Date.parse(e.occurred_at) <= T0 + 200 * 60_000), "no occurred_at was stamped with now() — every one is copied from its conversation");
}

// ---------------------------------------------------------------------------
console.log("\nderiveOutcome agrees with buildEpisodes for the same inputs — one rule, not two");
// ---------------------------------------------------------------------------
{
  const direct = deriveOutcome(CONVERSATIONS.find((c) => c.id === "c-mixed").answer, TOOL_CALLS.filter((t) => t.conversation_id === "c-mixed"));
  eq(direct.outcome, episodeFor("c-mixed").outcome, "calling deriveOutcome directly matches what buildEpisodes computed for the same conversation");
}

// ---------------------------------------------------------------------------
// The live half. CP8: an empty or missing table cannot corroborate.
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
      rows = await selectAll(
        sb,
        "episodes",
        "id, conversation_id, occurred_at, detected_at, origin, outcome, correction_source, corrected_at",
        "occurred_at"
      );
    } catch (err) {
      if (/does not exist|could not find the (table|relation)/i.test(String(err?.message ?? err))) {
        console.log("  NOT EXERCISED  episodes does not exist — migration 0140 is not applied yet.");
        console.log("  This lane was explicitly instructed not to run `supabase db push`; apply it");
        console.log("  at the wave boundary, then `npm run episodes:backfill` before re-running this.");
      } else {
        throw err;
      }
    }
    if (rows && rows.length === 0) {
      console.log("  NOT EXERCISED  the table exists and holds 0 rows. Run `npm run episodes:backfill`.");
    } else if (rows) {
      console.log(`  ok    episodes holds ${rows.length} row(s)`);
      check(new Set(rows.map((r) => r.conversation_id)).size === rows.length, "no conversation_id appears twice — the unique constraint is doing its job");
      check(rows.every((r) => EPISODE_ORIGINS.includes(r.origin)), "every row declares a known origin");
      check(rows.every((r) => EPISODE_OUTCOMES.includes(r.outcome)), "every row declares a known outcome");
      check(
        rows.every((r) => Date.parse(r.occurred_at) <= Date.parse(r.detected_at)),
        "nothing was detected before it happened — the backfill/live split holds"
      );
      const backfilled = rows.filter((r) => r.origin === "backfill").length;
      const corrected = rows.filter((r) => r.corrected_at).length;
      console.log(`  ${backfilled} of ${rows.length} row(s) are backfilled and stay marked as such.`);
      console.log(`  ${corrected} of ${rows.length} row(s) carry a correction — expected to be 0 until 16.E.9 ships a writer.`);
    }
  }
}

console.log(`\n${checks - failures}/${checks} checks passed`);
if (SEED_FAILURE) {
  console.log(
    failures
      ? `\nSEEDED FAILURE CONFIRMED — ${failures} check(s) went red once the pivotal fixtures' evidence was corrupted.\nBoth halves of the outcome rule are load-bearing.`
      : "\nSEEDED FAILURE DID NOT FIRE — the suite passed with corrupted evidence, which means the pivotal checks are not reading the fixtures."
  );
  // Inverted on purpose, same as signal-detect.mjs: with the failure seeded, a
  // GREEN run is the bug.
  process.exitCode = failures ? 0 : 1;
} else {
  // process.exitCode, never process.exit() — a torn-down process over an open
  // keep-alive socket has turned a full pass into a false failure on Windows
  // before (evals/renewal-queue.mjs).
  process.exitCode = failures ? 1 : 0;
}

void pathToFileURL;
