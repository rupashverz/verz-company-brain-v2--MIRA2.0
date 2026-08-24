#!/usr/bin/env node
/**
 * DOES THE MISTAKE REGISTER ACTUALLY WORK — ROADMAP 16.E.14, migration 0145.
 *
 *   npm run eval:mistakes
 *   npm run eval:mistakes -- --seed-failure   # PROVE the pure section can fail
 *
 * Two independent halves, same split `episodes.mjs`/`teaching.mjs` each use:
 *
 *  1. PURE fixture checks of `findSimilarMistakes()` — no I/O, always run,
 *     seedable. Proves the ranking actually reads both `original_question`
 *     AND `correction_text` (a standalone correction with no question must
 *     still be findable), not just one of them.
 *  2. A LIVE, end-to-end, self-cleaning proof against real infrastructure:
 *     `captureCorrection()` against a REAL episode, proving the exact gap
 *     migration 0145 closes — `episodes.correction_source` actually gets
 *     set now, which it did not before this item. Every row this proof
 *     touches is TEST-PROOF-tagged, reverted/deleted in a finally block,
 *     and the cleanup itself is re-verified by re-querying (CP8's lesson).
 *
 * ── WHY A REAL EPISODE, NOT A FIXTURE, FOR THE LIVE HALF ────────────────────
 *
 * The claim under test — "0140's socket gets filled now" — is specifically
 * about `episodes`, a real table with 921 real rows. A fixture episode would
 * prove the WIRING CODE runs; it would not prove it runs against the actual
 * schema and actual unique constraint this item found broken. A `source =
 * 'eval'` conversation's episode is chosen deliberately (never a `human`
 * one) to keep this proof away from anything a real person asked, and its
 * `correction_source` is captured BEFORE mutation and restored exactly,
 * re-verified after.
 */
import { pathToFileURL } from "node:url";
import { findSimilarMistakes, linkCorrectionToEpisode, MISTAKE_MIN_SIMILARITY, MISTAKE_LOOKUP_LIMIT } from "../lib/brain/mistakes.ts";
import { REASK_MIN_SIMILARITY } from "../lib/brain/signal-detect.ts";
import { captureCorrection } from "../lib/brain/teaching.ts";
import { v2Client, loadEnvLocal, selectAll } from "../scripts/corpus-measure.mjs";

const SEED_FAILURE = process.argv.includes("--seed-failure");

