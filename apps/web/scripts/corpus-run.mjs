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
 * ── THE NOISE FLOOR, MEASURED RATHER THAN HOPED FOR ────────────────────────
 *
 * Two identical runs against an unchanged system, 87 questions, 2026-09-01:
 *
 *   found/not-found flipped     1     usable as a signal
 *   dates                      25
 *   identifiers                24
 *   numbers                    55     reported as a count, never enumerated
 *
 * So this is NOT a clean pass/fail instrument and must not be sold as one.
 * A quarter of questions move their date set between two runs of the same
 * question on the same data, because the model chooses WHICH of a client's
 * dates to mention — five expiries one run, three the next. That is selection
 * variance, not wrong data, and no amount of fact extraction removes it.
 *
 * What the numbers make it good for: reading. Twenty-five questions to skim
 * after a prompt change is a different task from ninety, and the one
 * found/not-found flip is worth looking at every time. What it is not good
 * for is gating a deploy, which is why it never exits non-zero.
 *
 * ── WHAT A DIFF MEANS, AND WHAT IT DOES NOT ────────────────────────────────
 *
 * A changed fact is NOT automatically a bug. The underlying data moves: a
 * renewal is processed, a ticket is closed, hours are logged. So this reports
 * and never fails a build, and it is deliberately NOT in `npm run gate`.
 *
 * ── IT COSTS ~$4 A RUN, NOT THE $1 THIS HEADER USED TO CLAIM ───────────────
 *
 * Measured on 2026-09-01 rather than estimated: **$42.31 of machine traffic in
 * one day**, against a daily spend cap of $100 whose action is `refuse`. Four
 * baseline runs plus probes and gate suites got 46% of the way to switching
 * MIRA off for real users.
 *
 * The cap does not exempt machine callers, and it should not — the budget is
 * one budget. But it means a bulk tool like this one can spend the money real
 * questions need, and the person running it finds out when colleagues start
 * getting "MIRA has reached today's spending limit".
 *
 * So this checks the cap BEFORE it starts, and refuses rather than warns. A
 * warning on a script somebody has already walked away from is not a control.
 * `--force` exists for the case where the run genuinely matters more than the
 * remaining budget, and it says what it is spending.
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
/**
 * ── `--concurrency N` ─────────────────────────────────────────────────────
 *
 * Six was a constant, and on 2026-09-01 it MANUFACTURED THE FAILURE IT THEN
 * REPORTED: Moonshot answered the burst with 429 "the engine is currently
 * overloaded", failover went to OpenRouter, and OpenRouter refused with 402.
 * **39 of 87 questions errored**, and the baseline written from that run was
 * one this script's own warning correctly calls useless — *"a baseline
 * recorded during an outage would report every later run as a regression."*
 *
 * The finding is real and worth having (see `npm run probe:providers`), but a
 * measurement instrument should not be the thing under measurement. Six still
 * being the default is deliberate: it is what the existing baseline was
 * recorded at, and quietly changing it would make this run and that one
 * incomparable — which is the population error this repository records three
 * times. Lower it explicitly when you want a clean run.
 */
const cArg = process.argv.indexOf("--concurrency");
const CONCURRENCY = cArg > -1 ? Math.max(1, Number(process.argv[cArg + 1])) : 6;
const FORCE = process.argv.includes("--force");
/**
 * ── `--tier cheap|medium|strong` (roadmap 6.16.4.2) ────────────────────────
 *
 * Forces every question onto one tier instead of letting the router choose.
 * Service-caller only, which is why it works from here and not from a browser:
 * `/api/brain/ask` honours `body.tier` when `identity.isServiceCaller`.
 *
 * WHAT IT IS FOR. 6.16.4 measured the cheap tier answering the NINE v1
 * questions 4-5x faster at 9/9, and then said plainly that nine questions
 * about one fixture client cannot decide a routing change — the population
 * that can is this corpus, 87 real questions people actually asked. This flag
 * is what makes that run possible without touching live routing for anybody
 * else, which reordering the model registry would have done.
 *
 * IT IS RECORDED IN THE BASELINE FILE. A baseline captured on a forced tier
 * and compared against a run on another one is a comparison between two
 * different systems wearing the same name, and nothing in the file would have
 * said so.
 */
