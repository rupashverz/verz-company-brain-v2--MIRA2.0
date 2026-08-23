#!/usr/bin/env node
/**
 * Maintenance Brain v1 — the nine core questions, automated.
 *
 * docs/PROGRAMME_PLAN.md §7 defines "done" for the v1 milestone as these
 * answering reliably against real data. This makes that repeatable instead of
 * the manual one-off spot-checks it replaced.
 *
 * The questions and their pass criteria live in `lib/brain/eval-suite.ts`, not
 * here — the admin console runs the same suite one question at a time, and two
 * copies of "what counts as a correct answer" would drift within a month. Node
 * 24 strips types on import, so this .mjs loads that .ts directly.
 *
 * Runs against the LIVE deployed API (BRAIN_SERVICE_TOKEN auth), never a local
 * reimplementation — same discipline as every sync script here: verify by
 * executing the real thing.
 *
 * Usage:
 *   node evals/v1-questions.mjs                  # the live prompt
 *   node evals/v1-questions.mjs --version <uuid> # a saved prompt version,
 *                                                # recording the verdict on it
 *   BRAIN_EVAL_TIER=cheap node evals/v1-questions.mjs
 *
 * Subject is the seed.sql fixture (ABC Pte Ltd), not a real synced client:
 * the plan's own nine questions use "ABC" throughout, and its data is fixed
 * rather than drifting on every re-sync.
 */

import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { buildEvalQuestions, fixtureTickets, readFixtureDates, EVAL_CLIENT_ID } from "../lib/brain/eval-suite.ts";

function loadEnvLocal() {
  const env = { ...process.env };
  try {
    for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m && !env[m[1]]) env[m[1]] = m[2].trim();
    }
  } catch {
    /* CI */
  }
  return env;
}

const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? null : argv[i + 1] ?? "";
};

async function reseedFixtureTickets(supabase) {
  // Guards against a full-history Freshdesk sync colliding on these
  // freshdesk_ticket_id values and overwriting the fixture underneath the
  // suite — which breaks question 6 in a way that looks like a regression.
  const { error } = await supabase
    .from("tickets")
    .upsert(fixtureTickets(), { onConflict: "freshdesk_ticket_id" });
  if (error) throw new Error(`reseeding fixture tickets: ${error.message}`);
}

