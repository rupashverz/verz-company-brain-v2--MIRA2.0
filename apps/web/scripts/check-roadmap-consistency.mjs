/**
 * Does the roadmap contradict itself?
 *
 * WHY THIS EXISTS. Marking 16.0.7 sub-tasks off, I struck through `16.0.7.2`
 * while `16.0.7.2.2` was still open — a parent claiming completion over an
 * unfinished child. With 508 tracked tasks and a percentage on the front page,
 * that is not a cosmetic slip: **the progress bar becomes a number that
 * overstates itself, and a dashboard which overstates its own success is worse
 * than none.** This repo has said that before, about the console reporting 289
 * questions when real human usage was 37.
 *
 * The dotted ids already encode the hierarchy, so the check is free: `16.0.7.2`
 * is the parent of `16.0.7.2.2` because one id is a prefix of the other.
 *
 * THREE THINGS IT CHECKS, each because it silently breaks the percentage:
 *
 *   1. A DONE parent with an OPEN descendant. The work is not finished and the
 *      bar says it is.
 *   2. A duplicate id. Two tasks numbered the same are counted twice and only
 *      one of them can be found by anyone reading.
 *   3. REMOVED - see the note below. It never found anything real.
 *
 *
 * It does NOT check that an open parent has open children — a parent can be
 * open purely because it is a heading for work not yet decomposed, which is
 * the normal state for every phase after 0.
 *
 *   npm run roadmap:consistent
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const md = fs.readFileSync(path.resolve(here, "../../../docs/ROADMAP.md"), "utf8");

/* A task line is a bullet whose first token is a dotted id, optionally struck
   through. Prose that mentions an id is not a task.

   THE MARKER IS NOT ALWAYS NEXT TO THE ID. Two formats are both in use and both
   legitimate:

     - 2.4.1.2 ✅ Edit the system prompt
     - 2.4.1 **Identity & behaviour** — ✅

   A first version required the marker immediately after the id, parsed only the
   first format, and reported 160 false "orphan" problems — every child of a
   heading-style parent. **A check that cries wolf 160 times is worse than no
   check**, and it is the 520-findings sweep again, which Rupash rejected for
   exactly this reason. Take the id from the start and the FIRST status marker
   from anywhere on the line. */
/* Letters too — `16.A.1`, `16.B.9`, `16.E.2`. A digits-only pattern made all
   56 Phase A–G tasks invisible to this check and to the page's task index,
   while both reported a confident total. */
const ID_RE = /^\s*[-*]\s+(~~)?(\d+(?:\.[0-9A-Za-z]+)+)(~~)?[\s*—-]/;
const MARK_RE = /[✅▶⬜⏸❌⛔]|🔨/u;   // see build-roadmap-page: the hammer is a surrogate pair   // 🔨 = in progress. Omitting it made every child of an in-progress parent read as an orphan.

const tasks = new Map();          // id -> { status, line, dupes }
let lineNo = 0;
const dupes = [];
for (const line of md.split(/\r?\n/)) {
  lineNo++;
  const m = line.match(ID_RE);
  if (!m) continue;
  const mk = line.match(MARK_RE);
  if (!mk) continue;
  const id = m[2];
  const status = mk[0];
  if (tasks.has(id)) { dupes.push({ id, first: tasks.get(id).line, again: lineNo }); continue; }
  tasks.set(id, { status, line: lineNo });
}

const DONE = new Set(["✅", "❌"]);   // finished or retired: no open work below either
const OPEN = new Set(["⬜"]);

const parentOf = (id) => id.slice(0, id.lastIndexOf("."));

const problems = [];

// 1 — done parent, open descendant
for (const [id, t] of tasks) {
  if (!DONE.has(t.status)) continue;
  for (const [other, o] of tasks) {
    if (other === id || !other.startsWith(id + ".")) continue;
    if (OPEN.has(o.status)) {
      problems.push(
        `line ${t.line}: ${id} is marked done, but ${other} (line ${o.line}) is still open.\n` +
        `        A parent cannot be finished while its own step is not. The percentage on\n` +
        `        /admin/roadmap counts both, so this makes the bar overstate itself.`
      );
    }
  }
}

// 2 — more than one thing "doing now"
//
// The whole point of ▶ is that it answers "what are you on right now" with one
// item. Two is the same as none: the reader has to guess again.
{
  const now = [...tasks].filter(([, t]) => t.status === "▶");
  if (now.length > 1) {
    problems.push(
      `${now.length} tasks are marked "doing now" (${now.map(([id]) => id).join(", ")}).\n` +
      `        At most one. Two is the same as none — the reader has to guess again.`
    );
  }
}