const tierArg = process.argv.indexOf("--tier");
const TIER = tierArg > -1 ? process.argv[tierArg + 1] : null;
if (TIER && !["cheap", "medium", "strong"].includes(TIER)) {
  console.error(`--tier must be cheap, medium or strong (got "${TIER}")`);
  process.exit(1);
}
if (TIER) console.log(`tier: FORCED to ${TIER} (the router is not choosing)`);
else console.log("tier: router's choice, as in production");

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

/**
 * ── THE SPEND GUARD ────────────────────────────────────────────────────────
 *
 * `assistants.spend_cap_usd` is $100/day with `spend_cap_action = 'refuse'`,
 * and `lib/brain/limits.ts` counts EVERY call against it — human, eval and
 * machine alike. That is the right design: there is one budget. It also means
 * this script competes with the people the system exists for, and on
 * 2026-09-01 it took 46% of a day's cap before anyone noticed.
 *
 * Estimated from THIS system's own recent history rather than a constant: the
 * mean cost of the last few hundred priced calls, times the number of
 * questions about to be asked. A hardcoded figure would be wrong the first
 * time the default provider changed — which happened twice today.
 *
 * Refuses rather than warns, because a warning printed to a terminal nobody
 * is watching is not a control. `--force` overrides and prints what it is
 * about to spend.
 */
async function guardSpend(count) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.log("  (no Supabase credentials — spend guard skipped, and it says so rather than passing quietly)");
    return;
  }
  const h = { apikey: key, authorization: `Bearer ${key}` };
  const get = async (p) => {
    const r = await fetch(`${url}/rest/v1/${p}`, { headers: h });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  };

  // Singapore midnight, matching limits.ts exactly. Using UTC here would read
  // an eight-hour-old window and under-report the spend for most of the
  // working day — the same class of bug migration 0025 fixed in the views.
  const sgNow = new Date(Date.now() + 8 * 3600_000);
  const startSg = new Date(
    Date.UTC(sgNow.getUTCFullYear(), sgNow.getUTCMonth(), sgNow.getUTCDate()) - 8 * 3600_000
  ).toISOString();

  let spentToday = 0;
  const rows = await get(
    `ai_conversations?select=cost_usd&created_at=gte.${startSg}&cost_usd=not.is.null&limit=5000`
  );
  for (const r of rows) spentToday += Number(r.cost_usd ?? 0);

  // TESTING THE BRANCH THAT MATTERS, WITHOUT SPENDING TO REACH IT.
  //
  // The refusal path only fires near the cap, so proving it works would
  // otherwise mean burning through a day's budget first — and this repository
  // already records the lesson that a gate which correctly refuses everything
  // is indistinguishable from a gate that works until you test the case it is
  // supposed to LET THROUGH, and vice versa.
  //
  // Read-only and inert unless explicitly set. It substitutes the one number
  // that is hard to reach, never the cap and never the decision.
  if (process.env.CORPUS_ASSUME_SPENT_USD) {
    spentToday = Number(process.env.CORPUS_ASSUME_SPENT_USD);
    console.log(`  (CORPUS_ASSUME_SPENT_USD set — pretending $${spentToday.toFixed(2)} is already spent)`);
  }

  const recent = await get("ai_conversations?select=cost_usd&cost_usd=not.is.null&order=created_at.desc&limit=300");
  const perCall = recent.length ? recent.reduce((a, r) => a + Number(r.cost_usd ?? 0), 0) / recent.length : 0.05;
  const projected = perCall * count;

  const [assistant] = await get("assistants?select=spend_cap_usd,spend_cap_action&key=eq.mira");
  const cap = assistant?.spend_cap_usd != null ? Number(assistant.spend_cap_usd) : null;

  console.log(
    `spend: $${spentToday.toFixed(2)} used today` +
      (cap != null ? ` of $${cap.toFixed(2)} (${assistant.spend_cap_action})` : " — no cap set") +
      ` · this run ≈ $${projected.toFixed(2)} at $${perCall.toFixed(4)}/question`
  );

  if (cap == null) return;
  if (spentToday + projected < cap) return;

  const line =
    `REFUSING: this run would take today's spend to about $${(spentToday + projected).toFixed(2)}, ` +
    `over the $${cap.toFixed(2)} cap.`;
  if (!FORCE) {
    console.error(`\n${line}`);
    console.error(
      assistant.spend_cap_action === "refuse"
        ? "  Crossing it makes MIRA refuse REAL questions for the rest of the Singapore day.\n" +
          "  Wait for midnight SGT, raise the cap in the console, or pass --force if this run matters more."
        : "  The cap's action is 'alert', so nothing would break — but the budget is still one budget.\n" +
          "  Pass --force to go ahead."
    );
    process.exit(3);
  }
  console.log(`  --force: going ahead anyway. ${line}`);
}