async function main() {
  const env = loadEnvLocal();
  const baseUrl = env.BRAIN_BASE_URL || "https://verz-company-brain.vercel.app";
  const serviceToken = env.BRAIN_SERVICE_TOKEN;
  if (!serviceToken) throw new Error("BRAIN_SERVICE_TOKEN not found in .env.local");

  const promptVersionId = flag("version");

  const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
  });

  if (promptVersionId) {
    // Fail before spending nine model calls on a typo'd uuid.
    const { data: version } = await supabase
      .from("assistant_prompt_versions")
      .select("id, changed_at, note, system_prompt")
      .eq("id", promptVersionId)
      .maybeSingle();
    if (!version) throw new Error(`No prompt version ${promptVersionId}`);
    console.log(
      `Testing prompt version ${promptVersionId} (${version.note ?? "no note"}, saved ${version.changed_at})` +
        `${version.system_prompt ? "" : " — this version reverted to the BUILT-IN prompt"}`
    );
  }

  console.log("Re-asserting fixture ticket rows (guards against a concurrent full-history sync)...");
  await reseedFixtureTickets(supabase);

  // READ THE REAL DATES, DO NOT RE-DERIVE THEM.
  //
  // seed.sql sets the fixture's dates once as `current_date + interval`, so the
  // stored rows never move while a recomputed `now + interval` does. Q2 spent
  // days reporting a false failure against a correct answer because of exactly
  // that gap: the row said 2026-09-28, the check wanted 2026-10-01.
  //
  // This is rule S3 applied to the eval itself — reconcile against the source,
  // never against your own mapping. A suite that asserts what it assumed rather
  // than what is there is how "9/9" gets quoted while already stale.
  // Shared with the console's Test button via lib/brain/eval-suite.ts. When this
  // was written inline here the console kept using the drifting intervals, so
  // the same prompt could score 9/9 from the CLI and 8/9 on screen with no way
  // to tell which was lying. One implementation, two callers.
  const fixtureDates = await readFixtureDates(supabase);

  const readFromDb = Object.keys(fixtureDates).length;
  console.log(
    readFromDb === 4
      ? `Expected dates read from the database: ${JSON.stringify(fixtureDates)}`
      : `! only ${readFromDb}/4 expected dates could be read — the rest fall back to computed ` +
          `intervals, which drift from the seeded rows and can report a FALSE failure`
  );

  const questions = buildEvalQuestions(fixtureDates);
  const results = [];

  // ---- ONE RUN IS A COIN TOSS, NOT A VERDICT ----------------------------
  //
  // Benchmarking the same two questions on 2026-08-17 measured 20,990ms to
  // 51,006ms — a 2.4x spread on identical input. Answers vary the same way, and
  // this suite ran each question exactly once. That is not a gate; it is a
  // sample. It nearly cost a working tool: find_client was gated on a single
  // 8/9, and the failure turned out to be a broken assertion rather than a
  // regression. A flaky pass is the same coin landing the other way.
  //
  // DEFAULT IS ESCALATE-ON-DOUBT rather than blanket repeats. A clean pass is
  // taken at face value and costs one call; a FAILURE is re-run and decided by
  // majority. That kills the demonstrated problem — false failures reverting
  // good work — while keeping the common case at nine calls instead of
  // twenty-seven, because a gate that takes fifteen minutes is a gate people
  // stop running.
  //
  // It is deliberately asymmetric and that is worth being honest about: it
  // catches false failures, not false passes. `--repeats N` forces N runs on
  // every question for when the stronger guarantee is wanted, e.g. before
  // trusting a new model. The header says which mode ran, because "9/9" means
  // different things under each.
  const forcedRepeats = Number(flag("repeats") ?? 0);
  const maxAttempts = forcedRepeats > 0 ? forcedRepeats : 3;
  console.log(
    forcedRepeats > 0
      ? `Repeats: ${forcedRepeats} runs on every question, majority verdict.`
      : `Repeats: 1 run per question, escalating to ${maxAttempts} and a majority verdict on failure.`
  );

  const askOnce = async (q) => {
    const startedAt = Date.now();
    let answer = "";
    let error = null;
    try {
      const res = await fetch(`${baseUrl}/api/brain/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-brain-service-token": serviceToken },
        // TIER is optional and service-caller-only. BRAIN_EVAL_TIER=cheap runs
        // the whole suite on the cheap model — §5 of the programme plan asks
        // for routing "benchmarked against real Verz tickets", and this is what
        // makes that runnable rather than a single spot-check.
        body: JSON.stringify({
          question: q.question,
          channel: "api",
          // 15.1.7: cost still reaches the spend cap; adoption stops counting
          // this as somebody using MIRA.
          source: "eval",
          clientId: EVAL_CLIENT_ID,
          ...(env.BRAIN_EVAL_TIER ? { tier: env.BRAIN_EVAL_TIER } : {}),
          ...(promptVersionId ? { promptVersionId } : {}),
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const data = await res.json();
      answer = data.answer ?? "";
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    return { answer, error, latencyMs: Date.now() - startedAt, passed: !error && q.check(answer) };
  };

  for (const q of questions) {
    process.stdout.write(`Q${q.id}: ${q.question}\n`);

    const attempts = [];
    for (let n = 1; n <= maxAttempts; n++) {
      attempts.push(await askOnce(q));
      // Stop early only in escalate mode, and only on a clean first pass.
      if (forcedRepeats === 0 && attempts[0].passed) break;
      if (attempts.length > 1) {
        const last = attempts[attempts.length - 1];
        console.log(`    run ${attempts.length}: ${last.passed ? "PASS" : "FAIL"} (${last.latencyMs}ms)`);
      }
    }

    const passes = attempts.filter((a) => a.passed).length;
    const passed = passes > attempts.length / 2;
    // Report the FAILING attempt's output when the verdict is a fail, so
    // "expected / got" below shows what actually went wrong rather than a run
    // that happened to succeed.
    const representative = attempts.find((a) => a.passed === passed) ?? attempts[0];
    const latencyMs = Math.round(attempts.reduce((s, a) => s + a.latencyMs, 0) / attempts.length);
    const answer = representative.answer;
    const error = representative.error;

    results.push({
      id: q.id,
      question: q.question,
      why: q.why,
      passed,
      answer,
      error,
      latencyMs,
      attempts: attempts.length,
      passes,
    });

    const split = attempts.length > 1 ? ` [${passes}/${attempts.length} runs]` : "";
    console.log(`  ${passed ? "PASS" : "FAIL"} (${latencyMs}ms)${split}${error ? ` — ERROR: ${error}` : ""}`);
    // A verdict that was not unanimous is information, not a clean tick. Hiding
    // it would defeat the point of repeating at all.
    if (attempts.length > 1 && passes !== 0 && passes !== attempts.length) {
      console.log(`  ! FLAKY — this question does not answer consistently, treat the verdict as weak`);
    }
    if (!passed && !error) {
      console.log(`  expected: ${q.why}`);
      console.log(`  got: ${answer.slice(0, 400).replace(/\n/g, " ")}${answer.length > 400 ? "…" : ""}`);
    }
  }

  const passCount = results.filter((r) => r.passed).length;
  console.log(`\n${passCount}/${results.length} passed`);

  if (promptVersionId) {
    // Record the verdict ON the version, so the console can show which prompt
    // is last known good and offer one click back to it. Full answers are kept
    // because a failing check on a factually correct answer means the CHECK is
    // wrong — that has happened three times in this suite's history, and
    // without the answer there is no way to tell the two apart.
    const { error } = await supabase
      .from("assistant_prompt_versions")
      .update({
        eval_status: passCount === results.length ? "passed" : "failed",
        eval_score: passCount,
        eval_total: results.length,
        eval_ran_at: new Date().toISOString(),
        eval_detail: results.map((r) => ({
          id: r.id,
          question: r.question,
          passed: r.passed,
          why: r.why,
          error: r.error,
          latency_ms: r.latencyMs,
          answer: (r.answer ?? "").slice(0, 4000),
        })),
      })
      .eq("id", promptVersionId);
    if (error) console.error(`Could not record the verdict: ${error.message}`);
    else console.log(`Recorded on version ${promptVersionId}.`);
  }

  if (passCount < results.length) {
    console.log("Failed questions:", results.filter((r) => !r.passed).map((r) => r.id).join(", "));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("EVAL SUITE FAILED TO RUN:", err);
  process.exit(1);
});
