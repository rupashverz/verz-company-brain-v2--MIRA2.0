/**
 * R42 — run the frozen corpus and report what CHANGED.
 *
 *   node scripts/corpus-run.mjs --baseline     record today as the reference
 *   node scripts/corpus-run.mjs                run and diff against it
 *   node scripts/corpus-run.mjs --limit 10     a cheap subset while iterating
 *
 * ── THE DESIGN DECISION THAT MAKES THIS USEFUL ─────────────────────────────
 *
 * **It compares FACTS, not prose.**
 *
 * A language model does not produce the same sentence twice. Diffing answer
 * text would flag every question on every run — and a report that is always
 * red is a report nobody reads, which is worse than no report because it costs
 * money to produce. The first version of any corpus runner does this and is
 * abandoned within a week.
 *
 * So each answer is reduced to the things that CANNOT vary innocently:
 *
 *   - every date it states, normalised to ISO
 *   - every number it states, including money and hours
 *   - every client, domain and ticket id it names
 *   - whether it refused, or said it could not find anything
 *
 * "Their hosting expires on 24 Sep 2026" and "Hosting: expiry 2026-09-24" have
 * identical fact sets. "24 Sep 2026" becoming "24 Sep 2027" does not, and that
 * is the regression worth a human's attention.
 *
 * ── WHAT A DIFF MEANS, AND WHAT IT DOES NOT ────────────────────────────────
 *
 * A changed fact is NOT automatically a bug. The underlying data moves: a
 * renewal is processed, a ticket is closed, hours are logged. So this reports
 * and never fails a build, and it is deliberately NOT in `npm run gate` — 90
 * live questions is roughly $1 and twelve minutes, which is not a thing to put
 * in front of every push.
 *
 * It is a pre-release instrument: record a baseline, make the change, run it,
 * read the twenty questions that moved instead of the ninety that did not.
 *
 * ── COST AND CONCURRENCY ───────────────────────────────────────────────────
 *
 * Six at a time. Sequential is twelve minutes; unbounded would hit the rate
 * limiter and produce refusals that look exactly like regressions, which is
 * the same "fails for a reason unrelated to its subject" trap the prompt-cache
 * eval hit today.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const CORPUS = path.resolve(here, "..", "evals", "corpus", "questions.json");
const BASELINE = path.resolve(here, "..", "evals", "corpus", "baseline.json");

const RECORD = process.argv.includes("--baseline");
const limitArg = process.argv.indexOf("--limit");
const LIMIT = limitArg > -1 ? Number(process.argv[limitArg + 1]) : Infinity;
const CONCURRENCY = 6;

for (const line of fs.readFileSync(path.resolve(here, "..", ".env.local"), "utf8").split("\n")) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
}

const BASE = process.env.BRAIN_URL;
const TOKEN = process.env.BRAIN_SERVICE_TOKEN;
if (!BASE || !TOKEN) {
  console.error("BRAIN_URL and BRAIN_SERVICE_TOKEN are required.");
  process.exit(1);
}
// The suites in this repo have twice measured production while believing they
// measured v2, because BRAIN_URL defaults to v1's host. Say which one out loud
// rather than assuming the env file is right.
console.log(`target: ${BASE}`);

const corpus = JSON.parse(fs.readFileSync(CORPUS, "utf8"));
const questions = corpus.questions.slice(0, LIMIT);

// ── fact extraction ────────────────────────────────────────────────────────

const MONTHS = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
  jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
};

/**
 * Dates, normalised so that a rewording cannot register as a change. Three
 * shapes appear in real answers: ISO, "24 Sep 2026" and "Sep 24, 2026".
 */
