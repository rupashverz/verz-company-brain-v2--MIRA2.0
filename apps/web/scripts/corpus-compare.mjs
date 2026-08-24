/**
 * 16.A.14 — compare two corpus runs and say whether the difference is REAL.
 *
 *   npm run corpus:compare -- --a "baseline" --b "ai-sdk"
 *   npm run corpus:compare -- --churn          # what the gate's noise floor is
 *
 * ── WHY A BARE SCORE CANNOT ANSWER THE QUESTION 16.A.3 ASKS ─────────────────
 *
 * 16.A.1 built the corpus to certify a component swap: run, swap, run again,
 * compare. The comparison it invites is `22/23` against `23/23` — and that
 * comparison is invalid, because the gate does not return the same number twice
 * on an unchanged system. Measured over four full runs: **4 of 23 questions
 * changed outcome**, and 16.A.8 saw 20/23 then 21/23 with DIFFERENT questions
 * failing each time.
 *
 * So a one-question difference is inside the noise, and 16.A.3 is explicitly
 * gated on this suite. A swap that cost one question would read exactly like a
 * good day.
 *
 * ── WHAT THIS DOES INSTEAD: PAIR THE QUESTIONS ─────────────────────────────
 *
 * The totals are the wrong unit. Two runs scoring 22/23 can disagree on two
 * questions and the totals hide it entirely. This pairs by QUESTION and looks
 * only at the DISCORDANT pairs — the ones that passed in A and failed in B, or
 * the reverse. That is McNemar's insight and it needs no library: under the
 * hypothesis that nothing changed, a discordant pair is a coin flip, so the
 * evidence is whether the flips fall one way.
 *
 *   b_only_fail = passed in A, failed in B     <- the regression candidates
 *   a_only_fail = failed in A, passed in B     <- the improvement candidates
 *
 * With n = b_only_fail + a_only_fail flips, the chance of a split at least this
 * lopsided by luck alone is an exact binomial two-sided p. Below ~7 flips
 * nothing is significant at any split, which is itself the useful answer: **the
 * suite is too small to certify a one-question change, and saying so is better
 * than a verdict it cannot support.**
 *
 * ── WHAT IT DELIBERATELY DOES NOT DO ───────────────────────────────────────
 *
 * It does not declare a winner. It answers "is this distinguishable from
 * variance", and the honest answer is usually no. A tool that produced
 * REGRESSED / IMPROVED for every pair of runs would be read as authoritative
 * within a week, which is how a suite starts certifying coin flips.
 */
import { v2Client, loadEnvLocal } from "./corpus-measure.mjs";

const argv = process.argv.slice(2);
const flag = (n, d = null) => {
  const i = argv.indexOf(`--${n}`);
  return i === -1 ? d : argv[i + 1] ?? d;
};
const has = (n) => argv.includes(`--${n}`);

const db = v2Client(loadEnvLocal());

/** Exact two-sided binomial p for k successes in n flips at p=0.5. */
function binomTwoSided(k, n) {
  if (n === 0) return 1;
  const c = (n, k) => {
    let r = 1;
    for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
    return r;
  };
  const pmf = (i) => c(n, i) * Math.pow(0.5, n);
  const target = pmf(k) * 1.0000001; // tolerance for float wobble
  let p = 0;
  for (let i = 0; i <= n; i++) if (pmf(i) <= target) p += pmf(i);
  return Math.min(1, p);
}

async function outcomesFor(runId) {
  const { data, error } = await db
    .from("corpus_results")
    .select("question_id, outcome")
    .eq("run_id", runId);
  if (error) throw new Error(`corpus_results: ${error.message}`);
  const m = new Map();
  for (const r of data ?? []) m.set(r.question_id, r.outcome);
  return m;
}

async function questionText(id) {
  const { data } = await db.from("corpus_questions").select("question").eq("id", id).maybeSingle();
  return data?.question ?? "(unknown)";
}

async function findRun(label) {
  const { data, error } = await db
    .from("corpus_runs")
    .select("id, label, gradeable, passed, failed, started_at")
    .eq("label", label)
    .order("started_at", { ascending: false })
    .limit(1);
  if (error) throw new Error(`corpus_runs: ${error.message}`);
  if (!data?.length) throw new Error(`no run labelled "${label}"`);
  return data[0];
}