await guardSpend(questions.length);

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
    // "www." stripped. The same domain arrived as www.tanwei.com.sg on one run
    // and tanwei.com.sg on the next; a prefix the model chooses to include or
    // omit is a fact about its prose, not about the client.
    out.add(m[0].toLowerCase().replace(/^www\./, ""));
  }
  for (const m of text.matchAll(/#(\d{3,})\b/g)) out.add(`ticket:${m[1]}`);
  return out;
}

/**
 * ── THIS DETECTOR WAS WRONG AND NEARLY PRODUCED A FALSE ALARM ──────────────
 *
 * The first version tested the WHOLE answer for a negative phrase, and
 * reported that **15 of 87 questions flipped between "found" and "not found"
 * on identical input** — which would be a serious reliability defect and was
 * about to be written up as one.
 *
 * Checked before reporting, by asking one of them five times sequentially
 * with no concurrency: **all five found the client.** Every answer opened
 * "Here's what I have on Star Florist". Two of the five also said, further
 * down, that there is no SSL record on file — a true statement about ONE
 * FIELD, which the whole-answer regex read as the answer failing.
 *
 * A negative sentence inside a successful answer is not a failed lookup. So
 * the test is anchored to the OPENING, where a genuine "I cannot find that"
 * lives — the system prompt requires the direct verdict in the first sentence
 * — and long answers are exempt outright, because an answer that goes on for
 * 400 characters has found something to talk about.
 *
 * Recorded at length because the near-miss is the lesson: the instrument
 * disagreed with the system, and the instrument was wrong. Same shape as the
 * ratios in CLAUDE.md — both inputs correct, the comparison invalid.
 */
const NOT_FOUND_PHRASE = /\b(no (?:match|record|result|data)|not on file|could not find|couldn't find|nothing on file|don't have|do not have|isn't on file|no client)\b/i;
const isNotFound = (text) => text.length < 400 && NOT_FOUND_PHRASE.test(text.slice(0, 200));

function factsOf(answer) {
  const text = String(answer ?? "");
  const d = dates(text);
  return {
    dates: [...d].sort(),
    numbers: [...numbers(text)].sort(),
    identifiers: [...identifiers(text)].sort(),
    notFound: isNotFound(text),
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
      body: JSON.stringify(TIER ? { question, tier: TIER } : { question }),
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
        // See --tier's comment: a baseline that does not say which tier
        // produced it can be diffed against a different one silently.
        tier: TIER ?? "router",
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

/**
 * SAY SO WHEN THE TWO SIDES WERE PRODUCED BY DIFFERENT SYSTEMS.
 *
 * A baseline recorded on the router's choice, diffed against a run forced to
 * one tier, is not a regression report — it is a comparison between two
 * configurations, and every difference it prints is expected. That is a
 * legitimate thing to want (it is exactly what 6.16.4.2 asks for) and an
 * illegitimate thing to READ AS A REGRESSION, so it is announced at the top
 * rather than left for somebody to work out from the numbers.
 *
 * Older baselines carry no `tier` field at all. Absent is reported as
 * "unrecorded" and never as "router": this file has too many entries about a
 * missing value being read as a benign one.
 */
const baselineTier = baseline.tier ?? null;
const runTier = TIER ?? "router";
if (baselineTier === null) {
  console.log(
    "\n  NOTE  this baseline predates tier recording, so which tier produced it is UNRECORDED — not 'the router'."
  );
} else if (baselineTier !== runTier) {
  console.log(
    `\n  ⚠  BASELINE TIER ${baselineTier} vs THIS RUN ${runTier} — this is a CONFIGURATION COMPARISON, not a regression report.`
  );
  console.log("     Every difference below is a difference between two systems. Read it that way.");
}

const before = new Map(baseline.results.map((r) => [r.question, r]));

const setDiff = (a = [], b = []) => ({
  lost: a.filter((x) => !b.includes(x)),
  gained: b.filter((x) => !a.includes(x)),
});

/**
 * ── SIGNAL AND NOISE ARE SEPARATED, AND THE SPLIT WAS MEASURED ─────────────
 *
 * The first working version reported every fact class equally and fired on
 * **58 of 87 questions with no change to the system at all** — two identical
 * runs, minutes apart. A 67% noise floor is not a regression detector; it is
 * a report nobody opens, which is worse than none because it costs a dollar
 * to produce.
 *
 * So the classes are tiered by how much they actually vary, measured rather
 * than assumed:
 *
 *   notFound flip   — a question that found something now finds nothing, or
 *                     the reverse. Rare, and almost never innocent.
 *   dates           — an expiry that moved. Stable between runs, because a
 *                     date is read rather than derived.
 *   identifiers     — a domain or ticket the answer names. Fairly stable once
 *                     normalised; the churn was mostly "www." coming and going.
 *   numbers         — VERY noisy. The model chooses which figures to mention,
 *                     so the same answer says "5 services" one run and lists
 *                     them the next. Counted, never enumerated.
 *
 * Only the first three are printed by default. `--all` prints numbers too,
 * for the case where a figure is exactly what changed.
 */
const SIGNAL = ["dates", "identifiers"];
const ALL = process.argv.includes("--all");

const moved = [];
const tally = { notFound: 0, dates: 0, identifiers: 0, numbers: 0, error: 0, new: 0 };

for (const now of results) {
  const then = before.get(now.question);
  if (!then) {
    tally.new++;
    moved.push({ q: now.question, why: ["NEW — not in the baseline"], signal: true });
    continue;
  }
  if (then.error || now.error) {
    if (then.error !== now.error) {
      tally.error++;
      moved.push({ q: now.question, why: [`error: ${then.error ?? "none"} → ${now.error ?? "none"}`], signal: true });
    }
    continue;
  }
  const why = [];
  let signal = false;

  if (then.facts.notFound !== now.facts.notFound) {
    tally.notFound++;
    signal = true;
    why.push(now.facts.notFound ? "NOW SAYS IT CANNOT FIND IT" : "now finds what it previously could not");
  }
  for (const kind of ["dates", "identifiers", "numbers"]) {
    const { lost, gained } = setDiff(then.facts[kind], now.facts[kind]);
    if (!lost.length && !gained.length) continue;
    tally[kind]++;
    if (SIGNAL.includes(kind)) signal = true;
    if (SIGNAL.includes(kind) || ALL) {
      if (lost.length) why.push(`${kind} lost: ${lost.slice(0, 6).join(", ")}`);
      if (gained.length) why.push(`${kind} gained: ${gained.slice(0, 6).join(", ")}`);
    }
  }
  if (why.length) moved.push({ q: now.question, why, signal });
}

const shown = moved.filter((m) => m.signal || ALL);

console.log(`\nbaseline recorded ${baseline.recorded_at?.slice(0, 16) ?? "?"} against ${baseline.target ?? "?"}`);
console.log("═".repeat(78));
if (!shown.length) {
  console.log(`  Nothing worth looking at. ${results.length} questions, no dates, identifiers or`);
  console.log(`  found/not-found verdicts changed.`);
} else {
  console.log(`  ${shown.length} of ${results.length} questions changed in a way worth reading:\n`);
  for (const m of shown) {
    console.log(`  ${m.q.slice(0, 88)}`);
    for (const w of m.why) console.log(`      ${w}`);
    console.log("");
  }
  const lostGround = moved.filter((m) => m.why.some((w) => w.includes("CANNOT FIND")));
  if (lostGround.length) {
    console.log(`  ${lostGround.length} question(s) now find NOTHING where they previously found something.`);
    console.log("  That is rarely explained by the data moving. Look at these first.\n");
  }
}

console.log("─".repeat(78));
console.log("  changed by class, out of " + results.length + ":");
console.log(`    found/not-found flipped   ${String(tally.notFound).padStart(3)}   <- almost never innocent`);
console.log(`    dates                     ${String(tally.dates).padStart(3)}`);
console.log(`    identifiers               ${String(tally.identifiers).padStart(3)}`);
console.log(`    numbers                   ${String(tally.numbers).padStart(3)}   <- noisy, not shown (--all to see)`);
if (tally.error || tally.new) console.log(`    errors ${tally.error} · new questions ${tally.new}`);
console.log("═".repeat(78));
console.log("Reported, never scored. Data legitimately moves; this says WHERE to look.");