function dates(text) {
  const out = new Set();
  for (const m of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) out.add(`${m[1]}-${m[2]}-${m[3]}`);
  for (const m of text.matchAll(/\b(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?,?\s+(\d{4})\b/g)) {
    const mm = MONTHS[m[2].toLowerCase()];
    if (mm) out.add(`${m[3]}-${mm}-${String(m[1]).padStart(2, "0")}`);
  }
  for (const m of text.matchAll(/\b([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\b/g)) {
    const mm = MONTHS[m[1].toLowerCase()];
    if (mm) out.add(`${m[3]}-${mm}-${String(m[2]).padStart(2, "0")}`);
  }
  return out;
}

/**
 * Every substring `dates()` recognised, blanked out.
 *
 * THIS IS NOT AN OPTIMISATION, IT IS THE FIX FOR A BROKEN FIRST VERSION. That
 * version removed only the YEAR from the number scan, so "24 Sep 2026" still
 * contributed the numbers 24 — and, worse, an ISO date contributed "09" and
 * "24" as separate numbers. The first real run showed exactly that: dates
 * changing AND `numbers lost: 0, 04, 06, 11, 29` on the same question, which
 * is one fact reported twice and four fragments reported as facts.
 *
 * A diff that fires twice for one change is on its way to firing for
 * everything, which is how a corpus runner becomes a report nobody opens.
 */
function withoutDates(text) {
  let out = text;
  for (const re of [
    /\b\d{4}-\d{2}-\d{2}\b/g,
    /\b\d{1,2}\s+[A-Za-z]{3}[a-z]*\.?,?\s+\d{4}\b/g,
    /\b[A-Za-z]{3}[a-z]*\.?\s+\d{1,2},?\s+\d{4}\b/g,
  ]) {
    out = out.replace(re, " ");
  }
  return out;
}

/**
 * Numbers the answer actually asserts — hours, counts, money — with dates
 * already removed by `withoutDates`.
 *
 * Bare 0 and 1 are dropped. They appear in almost every answer as ordinary
 * prose ("1 ticket", "no. 1") and their presence or absence says nothing
 * about whether a figure changed, while their volatility would drown the
 * figures that do.
 */
function numbers(text) {
  const out = new Set();
  for (const m of withoutDates(text).matchAll(/\b\d[\d,]*(?:\.\d+)?\b/g)) {
    const raw = m[0].replace(/,/g, "");
    if (raw === "0" || raw === "1") continue;
    out.add(raw);
  }
  return out;
}

/** Domains and ticket ids — the identifiers an answer is *about*. */
function identifiers(text) {
  const out = new Set();
  for (const m of text.matchAll(/\b([a-z0-9][a-z0-9-]*\.)+[a-z]{2,}(\.[a-z]{2,})?\b/gi)) {
    out.add(m[0].toLowerCase());
  }
  for (const m of text.matchAll(/#(\d{3,})\b/g)) out.add(`ticket:${m[1]}`);
  return out;
}

const NOT_FOUND = /\b(no (?:match|record|result|data)|not on file|could not find|couldn't find|nothing on file|don't have|do not have)\b/i;

function factsOf(answer) {
  const text = String(answer ?? "");
  const d = dates(text);
  return {
    dates: [...d].sort(),
    numbers: [...numbers(text)].sort(),
    identifiers: [...identifiers(text)].sort(),
    notFound: NOT_FOUND.test(text),
    chars: text.length,
  };
}

// ── run ────────────────────────────────────────────────────────────────────

async function ask(question) {
  const t0 = Date.now();
  try {
    const r = await fetch(`${BASE}/api/brain/ask`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-brain-service-token": TOKEN },
      body: JSON.stringify({ question }),
    });
    const j = await r.json();
    const answer = j.answer ?? "";
    // An HTTP failure is recorded as an ERROR, never as an empty answer. An
    // empty answer and a failed request compare identically once reduced to
    // facts, and treating the second as the first would report a broken
    // deployment as "every fact lost" — technically true and useless.
    if (!r.ok) return { question, error: `HTTP ${r.status}: ${String(j.error ?? "").slice(0, 120)}`, ms: Date.now() - t0 };
    return { question, facts: factsOf(answer), answer: answer.slice(0, 400), ms: Date.now() - t0 };
  } catch (err) {
    return { question, error: String(err.message ?? err).slice(0, 120), ms: Date.now() - t0 };
  }
}

const results = [];
let done = 0;
const queue = [...questions];
await Promise.all(
  Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
    while (queue.length) {
      const q = queue.shift();
      const res = await ask(q.question);
      results.push(res);
      done++;
      process.stdout.write(`\r  ${done}/${questions.length} asked`);
    }
  })
);
process.stdout.write("\n");

results.sort((a, b) => a.question.localeCompare(b.question));
const errored = results.filter((r) => r.error);
const median = (xs) => (xs.length ? xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)] : 0);
console.log(`\n${results.length} answered · ${errored.length} errored · median ${(median(results.map((r) => r.ms)) / 1000).toFixed(1)}s`);

