/**
 * Does every row of the external-review ledger point at work that exists?
 *
 * WHY THIS EXISTS. Rupash, 2026-08-23: *"I have not checked properly and need
 * you to double check and ensure you updated all the pointers and added them
 * properly in ROADMAP and Architecture."*
 *
 * He is right to want that checked rather than asserted, and this session has
 * earned the doubt: three of the pointers were filed as NEW items when Phase B
 * had owned them since it was written, and the fast-lane pointer was reported as
 * "already tracked" when 16.A.6 was one line that did not contain the idea.
 *
 * Both failures share a shape — a ledger row naming an item id is not evidence
 * that the item says what the row claims. This closes only the half that can be
 * checked mechanically, and says so:
 *
 *   1. the ledger exists in BOTH documents of record
 *   2. both carry the same number of rows, and it matches the stated count
 *   3. EVERY roadmap id cited in either ledger resolves to a real task
 *   4. the two ledgers cite the same set of ids
 *
 * WHAT IT CANNOT CHECK is whether an item's TEXT actually covers the pointer.
 * That is a judgement, and 16.A.6 is the standing example: it cited a real id,
 * the id resolved, and the item was still wrong. Stated here so nobody reads a
 * green run as "the review is fully adopted".
 *
 *   npm run review:ledger
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROADMAP = fs.readFileSync(path.resolve(here, "../../../docs/ROADMAP.md"), "utf8");
const PAGE = fs.readFileSync(path.resolve(here, "../content/architecture.html"), "utf8");

const problems = [];
const NL = String.fromCharCode(10);

/* Every task id the roadmap actually defines, at any depth. A row may cite a
   sub-item (16.F.6.1) or a parent (16.B.9), and both must resolve. */
const defined = new Set(
  [...ROADMAP.matchAll(/^[ ]*[-*][ ]+(?:~~)?(16\.[0A-Z]+(?:\.[0-9]+)+)(?:~~)?(?![.0-9])/gm)].map((m) => m[1])
);
if (defined.size < 100) {
  problems.push(`only ${defined.size} task ids parsed from ROADMAP.md — the pattern is broken, not the roadmap`);
}

/* ── the roadmap's ledger ────────────────────────────────────────────────── */
const rmStart = ROADMAP.indexOf("### The 2026-08-23 external review, pointer by pointer");
if (rmStart < 0) {
  problems.push("ROADMAP.md no longer contains the review ledger heading");
}
const rmEnd = rmStart < 0 ? -1 : ROADMAP.indexOf(NL + "**What the review got wrong", rmStart);
const rmLedger = rmStart < 0 || rmEnd < 0 ? "" : ROADMAP.slice(rmStart, rmEnd);
const rmRows = [...rmLedger.matchAll(/^\|\s*(\d+)\s*\|/gm)].map((m) => Number(m[1]));

/* ── the blueprint's ledger ──────────────────────────────────────────────── */
const pgStart = PAGE.indexOf("An outside review, pointer by pointer");
if (pgStart < 0) {
  problems.push("architecture.html no longer contains the review section");
}
const pgEnd = pgStart < 0 ? -1 : PAGE.indexOf("</table>", pgStart);
const pgLedger = pgStart < 0 || pgEnd < 0 ? "" : PAGE.slice(pgStart, pgEnd);
const pgRows = [...pgLedger.matchAll(/<td class="num">(\d+)<\/td>/g)].map((m) => Number(m[1]));

/* ── 1 + 2: both present, same size, matching the stated count ──────────── */
const STATED = 26;
if (rmRows.length !== STATED) {
  problems.push(`ROADMAP ledger has ${rmRows.length} rows; the text beside it says ${STATED}`);
}
if (pgRows.length !== STATED) {
  problems.push(`blueprint ledger has ${pgRows.length} rows; the text beside it says ${STATED}`);
}
if (rmRows.length && pgRows.length && rmRows.join() !== pgRows.join()) {
  problems.push(
    `the two ledgers number their rows differently.${NL}` +
    `        roadmap:   ${rmRows.join(",")}${NL}` +
    `        blueprint: ${pgRows.join(",")}`
  );
}

/* ── 3: every cited id resolves ─────────────────────────────────────────── */
const cite = (text) => new Set([...text.matchAll(/\b(16\.[0A-Z]+(?:\.[0-9]+)+)\b/g)].map((m) => m[1]));
const rmCited = cite(rmLedger);
const pgCited = cite(pgLedger);

for (const [where, set] of [["ROADMAP", rmCited], ["blueprint", pgCited]]) {
  for (const id of set) {
    if (!defined.has(id)) {
      problems.push(
        `${where} ledger cites ${id}, and ROADMAP.md defines no such task.${NL}` +
        `        A row pointing at nothing reads as adopted work that does not exist.`
      );
    }
  }
}

/* ── 4: the two ledgers agree on which items they point at ──────────────── */
const onlyRm = [...rmCited].filter((id) => !pgCited.has(id));
const onlyPg = [...pgCited].filter((id) => !rmCited.has(id));
if (onlyRm.length || onlyPg.length) {
  problems.push(
    `the two ledgers cite different items — one document has been updated and the other has not.${NL}` +
    (onlyRm.length ? `        only in ROADMAP:   ${onlyRm.join(", ")}${NL}` : "") +
    (onlyPg.length ? `        only in blueprint: ${onlyPg.join(", ")}` : "")
  );
}

console.log(
  `review ledger: ${rmRows.length} rows in ROADMAP, ${pgRows.length} on the blueprint, ` +
  `${rmCited.size} distinct items cited, ${defined.size} tasks defined`
);

if (problems.length) {
  console.error(`${NL}FAIL  ${problems.length} problem(s):${NL}`);
  for (const p of problems) console.error("  " + p + NL);
  process.exit(1);
}
console.log("ok    every row resolves to a real task, and both documents agree");
console.log("      (this cannot check whether an item's TEXT covers its pointer — 16.A.6 cited a");
console.log("       real id, resolved green, and was still wrong. That half stays a judgement.)");
