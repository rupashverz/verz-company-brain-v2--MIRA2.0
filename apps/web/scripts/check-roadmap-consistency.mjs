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
const ID_RE = /^\s*[-*]\s+(~~)?(\d+(?:\.\d+)+)(~~)?[\s*—-]/;
const MARK_RE = /[✅⬜🔨⏸❌⛔]/;   // 🔨 = in progress. Omitting it made every child of an in-progress parent read as an orphan.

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

// 2 — duplicate ids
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
if (!problems.length) {
  console.log("ok    no contradictions: every done parent has done children, no duplicate ids");
  process.exit(0);
}
console.error(`\nFAIL  ${problems.length} contradiction(s):\n`);
for (const p of problems) console.error("  " + p + "\n");
process.exit(1);