/* ── --churn: what IS the noise floor, measured ─────────────────────────── */
if (has("churn")) {
  const { data: runs, error } = await db
    .from("corpus_runs")
    .select("id, label, gradeable, passed, started_at")
    .gte("gradeable", 20)
    .order("started_at", { ascending: false })
    .limit(Number(flag("limit", 6)));
  if (error) throw new Error(error.message);

  console.log(`\nTHE GATE'S OWN NOISE FLOOR — ${runs.length} full-corpus runs\n`);
  const byQ = new Map();
  for (const r of runs) {
    console.log(`  ${String(r.label).slice(0, 40).padEnd(40)} ${r.passed}/${r.gradeable}  ${r.started_at.slice(0, 16)}`);
    for (const [qid, out] of await outcomesFor(r.id)) {
      if (!byQ.has(qid)) byQ.set(qid, []);
      byQ.get(qid).push(out);
    }
  }
  const churned = [...byQ].filter(([, o]) => new Set(o).size > 1);
  console.log(`\n  ${churned.length} of ${byQ.size} questions changed outcome across these runs.`);
  for (const [qid, o] of churned) {
    console.log(`    ${o.join("/").padEnd(24)} ${(await questionText(qid)).slice(0, 60)}`);
  }
  console.log(
    `\n  So a difference of ${churned.length} question(s) between two runs is INDISTINGUISHABLE\n` +
      `  from the suite disagreeing with itself. That is the floor 16.A.3 has to clear.`
  );
  process.exitCode = 0;
} else {
  /* ── the comparison ──────────────────────────────────────────────────── */
  const aLabel = flag("a");
  const bLabel = flag("b");
  if (!aLabel || !bLabel) {
    console.error("usage: corpus:compare -- --a <label> --b <label>   |   --churn");
    process.exit(2);
  }

  const a = await findRun(aLabel);
  const b = await findRun(bLabel);
  const [oa, ob] = [await outcomesFor(a.id), await outcomesFor(b.id)];

  const shared = [...oa.keys()].filter((k) => ob.has(k));
  if (shared.length === 0) {
    console.error("NOT EXERCISED — the two runs share no question, so nothing was compared.");
    process.exit(2);
  }

  const bOnlyFail = shared.filter((k) => oa.get(k) === "pass" && ob.get(k) === "fail");
  const aOnlyFail = shared.filter((k) => oa.get(k) === "fail" && ob.get(k) === "pass");
  const n = bOnlyFail.length + aOnlyFail.length;
  const p = binomTwoSided(Math.min(bOnlyFail.length, aOnlyFail.length), n);

  console.log(`\nA  ${a.label.padEnd(34)} ${a.passed}/${a.gradeable}`);
  console.log(`B  ${b.label.padEnd(34)} ${b.passed}/${b.gradeable}`);
  console.log(`\n${shared.length} question(s) in both runs.\n`);

  for (const k of bOnlyFail) console.log(`  A pass -> B FAIL   ${(await questionText(k)).slice(0, 62)}`);
  for (const k of aOnlyFail) console.log(`  A FAIL -> B pass   ${(await questionText(k)).slice(0, 62)}`);
  if (n === 0) console.log("  no question changed outcome.");

  console.log(`\n  discordant pairs: ${n}  (${bOnlyFail.length} worse, ${aOnlyFail.length} better)`);
  console.log(`  two-sided p under "nothing changed": ${p.toFixed(3)}`);

  if (n === 0) {
    console.log("\n  IDENTICAL on every shared question. The strongest result this suite can give.");
  } else if (p > 0.05) {
    console.log(
      `\n  INDISTINGUISHABLE FROM VARIANCE. ${n} flip(s) split ${bOnlyFail.length}/${aOnlyFail.length}\n` +
        `  is what an unchanged system does. This is NOT a pass for B — it is the\n` +
        `  suite saying it cannot tell, which is a different and more useful thing.\n` +
        `  To certify a change this small, raise repeats (--repeats N on the run) or\n` +
        `  grade more questions: 23 gradeable of 155 carried is the real constraint.`
    );
  } else {
    console.log(
      `\n  DISTINGUISHABLE (p=${p.toFixed(3)}). The flips are lopsided enough that\n` +
        `  variance alone is an unlikely explanation. Read the named questions above.`
    );
  }
  process.exitCode = 0;
}
