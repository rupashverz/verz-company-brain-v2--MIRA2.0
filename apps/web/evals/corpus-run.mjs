#!/usr/bin/env node
/**
 * Run the golden corpus against the DEPLOYED API and report pass/fail with
 * coverage. ROADMAP 16.A.1, migration 0105.
 *
 *   npm run eval:corpus                        # the graded set, live
 *   npm run eval:corpus -- --label ai-sdk      # name the run being compared
 *   npm run eval:corpus -- --all               # graded + ungraded (slow, ~155 calls)
 *   npm run eval:corpus -- --filter carecorner # one shape
 *   npm run eval:corpus -- --limit 5
 *   npm run eval:corpus -- --repeats 3         # force 3 runs on every question
 *   npm run eval:corpus -- --dry-run           # resolve everything, ask nothing
 *   npm run eval:corpus -- --self-test         # prove the verdict, offline
 *   npm run eval:corpus -- --from-catalogue    # before 0105 is applied
 *
 * ── WHAT IT IS FOR ──────────────────────────────────────────────────────────
 *
 * One question: **when a component is swapped, did answers get worse?** Run it
 * with `--label baseline`, swap the reasoner or the model, run it again with
 * `--label ai-sdk`, and compare two rows in `corpus_runs`. 16.A.3 and 16.C.1
 * are gated on this existing.
 *
 * Against the LIVE deployed API, never a local reimplementation — the same
 * discipline as every eval and sync script here: verify by executing the real
 * thing. `source: "eval"` so the spend still reaches the cap (0098 is explicit
 * that an eval spends real money) while adoption does not count it.
 *
 * ── CP8 IS THE POINT, NOT A DETAIL ──────────────────────────────────────────
 *
 * **An empty row cannot corroborate.** A run over zero gradeable questions has
 * demonstrated nothing, and printing "0 failed, all good" would be exactly the
 * failure this repo has hit five times — unrated feedback folded into neutral,
 * an empty row corroborating a merge, an erroring tool looking like an empty
 * one, a blinded detector reading as a clean run, a coverage-free total in the
 * money path. So `verdictOf()` in lib/brain/corpus-expectations.ts decides
 * NOT_EXERCISED **before** it looks at the failure count, and `--self-test`
 * proves it with no network and no database.
 *
 * There are three distinct ways to end up with nothing exercised, and all three
 * report NOT_EXERCISED rather than PASS:
 *   1. no selected question carries a human or derived expectation
 *   2. every expectation failed to RESOLVE (an ambiguous expiry, a client that
 *      now matches two rows)
 *   3. nothing was actually asked — `--dry-run`, or every request errored
 *
 * ── PRIOR RUNS DO NOT MOVE THE VERDICT ──────────────────────────────────────
 *
 * Baselines are compared and reported as `baseline_drift`, which is genuinely
 * useful — an answer that changed after a model swap is worth reading. It is
 * never a pass and never a fail, because nobody has said the old answer was
 * right. The one that matters: `71bfc46c` is MIRA insisting a real client does
 * not exist.
 */
import { pathToFileURL } from "node:url";
import { loadEnvLocal, v2Client, normaliseQuestion, selectAll } from "../scripts/corpus-measure.mjs";
import { buildCorpus } from "../scripts/corpus-seed.mjs";
import { resolveAssertion, evaluate, verdictOf, exitCodeOf } from "../lib/brain/corpus-expectations.ts";

const argv = process.argv.slice(2);
const has = (f) => argv.includes(`--${f}`);
const flag = (f, d = null) => {
  const i = argv.indexOf(`--${f}`);
  return i === -1 ? d : argv[i + 1] ?? d;
};

// ───────────────────────────────────────────────────────────────────────────
// --self-test: the CP8 proof. No network, no database, no credentials.
// ───────────────────────────────────────────────────────────────────────────

