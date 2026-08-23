#!/usr/bin/env node
/**
 * Populate the golden corpus from what people actually asked.
 *
 * ROADMAP 16.A.1, migration 0105.
 *
 *   node scripts/corpus-seed.mjs --dry-run   # decide and report, write nothing
 *   node scripts/corpus-seed.mjs             # write
 *
 * ── RE-RUNNABLE ON PURPOSE ──────────────────────────────────────────────────
 *
 * The corpus is not a one-time import. `ai_conversations` grows every day, and
 * a corpus frozen at the questions asked in the first two weeks stops
 * representing what people ask. So this upserts on `question_key` and can be
 * run again whenever the population has moved. That is also why 0105 seeds no
 * rows itself: two writers of the same rows is one too many.
 *
 * ── WHAT IT WILL NOT DO ─────────────────────────────────────────────────────
 *
 * Writes ONLY `corpus_questions` and `corpus_expectations`. It never touches
 * `ai_conversations`, `tool_calls`, `clients` or any business table — it reads
 * them. In particular it never writes a rating: 0051 says `rating` is a
 * person's verdict on one answer, and a corpus grade arriving through that
 * column would make two things mean "this answer was good".
 *
 * ── THE THREE DECISIONS IT MAKES, AND WHO MADE EACH ─────────────────────────
 *
 *   excluded   from EXCLUSIONS in lib/brain/corpus-catalogue.ts, each with a
 *              stated reason. Never asked.
 *   graded     from CATALOGUE. A `derived` entry is only accepted if its
 *              resolver RESOLVES right now — an entry naming a client that
 *              does not exist is a typo, and a typo that seeds an ungradeable
 *              expectation is a question that will report `unresolved` forever
 *              while looking deliberate.
 *   ungraded   everything else. Carried, asked under --all, reported.
 *
 * A catalogue entry whose question text matches NOTHING in the data is
 * reported as an ERROR and exits non-zero. That is the failure mode of a
 * hand-written mapping: somebody retypes the question with a different
 * apostrophe and the grade silently applies to nothing. `eval:mention-gate`
 * had exactly this shape — a fixture pointing at an id that was no longer the
 * tenant's bot — and CLAUDE.md's conclusion was that a test failing for the
 * wrong reason is worse than one failing for the right one.
 */
import { pathToFileURL } from "node:url";
import { loadEnvLocal, v2Client, measure, normaliseQuestion, selectAll } from "./corpus-measure.mjs";
import { CATALOGUE, EXCLUSIONS } from "../lib/brain/corpus-catalogue.ts";
import { resolveAssertion } from "../lib/brain/corpus-expectations.ts";

const DRY = process.argv.includes("--dry-run");

/**
 * Baselines are recorded for the most-asked questions only.
 *
 * A `prior_run` row carries the full answer text, and 625 of them is a lot of
 * prose for something that never produces a pass. The repeat factor is 4.03x,
 * so the top of the list is most of the traffic — which is where a change is
 * worth noticing.
 */
const BASELINE_TOP_N = 60;

/**
 * Decide the whole corpus, without writing anything.
 *
 * EXPORTED, and `evals/corpus-run.mjs` calls it under `--from-catalogue` so the
 * runner can be exercised end to end before the migration has been applied.
 * That is not a second source of truth: it is this function, called by a second
 * caller — the same arrangement `readFixtureDates()` has, and for the same
 * reason. The runner's normal path reads `corpus_questions`, which this
 * function wrote.
 *
 * `log` is injected so the runner can stay quiet while the seeder narrates.
 */