if (RECORD) {
  fs.writeFileSync(
    BASELINE,
    JSON.stringify(
      {
        note: "Reference answers for regression detection, reduced to facts. Regenerate with scripts/corpus-run.mjs --baseline.",
        recorded_at: new Date().toISOString(),
        target: BASE,
        count: results.length,
        results: results.map(({ question, facts, error }) => ({ question, facts, error })),
      },
      null,
      2
    ) + "\n"
  );
  console.log(`\nbaseline written: ${path.relative(process.cwd(), BASELINE)}`);
  if (errored.length) {
    console.log(`  WARNING: ${errored.length} question(s) errored and are recorded as errors, not as answers.`);
    console.log("  A baseline recorded during an outage would report every later run as a regression.");
  }
  process.exit(0);
}

// ── diff ───────────────────────────────────────────────────────────────────

if (!fs.existsSync(BASELINE)) {
  console.error("\nNo baseline. Run with --baseline first.");
  process.exit(1);
}
const baseline = JSON.parse(fs.readFileSync(BASELINE, "utf8"));
const before = new Map(baseline.results.map((r) => [r.question, r]));

const setDiff = (a = [], b = []) => ({
  lost: a.filter((x) => !b.includes(x)),
  gained: b.filter((x) => !a.includes(x)),
});

const moved = [];
for (const now of results) {
  const then = before.get(now.question);
  if (!then) {
    moved.push({ q: now.question, why: ["NEW — not in the baseline"] });
    continue;
  }
  if (then.error || now.error) {
    if (then.error !== now.error) {
      moved.push({ q: now.question, why: [`error: ${then.error ?? "none"} → ${now.error ?? "none"}`] });
    }
    continue;
  }
  const why = [];
  for (const kind of ["dates", "numbers", "identifiers"]) {
    const { lost, gained } = setDiff(then.facts[kind], now.facts[kind]);
    if (lost.length) why.push(`${kind} lost: ${lost.slice(0, 6).join(", ")}`);
    if (gained.length) why.push(`${kind} gained: ${gained.slice(0, 6).join(", ")}`);
  }
  if (then.facts.notFound !== now.facts.notFound) {
    why.push(now.facts.notFound ? "NOW SAYS IT CANNOT FIND IT" : "now finds what it previously could not");
  }
  if (why.length) moved.push({ q: now.question, why });
}

console.log(`\nbaseline recorded ${baseline.recorded_at?.slice(0, 16) ?? "?"} against ${baseline.target ?? "?"}`);
console.log("═".repeat(78));
if (!moved.length) {
  console.log(`  Nothing moved. All ${results.length} questions produced the same facts.`);
} else {
  console.log(`  ${moved.length} of ${results.length} questions changed:\n`);
  for (const m of moved) {
    console.log(`  ${m.q.slice(0, 88)}`);
    for (const w of m.why) console.log(`      ${w}`);
    console.log("");
  }
  // The one change that is almost never innocent, called out separately so it
  // does not sit unnoticed among ordinary data movement.
  const lostGround = moved.filter((m) => m.why.some((w) => w.includes("CANNOT FIND")));
  if (lostGround.length) {
    console.log(`  ${lostGround.length} question(s) now find NOTHING where they previously found something.`);
    console.log("  That is rarely explained by the data moving. Look at these first.");
  }
}
console.log("═".repeat(78));
console.log("Reported, not scored. Data legitimately moves; this says WHERE to look.");