function selfTest() {
  const cases = [
    {
      what: "nothing gradeable at all",
      tally: { gradeable: 0, exercised: 0, passed: 0, failed: 0 },
      expect: "NOT_EXERCISED",
      why: "the corpus selected no question with a human or derived expectation",
    },
    {
      what: "gradeable, but nothing was asked (--dry-run)",
      tally: { gradeable: 24, exercised: 0, passed: 0, failed: 0 },
      expect: "NOT_EXERCISED",
      why: "expectations resolved but no answer was ever obtained",
    },
    {
      what: "THE TRAP: zero failures over zero checks",
      tally: { gradeable: 0, exercised: 0, passed: 0, failed: 0 },
      expect: "NOT_EXERCISED",
      why: "`failed === 0` is true here, and a naive runner would print PASS",
    },
    {
      what: "exercised but every check was unresolved",
      tally: { gradeable: 0, exercised: 0, passed: 0, failed: 0 },
      expect: "NOT_EXERCISED",
      why: "an ambiguous expiry resolves to nothing, so nothing was proved",
    },
    {
      what: "one real pass",
      tally: { gradeable: 1, exercised: 1, passed: 1, failed: 0 },
      expect: "PASS",
      why: "something was checked and it held",
    },
    {
      what: "a failure among passes",
      tally: { gradeable: 24, exercised: 24, passed: 23, failed: 1 },
      expect: "FAIL",
      why: "one regression is a failing run",
    },
    {
      what: "asked, but every answer errored",
      tally: { gradeable: 24, exercised: 0, passed: 0, failed: 0 },
      expect: "NOT_EXERCISED",
      why: "an outage is not a green run",
    },
  ];

  console.log("\nCP8 — an empty row cannot corroborate. Proving the verdict function.\n");
  let bad = 0;
  for (const c of cases) {
    const got = verdictOf(c.tally);
    const ok = got === c.expect;
    if (!ok) bad++;
    console.log(
      `  ${ok ? "pass" : "FAIL"}  ${c.what}\n` +
        `        gradeable=${c.tally.gradeable} exercised=${c.tally.exercised} ` +
        `passed=${c.tally.passed} failed=${c.tally.failed} -> ${got} (expected ${c.expect})\n` +
        `        ${c.why}`
    );
  }

  // And the other half of CP8, one level down: an assertion whose needles never
  // resolved must THROW rather than vacuously pass.
  let threw = false;
  try {
    evaluate({ kind: "contains_any", needles: [] }, "any answer at all");
  } catch {
    threw = true;
  }
  console.log(
    `  ${threw ? "pass" : "FAIL"}  an unresolved assertion refuses to be evaluated\n` +
      "        an empty needle list would otherwise pass every answer, silently"
  );
  if (!threw) bad++;

  console.log(`\n${bad === 0 ? "All verdict cases correct." : `${bad} FAILED`}\n`);
  process.exit(bad === 0 ? 0 : 1);
}

// ───────────────────────────────────────────────────────────────────────────

async function loadCorpus(sb) {
  // Normal path: read what the seeder wrote. Falls back to building it from the
  // same modules the seeder uses when 0105 has not been applied yet — not a
  // second source of truth, the same function with a second caller.
  if (has("from-catalogue")) {
    const built = await buildCorpus(sb);
    return {
      persisted: false,
      items: built.questions.map((q) => ({
        id: null,
        question_key: q.question_key,
        question: q.question,
        status: q.status,
        ask_count: q.ask_count,
        expectations: built.expectations
          .filter((e) => e.key === q.question_key)
          .map((e) => ({ id: null, ...e.row })),
      })),
    };
  }

  // selectAll, not .select(): a plain select caps at 1000 rows with no error
  // and no warning. 155 questions today, but the corpus grows every time the
  // seeder runs, and the failure would be a silently shortened suite reporting
  // a clean pass over the half it still remembered.
  let qs;
  try {
    qs = await selectAll(sb, "corpus_questions", "id, question_key, question, status, ask_count", "ask_count");
  } catch (err) {
    throw new Error(
      `${err instanceof Error ? err.message : String(err)}\n` +
        "If migration 0105 has not been applied yet, run with --from-catalogue."
    );
  }
  qs.reverse(); // selectAll orders ascending; most-asked first is the useful order.
  const exps = await selectAll(
    sb,
    "corpus_expectations",
    "id, question_id, grade_source, counts_as_correctness, assertion, why, baseline_answer, baseline_conversation_id",
    "created_at"
  );

  const byQ = new Map();
  for (const e of exps) {
    if (!byQ.has(e.question_id)) byQ.set(e.question_id, []);
    byQ.get(e.question_id).push(e);
  }
  return {
    persisted: true,
    items: qs.map((q) => ({ ...q, expectations: byQ.get(q.id) ?? [] })),
  };
}

