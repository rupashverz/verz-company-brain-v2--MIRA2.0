/**
 * eval:figure-check — 6.15.5.
 *
 * ── THE CASES THAT MATTER ARE THE ONES IT MUST NOT FLAG ───────────────────
 *
 * A hallucination detector earns its place by being quiet on correct answers.
 * If it fires on the true cases, the first thing anybody does is stop reading
 * it, and then it is worse than nothing — the same argument this repository
 * already made for the feedback detector (*"'wrong' is feedback, 'the hosting
 * record is wrong' is a question, and misreading the second swallows a real
 * request in silence"*), which is why that one carries 25 cases and most of
 * them are false positives it must not produce.
 *
 * So most of what follows is a correct answer that must come back clean:
 * a date written five different ways, an amount whose payload holds a
 * different number of decimal places, a count the model derived, a year in
 * prose, and a figure the ASKER supplied.
 *
 * The last section runs the positives, because a detector that flags nothing
 * would pass every test above vacuously — the failure this file records under
 * CP8, and again in the eval written to prevent vacuous passes that was itself
 * vacuous.
 */
import { datesIn, amountsIn, checkFigures } from "../lib/brain/figure-check.ts";

let pass = 0;
let fail = 0;
const ok = (label, cond, detail) => {
  console.log(`  ${cond ? "PASS" : "FAIL"}  ${label}${detail ? `  — ${detail}` : ""}`);
  cond ? pass++ : fail++;
};

console.log("FIGURE CHECK — 6.15.5\n");

// ── 1. Extraction ─────────────────────────────────────────────────────────
console.log("1. What counts as a date, and what does not\n");
ok("ISO", datesIn("expires 2026-10-18").includes("2026-10-18"));
ok("day-month-year in words", datesIn("expires 18 Oct 2026").includes("2026-10-18"));
ok("full month name", datesIn("expires 18 October 2026").includes("2026-10-18"));
ok("month-first with a comma", datesIn("expires Oct 18, 2026").includes("2026-10-18"));
ok("slashes, read day-first AND month-first", datesIn("18/10/2026").includes("2026-10-18"));
ok(
  "a YEAR ALONE IS NOT A DATE",
  datesIn("a client since 2019, on the Gold plan").length === 0,
  "otherwise every sentence with a year in it becomes a claim"
);
ok("an impossible date is not collected", datesIn("2026-13-45").length === 0);

console.log("\n2. What counts as an amount\n");
ok("dollar sign", amountsIn("the contract is $1,234.50").includes("1234.5"));
ok("SGD", amountsIn("SGD 4800 a year").includes("4800"));
ok(
  "A BARE NUMBER IS NOT AN AMOUNT",
  amountsIn("5 tickets, 3 of them resolved, 40 hours left").length === 0,
  "counts and hours are DERIVED by the model and appear in no payload — flagging them would fire on almost every correct answer"
);
ok("zero is ignored", amountsIn("$0").length === 0, "a nil balance is not a quoted figure");

// ── 3. Correct answers must come back clean ───────────────────────────────
console.log("\n3. Correct answers, which must NOT be flagged\n");
const payload = JSON.stringify({
  client: "ABC Pte Ltd",
  domains: [{ domain: "abc.com", expires_at: "2026-10-18T00:00:00+00:00" }],
  plans: [{ plan_type: "WP Maintenance (Basic)", end_date: "2026-09-28", contract_value: "1234.50" }],
  tickets: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }],
});

for (const [label, answer] of [
  ["ISO in, words out", "abc.com expires on 18 Oct 2026."],
  ["ISO in, ISO out", "abc.com expires on 2026-10-18."],
  ["ISO in, month-first out", "abc.com expires on October 18, 2026."],
  ["a timestamped payload still supports a plain date", "The plan ends 28 Sep 2026."],
  ["an amount with fewer decimals than the payload", "The contract is $1,234.50."],
  ["a derived count", "There are 5 tickets, 3 of them still open."],
  ["a year in prose", "They have been a client since 2019."],
]) {
  const r = checkFigures(answer, [payload]);
  ok(label, r.unsupported.length === 0, r.unsupported.length ? `flagged ${r.unsupported.join(", ")}` : "clean");
}