export async function buildCorpus(sb, log = () => {}) {
  const m = await measure(sb);
  log(
    `Measured ${m.rows} conversations, ${m.distinctNormalised} distinct questions ` +
      `(${m.humanDistinct} with a human ask), ${m.rated} rated.\n`
  );

  // The answer and model for each conversation, for the prior_run baselines.
  const convs = await selectAll(
    sb,
    "ai_conversations",
    "id, question, answer, model_used, created_at, source"
  );
  const convById = new Map(convs.map((c) => [c.id, c]));

  // ── decide ───────────────────────────────────────────────────────────────

  const exclusionByKey = new Map(EXCLUSIONS.map((e) => [normaliseQuestion(e.question), e]));
  const catalogueByKey = new Map(CATALOGUE.map((e) => [normaliseQuestion(e.question), e]));

  // A catalogue or exclusion entry that matches no observed question is a typo.
  const observed = new Set(m.groups.map((g) => g.key));
  const orphans = [];
  for (const [key, e] of catalogueByKey) if (!observed.has(key)) orphans.push(["CATALOGUE", e.question]);
  for (const [key, e] of exclusionByKey) if (!observed.has(key)) orphans.push(["EXCLUSIONS", e.question]);
  if (orphans.length) {
    // Thrown rather than exited, so the runner — which also calls this — fails
    // for the same reason with the same message instead of vanishing.
    throw new Error(
      `${orphans.length} catalogue/exclusion entr(ies) match no question in the data:\n` +
        orphans.map(([where, q]) => `  ${where}: ${JSON.stringify(q)}`).join("\n") +
        "\n\nEach of these grades nothing. Fix the text to match what was asked, or remove the entry.\n" +
        "A hand-written mapping that silently applies to no row is how a suite reports coverage it does not have."
    );
  }

  const questions = [];
  const expectations = []; // { key, ...row }
  let resolveFailures = 0;

  for (const g of m.groups) {
    const excluded = exclusionByKey.get(g.key);
    const entry = catalogueByKey.get(g.key);

    const provenance = g.human > 0 ? "human_ask" : g.evalRuns > 0 && g.machine === 0 ? "eval_ask" : "machine_ask";

    let status = "ungraded";
    let excludedReason = null;
    const tags = [];

    if (excluded) {
      status = "excluded";
      excludedReason = excluded.reason;
    }

    let expectation = null;
    if (entry && !excluded) {
      if (entry.grade === "derived") {
        // RESOLVE NOW. An entry that cannot resolve today is not seeded as a
        // grade — it would sit in the table looking like coverage while
        // reporting `unresolved` on every run.
        let r;
        try {
          r = await resolveAssertion(sb, entry.assertion);
        } catch (err) {
          r = { ok: false, reason: err instanceof Error ? err.message : String(err) };
        }
        if (!r.ok) {
          resolveFailures++;
          log(`  ungradeable  ${g.text.slice(0, 70)}\n               ${r.reason}`);
        } else {
          status = "graded";
          expectation = {
            grade_source: "derived",
            assertion: entry.assertion,
            why: entry.why,
            resolved_at_seed: r.resolved ?? null,
          };
        }
      } else {
        // A human grade is not resolved away at seed time: it is a statement a
        // person made, and it stands whether or not today's database agrees.
        // If its assertion carries a resolver it is still checked, for the same
        // typo reason as above.
        let ok = true;
        let reason = "";
        try {
          const r = await resolveAssertion(sb, entry.assertion);
          ok = r.ok;
          reason = r.reason ?? "";
        } catch (err) {
          ok = false;
          reason = err instanceof Error ? err.message : String(err);
        }
        if (!ok) {
          resolveFailures++;
          log(`  ungradeable  ${g.text.slice(0, 70)}\n               ${reason}`);
        } else {
          status = "graded";
          expectation = {
            grade_source: "human",
            assertion: entry.assertion,
            why: entry.why,
            graded_by_citation: entry.citation ?? null,
            graded_at: new Date().toISOString(),
          };
        }
      }
      if (entry.tags) tags.push(...entry.tags);
    }

    questions.push({
      question_key: g.key,
      question: g.text,
      provenance,
      ask_count: g.asks,
      human_ask_count: g.human,
      first_asked_at: g.firstAsked,
      last_asked_at: g.lastAsked,
      example_conversation_id: g.conversationIds[0] ?? null,
      status,
      excluded_reason: excludedReason,
      tags,
      note: null,
      updated_at: new Date().toISOString(),
    });

    if (expectation) expectations.push({ key: g.key, row: expectation });
  }

  // ── prior_run baselines ──────────────────────────────────────────────────
  //
  // Recorded for the most-asked NON-excluded questions that have an answer.
  // Never ground truth; see 0105's header and the CareCorner example.
  const baselineCandidates = m.groups
    .filter((g) => !exclusionByKey.has(g.key))
    .slice(0, BASELINE_TOP_N);
  let baselines = 0;
  for (const g of baselineCandidates) {
    // The most recent answered turn is the baseline — the oldest answers came
    // from a prompt and a tool set that no longer exist.
    //
    // **`source = 'eval'` IS EXCLUDED, AND WITHOUT THIS THE BASELINE EATS ITS
    // OWN TAIL.** `evals/corpus-run.mjs` asks every selected question with
    // `source: "eval"`, so each run writes fresh `ai_conversations` rows for
    // the very questions this corpus carries. Re-seed after a run and the
    // "prior answer" becomes *the answer the corpus run just produced* —
    // a baseline that always matches, drifts from nothing, and silently stops
    // being evidence of anything. Same family as the merge detector that read
    // "0 candidates" as success after its own signal had been tidied away.
    //
    // What is left is what a person or a developer was actually told.
    const answered = g.conversationIds
      .map((id) => convById.get(id))
      .filter((c) => c && c.answer && c.answer.trim() && c.source !== "eval")
      .sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    if (!answered.length) continue;
    const c = answered[0];
    expectations.push({
      key: g.key,
      row: {
        grade_source: "prior_run",
        // A baseline compares the whole answer; there is no assertion to run.
        // Stored as an explicit marker rather than null so the column stays
        // NOT NULL and the shape stays uniform.
        assertion: { kind: "baseline" },
        why: `what the system said on ${String(c.created_at).slice(0, 10)} (${c.model_used ?? "model unknown"})`,
        baseline_conversation_id: c.id,
        baseline_answer: c.answer,
        baseline_model: c.model_used ?? null,
        baseline_at: c.created_at,
      },
    });
    baselines++;
  }

  return { questions, expectations, baselines, resolveFailures, measured: m };
}