// 3 — duplicate ids
for (const d of dupes) {
  problems.push(
    `line ${d.again}: ${d.id} is defined twice (also line ${d.first}).\n` +
    `        Counted twice by the progress bar, and only one is findable by anyone reading.`
  );
}

/* 3 — ORPHANS: REMOVED 2026-08-21, after three iterations and zero true
   positives.

   The rule was "a child whose parent id does not exist is unreachable from the
   outline". It fired 160 times, then 133, then 27, each time for a different
   structural reason that was entirely legitimate: a heading-style parent, an
   in-progress marker the parser did not know, and finally section 15, whose
   parents are named "Phase 0" rather than numbered 15.0.

   Three false-positive causes and nothing real is not a rule that needs a
   fourth patch. Its premise is wrong: in a document where the numbering IS the
   outline, an id nobody wrote a parent line for is still perfectly findable.

   Deleting it is the same judgement Rupash made about the sweep that produced
   520 findings nobody worked through. A check people learn to ignore is worse
   than no check, because it teaches them to ignore the two beside it that do
   work — and those two found seven real contradictions on their first run. */

console.log(`tasks parsed: ${tasks.size}`);

/* A CHECK THAT PARSES NOTHING MUST NOT PASS. A stray edit to ID_RE once left
   this reporting "tasks parsed: 0 — ok, no contradictions", which is the most
   dangerous output a checker can produce: perfectly green, and blind. The
   floor is deliberately well below the real count (490 today) so it catches a
   broken pattern without failing every time a few tasks are struck through. */
if (tasks.size < 100) {
  console.error(
    `\nFAIL  only ${tasks.size} tasks parsed from a document that holds hundreds.\n` +
    `      The pattern is broken, not the roadmap. A checker that parses nothing\n` +
    `      and reports "ok" is worse than no checker.`
  );
  process.exit(1);
}


/* ── THE PHASE TABLE COUNTS ITSELF, AND HAD STOPPED ──────────────────────────
   §16 opens with a table whose Items column is hand-maintained inside a
   document that is otherwise generated. On 2026-08-23 four of its seven rows
   were wrong — three because that day's work added items, one that had been
   stale for longer — and nobody re-derives a number like that by reading.

   Same defect as the blueprint's footer claiming "47 items" when §16 held 72,
   found the same afternoon. The fix is the same: compute it, compare it, fail.

   THE RULE, recovered by reproducing four of the seven rows exactly rather than
   by deciding what it ought to be:

       Items = distinct top-level ids in the phase - merged - gated

   Gated work is excluded because it is not scheduled and the Days column beside
   it does not cost it. A merged id is not work at all. Sub-items (16.B.9.1) are
   not counted; the column has always been top-level items. */
/* THE OPTIONAL LABEL MUST NOT SWALLOW THE COLUMN BREAK. The first version
   ended the group with `)?\|` and no `\s*` between them, so it matched
   `| A — speed |` and NEVER matched `| 0 | ` — with no label to consume,
   the space before the pipe had nowhere to go. Phase 0 went unchecked while
   this reported green, and the MISSING-ROW half below is what exposed it. */
const PHASE_ROW = /^\|\s*(0|[A-G])(?:\s*—[^|]*)?\s*\|\s*\*{0,2}(\d+)\*{0,2}\s*\|/gm;
const phaseIds = new Map();      // "phase|id" -> { merged, gated }
for (const line of md.split(/\r?\n/)) {
  const m = line.match(/^[ ]*[-*][ ]+(?:~~)?(16\.([0A-Z]+)\.[0-9]+)(?:~~)?(?![.0-9])/);
  if (!m) continue;
  const [, id, phase] = m;
  const key = phase + "|" + id;
  const prev = phaseIds.get(key) ?? { merged: false, gated: false };
  /* An id appears twice — once in the phase summary list, once in the detail
     section — and only one of the two carries the marker. Take the union, or a
     gated item counts as scheduled because its summary line was terser. */
  phaseIds.set(key, {
    merged: prev.merged || line.includes("➡️"),
    gated: prev.gated || line.includes("⏸"),
  });
}
const perPhase = {};
for (const [key, v] of phaseIds) {
  const phase = key.split("|")[0];
  perPhase[phase] ??= 0;
  if (!v.merged && !v.gated) perPhase[phase]++;
}
let row;
let rowsChecked = 0;
while ((row = PHASE_ROW.exec(md))) {
  const [, phase, claimed] = row;
  const actual = perPhase[phase];
  if (actual === undefined) continue;      // Phase G carries no numeric row
  rowsChecked++;
  if (Number(claimed) !== actual) {
    problems.push(
      `§16 phase table: row "${phase}" claims ${claimed} items; the document holds ${actual} ` +
      `(top-level ids, minus merged, minus gated).\n` +
      `        A hand-maintained count inside a generated document. Correct the table.`
    );
  }
}
/* AND A ROW THAT IS SIMPLY GONE. Proven by deleting one: the wrong-count case
   failed correctly and the deleted-row case passed, because the other six rows
   kept rowsChecked above zero. A phase holding scheduled work and carrying no
   row is the table quietly under-reporting the programme, which is the exact
   direction the 47-vs-72 footer was wrong in. */