const askerSupplied = checkFigures(
  "You asked about 2026-12-25 — nothing expires that day.",
  [payload],
  "what expires on 2026-12-25?"
);
ok(
  "a figure the ASKER supplied is quoted, not invented",
  askerSupplied.unsupported.length === 0,
  "the question is part of the haystack; without that this is the commonest false alarm there is"
);

// ── 4. And it must actually fire ──────────────────────────────────────────
console.log("\n4. The positives — without these, every check above passes vacuously\n");
const invented = checkFigures("abc.com expires on 3 March 2027.", [payload]);
ok(
  "a date from nowhere is flagged",
  invented.unsupported.includes("2027-03-03"),
  invented.unsupported.join(", ") || "NOTHING FLAGGED"
);
const inventedMoney = checkFigures("The contract is $9,999.", [payload]);
ok(
  "an amount from nowhere is flagged",
  inventedMoney.unsupported.includes("$9999"),
  inventedMoney.unsupported.join(", ") || "NOTHING FLAGGED"
);
ok(
  "no tools ran, so every figure is unsupported",
  checkFigures("It expires 18 Oct 2026.", []).unsupported.length === 1,
  "an answer with figures and no lookups is exactly the shape worth seeing"
);
ok(
  "an answer with no figures is not 'clean', it is UNCHECKED",
  checkFigures("I could not find that client.", [payload]).checked === 0,
  "`checked: 0` is reported so a screen can tell 'nothing to check' from 'checked and fine' — absence corroborating nothing, again"
);

// ── 5. It must never throw into the answer path ───────────────────────────
console.log("\n5. It cannot cost an answer\n");
let threw = false;
try {
  checkFigures(null, null, null);
} catch {
  threw = true;
}
ok("garbage in does not throw", !threw, "a flag is a courtesy on top of a working answer");

/**
 * ── 6. THE SEAMS MUST FORWARD IT, WHICH IS WHERE IT ACTUALLY BROKE ────────
 *
 * The check computed correctly and `figure_check` was NULL on every row of the
 * run that computed it, because `reasoners.ts` rebuilds the result field by
 * field and did not name this one. A seam that ENUMERATES is a seam that
 * forgets — the same defect this repository already records about `usage`,
 * which the reasoner returned and the route threw away, leaving every cost
 * figure an estimate.
 *
 * Read as text rather than executed: both files reach for the `@/lib` alias,
 * which raw Node cannot resolve, and `check-eval-imports` exists to keep it
 * that way. Three named hops, because a green unit test on the extractor says
 * nothing about whether the verdict survives to the database.
 */
import { readFileSync as _read } from "node:fs";
const src = (p) => _read(new URL(p, import.meta.url), "utf8");

console.log("\n6. The verdict must survive every hop to the database\n");
ok(
  "the reasoner attaches it to its result",
  /figureCheck:\s*checkFigures\(/.test(src("../lib/brain/reasoner.ts")),
  "computed where the answer and the real tool payloads are both in hand"
);
ok(
  "the reasoner SEAM forwards it",
  /figureCheck:\s*r\.figureCheck/.test(src("../lib/brain/reasoners.ts")),
  "this is the hop that dropped it, and nothing else would have noticed"
);
ok(
  "the route reads it off the result",
  /figureCheck\s*=\s*result\.figureCheck/.test(src("../app/api/brain/ask/route.ts")),
  ""
);
ok(
  "the route writes it with the conversation row",
  /figure_check:\s*figureCheck/.test(src("../app/api/brain/ask/route.ts")),
  "written WITH the row, not patched in after — a follow-up UPDATE can fail on its own and leave NULL, which this column defines as 'never checked'"
);

console.log(`\n${fail === 0 ? "all checks passed" : `${fail} failed`}`);
process.exitCode = fail === 0 ? 0 : 1;