/** The counts every caller prints. One shape, so the seeder and the runner
 *  cannot report the corpus differently. */
export function summarise(built) {
  const count = (s) => built.questions.filter((q) => q.status === s).length;
  return {
    carried: built.questions.length,
    graded: count("graded"),
    ungraded: count("ungraded"),
    excluded: count("excluded"),
    expectations: built.expectations.length,
    human: built.expectations.filter((e) => e.row.grade_source === "human").length,
    derived: built.expectations.filter((e) => e.row.grade_source === "derived").length,
    priorRun: built.baselines,
  };
}

async function main() {
  const env = loadEnvLocal();
  const sb = v2Client(env);

  console.log(DRY ? "\nDRY RUN — deciding, writing nothing\n" : "\nSeeding the golden corpus\n");

  const built = await buildCorpus(sb, (line) => console.log(line));
  const { questions, expectations, resolveFailures } = built;
  const s = summarise(built);

  console.log("");
  console.log(`  questions carried       ${s.carried}`);
  console.log(`    graded                ${s.graded}`);
  console.log(`    ungraded              ${s.ungraded}`);
  console.log(`    excluded              ${s.excluded}`);
  console.log(`  expectations            ${s.expectations}`);
  console.log(`    human                 ${s.human}`);
  console.log(`    derived               ${s.derived}`);
  console.log(`    prior_run (baselines) ${s.priorRun}`);
  if (resolveFailures) {
    console.log(
      `\n  ${resolveFailures} catalogue entr(ies) could not resolve an expected value and were NOT seeded as graded.\n` +
        "  Listed above. They stay ungraded rather than becoming a check that can never pass."
    );
  }

  if (DRY) {
    console.log("\nDry run — nothing written.\n");
    return;
  }

  // ── write ────────────────────────────────────────────────────────────────

  const { data: written, error: qErr } = await sb
    .from("corpus_questions")
    .upsert(questions, { onConflict: "question_key" })
    .select("id, question_key");
  if (qErr) throw new Error(`corpus_questions upsert: ${qErr.message}`);
  const idByKey = new Map(written.map((r) => [r.question_key, r.id]));

  const rows = expectations.map((e) => ({ question_id: idByKey.get(e.key), ...e.row }));
  const missing = rows.filter((r) => !r.question_id);
  if (missing.length) throw new Error(`${missing.length} expectations have no question row — refusing to write`);

  const { error: eErr } = await sb
    .from("corpus_expectations")
    .upsert(rows, { onConflict: "question_id,grade_source" });
  if (eErr) throw new Error(`corpus_expectations upsert: ${eErr.message}`);

  // ── A WITHDRAWN GRADE MUST ACTUALLY BE WITHDRAWN ─────────────────────────
  //
  // Upsert alone cannot remove. When "Is pohmeng.com up right now?" was taken
  // out of the catalogue its question row correctly flipped to `ungraded` —
  // and its `derived` expectation stayed in the table, so `corpus_questions`
  // and `corpus_expectations` disagreed about whether anything was known about
  // that answer. A stale expectation is worse than none: it is a check
  // somebody deleted for being wrong, still sitting there looking deliberate.
  //
  // Ground truth is therefore reconciled, not merely upserted. `prior_run` is
  // NOT touched — a baseline is a dated record of what the system said, and it
  // is cumulative on purpose (see the readback note below).
  const gradedIds = new Set(
    questions.filter((q) => q.status === "graded").map((q) => idByKey.get(q.question_key))
  );
  const { data: staleGrades, error: sgErr } = await sb
    .from("corpus_expectations")
    .select("id, question_id, grade_source")
    .in("grade_source", ["human", "derived"]);
  if (sgErr) throw new Error(`corpus_expectations readback: ${sgErr.message}`);
  const toDrop = staleGrades.filter((e) => !gradedIds.has(e.question_id)).map((e) => e.id);
  if (toDrop.length) {
    const { error: dErr } = await sb.from("corpus_expectations").delete().in("id", toDrop);
    if (dErr) throw new Error(`withdrawing stale grades: ${dErr.message}`);
    console.log(`\nWithdrew ${toDrop.length} expectation(s) whose question is no longer graded.`);
  }

  console.log(`\nWrote ${written.length} questions and ${rows.length} expectations.`);

  // ── REPORT WHAT IS IN THE TABLE, NOT WHAT THIS RUN DECIDED ───────────────
  //
  // The second seed printed "84 expectations" while the table held 92, and the
  // eight-row gap is real rather than a duplicate: `BASELINE_TOP_N` is a
  // WINDOW over the most-asked questions, and `ai_conversations` grows between
  // runs, so questions drop out of the top 60 while the baselines they already
  // earned stay. That is the correct behaviour — a baseline is a dated record
  // of what the system said, and deleting it because a question got less
  // popular would throw away the only comparison point it has.
  //
  // What was NOT correct was a seeder whose summary disagreed with the
  // database it had just written. That is the shape this repo keeps finding:
  // a number on screen that nothing reconciles against the rows. So the run
  // now reads back and prints both, and says which is which.
  const { count: qCount, error: qcErr } = await sb
    .from("corpus_questions")
    .select("*", { count: "exact", head: true });
  if (qcErr) throw new Error(`corpus_questions count: ${qcErr.message}`);
  const { data: allExp, error: aeErr } = await sb
    .from("corpus_expectations")
    .select("grade_source, counts_as_correctness");
  if (aeErr) throw new Error(`corpus_expectations readback: ${aeErr.message}`);

  const on = (g) => allExp.filter((e) => e.grade_source === g).length;
  console.log(`\nIn the table now:`);
  console.log(`  corpus_questions        ${qCount}`);
  console.log(`  corpus_expectations     ${allExp.length}`);
  console.log(`    human                 ${on("human")}`);
  console.log(`    derived               ${on("derived")}`);
  console.log(`    prior_run             ${on("prior_run")}   (cumulative — baselines are never withdrawn)`);
  console.log(`  ground truth            ${allExp.filter((e) => e.counts_as_correctness).length}   (human + derived; the only rows that can produce a pass)\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