const rowPhases = new Set([...md.matchAll(PHASE_ROW)].map((m) => m[1]));
for (const [phase, items] of Object.entries(perPhase)) {
  if (items > 0 && !rowPhases.has(phase)) {
    problems.push(
      `§16 phase table: phase "${phase}" holds ${items} scheduled item(s) and has NO ROW in the table.
` +
      `        A missing row reads as a phase with no work in it.`
    );
  }
}
/* A table this check cannot read is a table it silently stops guarding — the
   same hole as a FACTS row matching neither document and printing "agree". */
if (!rowsChecked) {
  problems.push(
    "§16 phase table: no rows matched the pattern this check reads.\n" +
    "        Either the table changed shape or it is gone. Fix the pattern or\n" +
    "        delete the check; one that looks at nothing reports green forever."
  );
}

/* ── THE "N OPEN" SUMMARY, AGAINST THE TABLE IT SUMMARISES ────────────────

   Written by hand, and wrong twice. It read "five open" for three days after
   R35-R41 were added, and on 2026-09-07 it read "six open - R5, R24, R25,
   R30, R35, R42" when every one of those was already struck through in the
   table directly above it.

   Both times it cost the attention a real item costs, and pointed the wrong
   way: first a growing list looked settled, then a finished one looked busy.
   The line already carried an instruction to recount when adding a row. An
   instruction to the next person is not a mechanism, which is the lesson the
   rest of this repository keeps re-learning.

   An OPEN request row is `| R<n> |`; a closed one is struck, `| ~~R<n>~~ |`.
   Sub-numbered rows (R39.1) are deliberately not counted, because the page
   that renders this figure does not count them either -- two different
   answers to "how many are open" is the defect, not the number. */
const openRows = [...md.matchAll(/^\| (R\d+) \|/gm)].map((m) => m[1]);
const summaryLine = md.match(/^\*\*(\w+) open\b([^\n]*)/m);
if (!summaryLine) {
  problems.push(
    'the "N open" summary line is gone.\n' +
      "        It is the first thing anybody reads under the request table. If it\n" +
      "        moved, fix this check; if it was deleted, that is the thing to notice."
  );
} else {
  const WORDS = {
    zero: 0, none: 0, nothing: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
    seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
    thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
    eighteen: 18, nineteen: 19, twenty: 20,
  };
  const claimed = WORDS[summaryLine[1].toLowerCase()] ?? Number(summaryLine[1]);
  if (!Number.isFinite(claimed)) {
    problems.push(`the summary says "${summaryLine[1]} open" and this check cannot read that as a number.`);
  } else if (claimed !== openRows.length) {
    problems.push(
      `the summary says ${claimed} open; the table has ${openRows.length} unstruck request row(s): ${openRows.join(", ") || "none"}.`
    );
  }

  /* The NAMES too, when it lists them. A plausible count naming the wrong
     rows is exactly how the 2026-09-07 version survived being re-edited. */
  const named = [...(summaryLine[2] ?? "").matchAll(/R\d+/g)].map((m) => m[0]);
  const missing = openRows.filter((r) => !named.includes(r));
  const phantom = named.filter((r) => !openRows.includes(r));
  if (named.length && (missing.length || phantom.length)) {
    problems.push(
      'the "N open" summary names the wrong rows.\n' +
        (phantom.length ? `        it lists ${phantom.join(", ")}, struck through in the table.\n` : "") +
        (missing.length ? `        it omits ${missing.join(", ")}, which are open.` : "")
    );
  }
}

if (!problems.length) {
  console.log("ok    no contradictions: every done parent has done children, no duplicate ids");
  process.exit(0);
}
console.error(`\nFAIL  ${problems.length} contradiction(s):\n`);
for (const p of problems) console.error("  " + p + "\n");
process.exit(1);