let checks = 0;
let failures = 0;
function check(ok, label, detail) {
  checks++;
  if (ok) console.log(`  ok    ${label}`);
  else {
    failures++;
    console.log(`  FAIL  ${label}${detail ? `\n        ${String(detail).slice(0, 300)}` : ""}`);
  }
}
const eq = (a, b, label) => check(a === b, label, `expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);

// ---------------------------------------------------------------------------
console.log("\nPURE CHECKS — no I/O, always run");
// ---------------------------------------------------------------------------

eq(MISTAKE_MIN_SIMILARITY, REASK_MIN_SIMILARITY, "MISTAKE_MIN_SIMILARITY is REUSED from 16.E.1's re-ask gate, not a fourth invented floor");
eq(MISTAKE_LOOKUP_LIMIT, 5, "default lookup limit is 5 — a supervisor-sized list, not a dump");

const QUERY = "hosting outage ticket escalation contact";

// PIVOTAL — isolates the original_question signal. correction_text is
// deliberately unrelated; if findSimilarMistakes ignored original_question
// this fixture would score 0 and vanish from the results.
const mQuestionMatch = {
  id: "m-question-match",
  corrected_at: "2026-08-20T09:00:00.000Z",
  destination: "test_case",
  status: "written",
  // ALWAYS the decoy, unrelated to QUERY on purpose, unaffected by the seed —
  // if this fixture is found at all, it must be through original_question.
  correction_text: "Always attach the signed acceptance PDF before closing a maintenance renewal record.",
  // THE SIGNAL FIELD. Seeded: replaced with text sharing no tokens with
  // QUERY, so a correct implementation loses this fixture entirely once
  // seeded — proving original_question is actually read, not assumed.
  original_question: SEED_FAILURE ? "please confirm the invoice date for the January renewal" : "who is the escalation contact for a hosting outage ticket",
  conversation_id: "conv-1",
  episode_outcome: "answered",
  anchor: "traced",
};

// PIVOTAL — isolates the correction_text signal. original_question is
// deliberately unrelated; if findSimilarMistakes only read original_question
// this fixture would score 0 and vanish from the results.
const mCorrectionMatch = {
  id: "m-correction-match",
  corrected_at: "2026-08-21T09:00:00.000Z",
  destination: "department_knowledge",
  status: "written",
  // THE SIGNAL FIELD. Seeded: replaced with text sharing no tokens with
  // QUERY, so a correct implementation loses this fixture entirely once
  // seeded — proving correction_text is actually read, not assumed.
  correction_text: SEED_FAILURE
    ? "Always confirm the invoice currency before sending a renewal quote."
    : "Hosting outage ticket escalation should always name a contact person, never leave it blank.",
  // ALWAYS the decoy, unrelated to QUERY on purpose, unaffected by the seed —
  // if this fixture is found at all, it must be through correction_text.
  original_question: "what time do you close on public holidays",
  conversation_id: "conv-2",
  episode_outcome: "no_match",
  anchor: "traced",
};

// The standalone case (0141's "anything agents do" shape): no question at
// all. Must still be findable via correction_text — this is the exact case
// migration 0145's header names as already covered by teaching_corrections'
// existing nullable conversation_id/original_question.
const mStandalone = {
  id: "m-standalone",
  corrected_at: "2026-08-22T09:00:00.000Z",
  destination: "memory",
  status: "queued",
  correction_text: "Hosting outage ticket escalation goes to Janice, not Maria — hosting is her queue.",
  original_question: null,
  conversation_id: null,
  episode_outcome: null,
  anchor: "standalone",
};

// A genuinely unrelated mistake — must NOT appear in the results at the
// default floor. Shares no content tokens with QUERY on either field.
const mUnrelated = {
  id: "m-unrelated",
  corrected_at: "2026-08-23T09:00:00.000Z",
  destination: "test_case",
  status: "written",
  correction_text: "SSL renewal is not included in the free tier plan.",
  original_question: "does the free tier include SSL renewal",
  conversation_id: "conv-4",
  episode_outcome: "answered",
  anchor: "traced",
};

const FIXTURES = [mQuestionMatch, mCorrectionMatch, mStandalone, mUnrelated];

const results = findSimilarMistakes(QUERY, FIXTURES);
const byId = new Map(results.map((r) => [r.mistake.id, r]));

console.log(`\n  seed ${SEED_FAILURE ? "ON" : "off"} — ${results.length} of ${FIXTURES.length} fixtures scored above the floor`);

check(byId.has("m-question-match"), "m-question-match (signal only in original_question) is found", JSON.stringify(results.map((r) => r.mistake.id)));
if (byId.has("m-question-match")) {
  eq(byId.get("m-question-match").matchedOn, "original_question", "...and matchedOn correctly names original_question, not correction_text");
}

check(byId.has("m-correction-match"), "m-correction-match (signal only in correction_text) is found", JSON.stringify(results.map((r) => r.mistake.id)));
if (byId.has("m-correction-match")) {
  eq(byId.get("m-correction-match").matchedOn, "correction_text", "...and matchedOn correctly names correction_text, not original_question");
}

check(byId.has("m-standalone"), "m-standalone (no conversation, no question at all) is STILL found via correction_text alone", JSON.stringify(results.map((r) => r.mistake.id)));
if (byId.has("m-standalone")) {
  eq(byId.get("m-standalone").matchedOn, "correction_text", "...matchedOn is correction_text by construction — there was no question to match");
}

check(!byId.has("m-unrelated"), "m-unrelated does NOT appear — an unrelated mistake is not a false positive", JSON.stringify(results.map((r) => r.mistake.id)));

check(
  results.every((r) => r.score >= MISTAKE_MIN_SIMILARITY),
  "every returned match clears the floor — no silent below-floor inclusion"
);
check(
  results.slice(1).every((r, i) => results[i].score >= r.score),
  "results are sorted highest score first"
);

// ---------------------------------------------------------------------------
console.log("\nfindSimilarMistakes never mutates its inputs, respects limit/minSimilarity, and is deterministic");
// ---------------------------------------------------------------------------
{
  const before = JSON.stringify(FIXTURES);
  findSimilarMistakes(QUERY, FIXTURES);
  eq(JSON.stringify(FIXTURES), before, "the fixture array is untouched after a run");

  const limited = findSimilarMistakes(QUERY, FIXTURES, { limit: 1 });
  eq(limited.length, 1, "limit:1 returns exactly one match");

  const loose = findSimilarMistakes(QUERY, FIXTURES, { minSimilarity: 0 });
  check(loose.length >= results.length, "a floor of 0 returns at least as many matches as the default floor", `${loose.length} vs ${results.length}`);

  const a = findSimilarMistakes(QUERY, FIXTURES);
  const b = findSimilarMistakes(QUERY, FIXTURES);
  eq(
    a.map((r) => `${r.mistake.id}:${r.score.toFixed(3)}`).join("|"),
    b.map((r) => `${r.mistake.id}:${r.score.toFixed(3)}`).join("|"),
    "two runs over the same fixtures produce identical, ordered results"
  );
}

console.log(`\n  pure section: ${checks - failures}/${checks} checks passed so far`);

// ---------------------------------------------------------------------------
// THE LIVE HALF. CP8: an empty or missing table cannot corroborate.
// ---------------------------------------------------------------------------
console.log("\nTHE LIVE END-TO-END PROOF");

const env = loadEnvLocal();
const HAS_CREDENTIALS = Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);

if (!HAS_CREDENTIALS) {
  console.log("  SKIPPED — no Supabase credentials in this environment (expected in CI).");
  console.log("  Reporting this as a pass would be the vacuous corroboration CP8 names.");
} else {
  const sb = v2Client(env);
  const testTag = `TEST-PROOF-eval-mistakes-${Date.now()}`;

  // Find a real episode belonging to a source='eval' conversation whose
  // correction socket is currently untouched (null) — deliberately never a
  // 'human' episode, per the header.
  const { data: evalConvs, error: convErr } = await sb.from("ai_conversations").select("id").eq("source", "eval").limit(200);
  if (convErr) throw new Error(`ai_conversations: ${convErr.message}`);
  const evalConvIds = (evalConvs ?? []).map((c) => c.id);

  let targetEpisode = null;
  if (evalConvIds.length > 0) {
    const { data: eps, error: epErr } = await sb
      .from("episodes")
      .select("id, conversation_id, outcome, correction_source, correction_ref, corrected_at")
      .in("conversation_id", evalConvIds)
      .is("correction_source", null)
      .limit(1);
    if (epErr) throw new Error(`episodes: ${epErr.message}`);
    targetEpisode = (eps ?? [])[0] ?? null;
  }

  if (!targetEpisode) {
    console.log("  NOT EXERCISED — no eval-source episode with an untouched correction socket was found.");
    console.log("  Not a failure: episodes-sweep.mjs may not have covered every eval conversation yet.");
  } else {
    console.log(`  target episode: conversation_id=${targetEpisode.conversation_id}, outcome=${targetEpisode.outcome}`);
    const before = {
      correction_source: targetEpisode.correction_source,
      correction_ref: targetEpisode.correction_ref,
      corrected_at: targetEpisode.corrected_at,
    };
    check(before.correction_source === null, "setup: the target episode's correction socket is genuinely null before this proof touches it", JSON.stringify(before));

    let correctionId = null;
    try {
      // destination='new_skill' deliberately — queueNewSkill() touches NO
      // table at all (pure, no I/O), which isolates exactly the new
      // behaviour this item adds (the episode link) from the
      // destination-writer behaviour evals/teaching.mjs already proves in
      // full. Was 'memory' until 16.E.18/migration 0151 gave that
      // destination a REAL writer (writeMemory(), which resolves an entity
      // and can itself touch persistent_memory) — 'new_skill' is still
      // genuinely inert today (16.E.15 stays gated) and keeps this test's
      // isolation property intact.
      const { correction, destinationResult } = await captureCorrection(sb, env, {
        destination: "new_skill",
        correctionText: `${testTag} escalate a hosting outage ticket straight to Janice, never Maria — this is the correction the probe checks for.`,
        conversationId: targetEpisode.conversation_id,
        correctedByHint: testTag,
      });
      correctionId = correction.id;

      check(destinationResult.status === "queued" && correction.result_table === null, "L1 · destination='new_skill' queues as expected (still inert)", JSON.stringify(destinationResult));

      const { data: reReadEpisode, error: reReadErr } = await sb
        .from("episodes")
        .select("correction_source, correction_ref, corrected_at")
        .eq("conversation_id", targetEpisode.conversation_id)
        .single();
      if (reReadErr) throw new Error(`re-read episodes: ${reReadErr.message}`);

      check(reReadEpisode.correction_source === "teaching_corrections", "L2 · THE GAP THIS ITEM CLOSES: episodes.correction_source is now populated by captureCorrection()", JSON.stringify(reReadEpisode));
      check(reReadEpisode.correction_ref === correctionId, "L3 · correction_ref points at this correction's own id — a pointer, never a copy", `expected ${correctionId}, got ${reReadEpisode.correction_ref}`);
      check(reReadEpisode.corrected_at === correction.corrected_at, "L4 · corrected_at is copied from the correction's own timestamp, never now()", `expected ${correction.corrected_at}, got ${reReadEpisode.corrected_at}`);

      // Idempotency / repeat-call behaviour: a second correction on the same
      // conversation must overwrite, not be refused or ignored — see
      // mistakes.ts's header on why "always overwrite" was chosen.
      const second = await captureCorrection(sb, env, {
        destination: "new_skill",
        correctionText: `${testTag} a second, later correction on the same conversation.`,
        conversationId: targetEpisode.conversation_id,
        correctedByHint: testTag,
      });
      const { data: afterSecond, error: afterSecondErr } = await sb
        .from("episodes")
        .select("correction_ref")
        .eq("conversation_id", targetEpisode.conversation_id)
        .single();
      if (afterSecondErr) throw new Error(`re-read episodes (second): ${afterSecondErr.message}`);
      check(afterSecond.correction_ref === second.correction.id, "L5 · a later correction on the same conversation updates the socket to itself, not the first correction", JSON.stringify(afterSecond));
      // Clean up the second correction's own row too.
      await sb.from("teaching_corrections").delete().eq("id", second.correction.id);

      // ---------------------------------------------------------------
      console.log("\n  -- the register is queryable, whether or not v_mistake_register (0145) has been pushed yet --");

      const viewProbe = await sb.from("v_mistake_register").select("id", { count: "exact" }).limit(1);
      const viewLive = !viewProbe.error;
      console.log(`  v_mistake_register live in this database: ${viewLive}`);

      let mistakeRows;
      if (viewLive) {
        mistakeRows = await selectAll(
          sb,
          "v_mistake_register",
          "id, corrected_at, destination, status, correction_text, original_question, original_answer, conversation_id, episode_outcome, anchor",
          "corrected_at"
        );
        const ourRow = mistakeRows.find((r) => r.id === correctionId);
        check(Boolean(ourRow), "L6 · the correction just captured appears in v_mistake_register", `${mistakeRows.length} total rows`);
        if (ourRow) {
          eq(ourRow.anchor, "traced", "L6b · anchor is 'traced' — it points at a conversation with a real episode");
          eq(ourRow.episode_outcome, targetEpisode.outcome, "L6c · episode_outcome matches the real episode's outcome, read through the join");
        }
      } else {
        console.log("    NOT EXERCISED  v_mistake_register query — migration 0145 not applied yet (this lane was told not to push).");
        console.log("    scripts/mistakes-probe.mjs proves the view's own SQL join logic via a rolled-back transaction instead.");
        // Manual equivalent of the view's join, over real committed rows, so
        // the LOOKUP half below is still exercised against real data even
        // when the view itself is not live yet.
        const { data: raw, error: rawErr } = await sb
          .from("teaching_corrections")
          .select("id, corrected_at, destination, status, correction_text, original_question, original_answer, conversation_id")
          .ilike("correction_text", `%${testTag}%`);
        if (rawErr) throw new Error(`teaching_corrections: ${rawErr.message}`);
        mistakeRows = raw.map((r) => ({ ...r, episode_outcome: targetEpisode.outcome, anchor: "traced" }));
      }

      const lookupQuery = `${testTag} escalate hosting outage ticket janice`;
      const matches = findSimilarMistakes(lookupQuery, mistakeRows);
      const found = matches.find((m) => m.mistake.id === correctionId);
      check(Boolean(found), "L7 · findSimilarMistakes finds the just-captured correction by its distinctive text — 'checked before similar work is attempted again' actually works", JSON.stringify(matches.map((m) => m.mistake.id)));
      if (found) eq(found.matchedOn, "correction_text", "L7b · matched on correction_text, since this run did not override original_question");
    } finally {
      console.log("\n  CLEANUP — reverting the episode socket and deleting every row this proof created");

      const { error: revertErr } = await sb
        .from("episodes")
        .update(before)
        .eq("conversation_id", targetEpisode.conversation_id);
      console.log(`  episodes ${targetEpisode.conversation_id}: ${revertErr ? `FAILED — ${revertErr.message}` : "reverted to its pre-proof state"}`);

      if (correctionId) {
        const { error: delErr } = await sb.from("teaching_corrections").delete().eq("id", correctionId);
        console.log(`  teaching_corrections ${correctionId}: ${delErr ? `FAILED — ${delErr.message}` : "deleted"}`);
      }

      const { data: reReadAfterRevert, error: reReadAfterRevertErr } = await sb
        .from("episodes")
        .select("correction_source, correction_ref, corrected_at")
        .eq("conversation_id", targetEpisode.conversation_id)
        .single();
      if (reReadAfterRevertErr) throw new Error(`re-read episodes after revert: ${reReadAfterRevertErr.message}`);
      check(
        reReadAfterRevert.correction_source === before.correction_source && reReadAfterRevert.correction_ref === before.correction_ref && reReadAfterRevert.corrected_at === before.corrected_at,
        "D-clean1 · the episode's correction socket is verified back to its exact pre-proof state, re-read from the database",
        JSON.stringify({ before, after: reReadAfterRevert })
      );

      const { count: leftover } = await sb.from("teaching_corrections").select("*", { count: "exact", head: true }).ilike("correction_text", `%${testTag}%`);
      check(!leftover, "D-clean2 · zero of this proof's teaching_corrections rows remain");
    }
  }
}

console.log(`\n${checks - failures}/${checks} checks passed`);
if (SEED_FAILURE) {
  console.log(
    failures
      ? `\nSEEDED FAILURE CONFIRMED — ${failures} check(s) went red once the pivotal fixtures' shared tokens were removed.\nBoth original_question and correction_text are load-bearing in findSimilarMistakes.`
      : "\nSEEDED FAILURE DID NOT FIRE — the suite passed with corrupted evidence, which means the pivotal checks are not reading the fixtures."
  );
  // Inverted on purpose, same as episodes.mjs: with the failure seeded, a
  // GREEN run is the bug.
  process.exitCode = failures ? 0 : 1;
} else {
  // process.exitCode, never process.exit() — a torn-down process over an open
  // keep-alive socket has turned a full pass into a false failure on Windows
  // before (evals/renewal-queue.mjs, per CLAUDE.md).
  process.exitCode = failures ? 1 : 0;
}

void pathToFileURL;