async function main() {
  if (has("self-test")) return selfTest();

  const env = loadEnvLocal();
  const sb = v2Client(env);

  const baseUrl = env.BRAIN_BASE_URL || env.BRAIN_URL || "https://verz-company-brain-v2.vercel.app";
  const serviceToken = env.BRAIN_SERVICE_TOKEN;
  const DRY = has("dry-run");
  if (!DRY && !serviceToken) throw new Error("BRAIN_SERVICE_TOKEN not found in .env.local");

  const label = flag("label", "run");
  const filter = flag("filter");
  const limit = Number(flag("limit", 0));
  const forcedRepeats = Number(flag("repeats", 0));
  const maxAttempts = forcedRepeats > 0 ? forcedRepeats : 3;

  const corpus = await loadCorpus(sb);

  // Selection. Default is the graded set: `--all` adds the ungraded questions,
  // which triples the cost and proves nothing extra about correctness — it is
  // for refreshing baselines, not for gating.
  let selected = corpus.items.filter((q) => q.status !== "excluded");
  if (!has("all")) selected = selected.filter((q) => q.status === "graded");
  if (filter) {
    const f = normaliseQuestion(filter);
    selected = selected.filter((q) => q.question_key.includes(f));
  }
  if (limit > 0) selected = selected.slice(0, limit);

  console.log(`\nGolden corpus — ${label}`);
  console.log(`  target      ${baseUrl}${DRY ? "  (DRY RUN — nothing will be asked)" : ""}`);
  console.log(`  source      ${corpus.persisted ? "corpus_questions" : "catalogue (0105 not applied — results not persisted)"}`);
  console.log(`  carried     ${corpus.items.length}`);
  console.log(`  selected    ${selected.length}${filter ? `  (filter: ${filter})` : ""}`);
  console.log(
    `  repeats     ${
      forcedRepeats > 0
        ? `${forcedRepeats} runs on every question, majority verdict`
        : `1 per question, escalating to ${maxAttempts} and a majority verdict on failure`
    }\n`
  );

  const results = [];
  let gradeable = 0;
  let exercised = 0;
  let passed = 0;
  let failed = 0;
  let unresolved = 0;
  let baselineCompared = 0;
  let baselineChanged = 0;

  for (const q of selected) {
    // A `counts_as_correctness` expectation is what makes a question gradeable.
    // On the --from-catalogue path the generated column does not exist, so it is
    // derived from grade_source — the same rule the column encodes.
    const truth = q.expectations.find((e) =>
      e.counts_as_correctness ?? ["human", "derived"].includes(e.grade_source)
    );
    const baseline = q.expectations.find((e) => e.grade_source === "prior_run");

    let resolved = null;
    if (truth) {
      try {
        resolved = await resolveAssertion(sb, truth.assertion);
      } catch (err) {
        resolved = { ok: false, reason: err instanceof Error ? err.message : String(err) };
      }
      if (resolved.ok) gradeable++;
    }

    // Nothing to learn from asking a question with neither a resolvable
    // expectation nor a baseline — and each ask costs real money.
    if ((!truth || !resolved?.ok) && !baseline) {
      if (truth) {
        unresolved++;
        results.push({ q, outcome: "unresolved", detail: resolved?.reason ?? "unresolved", grade: truth.grade_source });
        console.log(`  ....  ${q.question.slice(0, 74)}\n        NOT EXERCISED: ${resolved?.reason}`);
      } else {
        results.push({ q, outcome: "skipped", detail: "no expectation and no baseline" });
      }
      continue;
    }

    if (DRY) {
      results.push({ q, outcome: "skipped", detail: "dry run — not asked", grade: truth?.grade_source });
      console.log(`  ....  ${q.question.slice(0, 74)}\n        would ask; expectation ${resolved?.ok ? "resolves" : "does not resolve"}`);
      continue;
    }

    // ── ONE RUN IS A COIN TOSS, NOT A VERDICT ────────────────────────────
    //
    // Lifted deliberately from `evals/v1-questions.mjs`, which learned it the
    // expensive way: identical questions measured 21.0s to 51.0s, answers vary
    // the same way, and `find_client` was nearly reverted on a single 8/9 that
    // turned out to be a broken assertion. **A flaky pass is the same coin
    // landing the other way**, and an eval people learn to discount is worse
    // than no eval.
    //
    // Escalate-on-doubt, not blanket repeats: a clean pass costs one call, a
    // FAILURE is re-run and decided by majority. Asymmetric on purpose, and
    // worth being honest about — it catches false failures, not false passes.
    // `--repeats N` forces N runs on every question for when the stronger
    // guarantee is wanted, e.g. before trusting a swapped model. The header
    // prints which mode ran, because "24/24" means different things under each.
    const askOnce = async () => {
      const t0 = Date.now();
      try {
        const res = await fetch(`${baseUrl}/api/brain/ask`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-brain-service-token": serviceToken },
          body: JSON.stringify({ question: q.question, channel: "api", source: "eval" }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
        const data = await res.json();
        return {
          answer: data.answer ?? "",
          conversationId: data.conversationId ?? null,
          // The route already says when a turn did not exercise what was being
          // tested — an introduction answered from stored text with no model
          // call. Honour it rather than scoring a canned string.
          notExercisedNote: data.promptVersionApplied === false ? data.promptVersionNote : null,
          error: null,
          latencyMs: Date.now() - t0,
        };
      } catch (e) {
        return {
          answer: "",
          conversationId: null,
          notExercisedNote: null,
          error: e instanceof Error ? e.message : String(e),
          latencyMs: Date.now() - t0,
        };
      }
    };

    const attempts = [];
    for (let n = 1; n <= maxAttempts; n++) {
      const a = await askOnce();
      // Only a gradeable question can be judged pass/fail per attempt; a
      // baseline comparison is not a verdict, so it never escalates.
      //
      // A TRANSPORT ERROR COUNTS AS A FAILED ATTEMPT, not as "no verdict", so
      // it escalates. A single 500 from a cold serverless function would
      // otherwise end the question on one try — and the run would then report
      // `error` for something that answers fine on the retry, which is the
      // false failure this whole block exists to stop. If every attempt errors
      // the question is still reported as `error` and counted in neither
      // `passed` nor `failed`, so an outage lands on NOT_EXERCISED rather than
      // on FAIL.
      const gradeable_ = Boolean(truth && resolved?.ok);
      a.passed = !gradeable_ || a.notExercisedNote
        ? null
        : a.error
          ? false
          : evaluate(resolved.assertion, a.answer).ok;
      attempts.push(a);
      // ONLY A CLEAN **FIRST** PASS STOPS EARLY — and getting this wrong
      // produced a false failure on the first full run.
      //
      // The first version broke on ANY pass, so a question that failed then
      // passed stopped at two votes, and `passes > votes/2` is `1 > 1` —
      // false. A tie resolved as FAIL, which is precisely the false failure
      // escalation exists to prevent. "When is SNM Hosting expiring ?" was
      // reported FAIL at 1/2 while being right half the time.
      //
      // `v1-questions.mjs` has the correct form (`if (attempts[0].passed)
      // break`) and this was a paraphrase of it rather than a copy. Once
      // escalation starts, it runs to an ODD number of votes so a majority
      // always exists.
      const cleanFirstPass = attempts.length === 1 && (a.passed === true || a.passed === null);
      if (forcedRepeats === 0 && cleanFirstPass) break;
      if (attempts.length > 1) console.log(`        run ${attempts.length}: ${a.passed ? "PASS" : "FAIL"} (${a.latencyMs}ms)`);
    }

    const votes = attempts.filter((a) => a.passed !== null);
    const passes = votes.filter((a) => a.passed).length;
    const majority = votes.length > 0 ? passes > votes.length / 2 : null;
    // Report the attempt that AGREES with the verdict, so "expected / got"
    // below shows what actually went wrong rather than a run that succeeded.
    const rep = attempts.find((a) => a.passed === majority) ?? attempts[attempts.length - 1];
    const latencyMs = Math.round(attempts.reduce((s, a) => s + a.latencyMs, 0) / attempts.length);
    const { answer, conversationId, error, notExercisedNote } = rep;
    const split = votes.length > 1 ? ` [${passes}/${votes.length} runs]` : "";

    if (error) {
      results.push({ q, outcome: "error", detail: error, latencyMs, grade: truth?.grade_source });
      console.log(`  ERR   ${q.question.slice(0, 74)}\n        ${error}`);
      continue;
    }

    if (notExercisedNote) {
      results.push({ q, outcome: "unresolved", detail: notExercisedNote, latencyMs, answer, conversationId });
      unresolved++;
      console.log(`  ....  ${q.question.slice(0, 74)}\n        NOT EXERCISED: ${notExercisedNote}`);
      continue;
    }

    if (truth && resolved?.ok) {
      exercised++;
      const v = evaluate(resolved.assertion, answer);
      if (majority) passed++;
      else failed++;
      results.push({
        q,
        expectationId: truth.id,
        grade: truth.grade_source,
        outcome: majority ? "pass" : "fail",
        detail: (majority ? v.detail : `${truth.why} — ${v.detail}`) + split,
        latencyMs,
        answer,
        conversationId,
      });
      console.log(
        `  ${majority ? "pass" : "FAIL"}  ${q.question.slice(0, 74)}  [${truth.grade_source}, ${latencyMs}ms]${split}` +
          (majority ? "" : `\n        expected: ${truth.why}\n        got:      ${v.detail}`)
      );
      // A verdict that was not unanimous is information, not a clean tick.
      if (votes.length > 1 && passes !== 0 && passes !== votes.length) {
        console.log(`        NOT UNANIMOUS — ${passes} of ${votes.length} runs agreed. The answer is unstable here.`);
      }
      continue;
    }

    // Baseline only. Information, never a verdict.
    baselineCompared++;
    const changed = (baseline.baseline_answer ?? "").trim() !== answer.trim();
    if (changed) baselineChanged++;
    results.push({
      q,
      expectationId: baseline.id,
      grade: "prior_run",
      outcome: changed ? "baseline_drift" : "baseline_match",
      detail: changed ? `differs from ${baseline.baseline_conversation_id}` : "identical to the recorded baseline",
      latencyMs,
      answer,
      conversationId,
    });
    console.log(`  ~~~~  ${q.question.slice(0, 74)}  [baseline ${changed ? "DRIFT" : "match"}, ${latencyMs}ms]`);
  }

  const verdict = verdictOf({ gradeable, exercised, passed, failed });

  // ── report. Coverage travels with the score, per 16.A.9 ───────────────────
  console.log("");
  console.log(`  carried            ${corpus.items.length}`);
  console.log(`  selected           ${selected.length}`);
  console.log(`  gradeable          ${gradeable}   (a human or derived expectation that resolved)`);
  console.log(`  exercised          ${exercised}   (actually asked and checked)`);
  console.log(`  passed             ${passed}`);
  console.log(`  failed             ${failed}`);
  console.log(`  unresolved         ${unresolved}   (neither a pass nor a fail)`);
  console.log(`  baselines compared ${baselineCompared}, changed ${baselineChanged}   (never affects the verdict)`);
  console.log(`\n  VERDICT: ${verdict}`);
  if (verdict === "NOT_EXERCISED") {
    console.log(
      "  CP8 — an empty row cannot corroborate. Nothing was checked, so this run\n" +
        "  proves nothing about the system. It is NOT a pass."
    );
  }
  console.log("");

  // ── persist ──────────────────────────────────────────────────────────────
  if (!corpus.persisted || DRY) {
    console.log(
      DRY ? "Dry run — not recorded.\n" : "0105 not applied — this run was not recorded in corpus_runs.\n"
    );
    process.exit(exitCodeOf(verdict));
  }

  const { data: run, error: rErr } = await sb
    .from("corpus_runs")
    .insert({
      label,
      target_url: baseUrl,
      finished_at: new Date().toISOString(),
      questions_total: corpus.items.length,
      questions_selected: selected.length,
      gradeable,
      exercised,
      passed,
      failed,
      unresolved,
      baseline_compared: baselineCompared,
      baseline_changed: baselineChanged,
      verdict,
    })
    .select("id")
    .single();
  if (rErr) throw new Error(`corpus_runs insert: ${rErr.message}`);

  const rows = results
    .filter((r) => r.q.id)
    .map((r) => ({
      run_id: run.id,
      question_id: r.q.id,
      expectation_id: r.expectationId ?? null,
      grade_source: r.grade ?? null,
      outcome: r.outcome,
      detail: r.detail ?? null,
      answer: r.answer ?? null,
      latency_ms: r.latencyMs ?? null,
      conversation_id: r.conversationId ?? null,
    }));
  if (rows.length) {
    const { error: resErr } = await sb.from("corpus_results").insert(rows);
    if (resErr) throw new Error(`corpus_results insert: ${resErr.message}`);
  }

  console.log(`Recorded as corpus_runs ${run.id}.\n`);
  process.exit(exitCodeOf(verdict));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
