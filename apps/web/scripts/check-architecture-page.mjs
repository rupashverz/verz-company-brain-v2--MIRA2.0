/**
 * Report what `docs/ARCHITECTURE_DECISION.md` says that `content/architecture.html`
 * does not.
 *
 * WHY THIS EXISTS. `roadmap.html` is GENERATED from `docs/ROADMAP.md`, so the
 * two cannot drift and no check is needed. The architecture page is
 * hand-authored, because it is a designed document — a drawn system map, a
 * technology table, a set of comparisons — and rendering it from markdown
 * would lose the part that makes it worth having. The cost of that choice is
 * that it CAN drift, and a designed page reads as authoritative whether or not
 * it still is. This is what makes the drift visible.
 *
 * WHY IT IS A REPORT AND NOT A GATE. The blueprint is deliberately a summary
 * and will always be shorter than the ADR. A hard check would either fail
 * forever or be loosened until it never fired, and this repo already knows
 * what a check nobody can satisfy turns into. Same reasoning as the prompt
 * eval gate in §6.15: soft on purpose, stated on purpose.
 *
 *   npm run architecture:check
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const ADR = path.resolve(here, "../../../docs/ARCHITECTURE_DECISION.md");
const PAGE = path.resolve(here, "../content/architecture.html");

const adr = fs.readFileSync(ADR, "utf8");
const page = fs.readFileSync(PAGE, "utf8");

// Compare on TEXT, not markup: the page writes "&mdash;" where the ADR writes
// "—", and every heading carries HTML around it. Without this, everything
// looks missing and the report is noise.
const plain = (s) =>
  s.replace(/<[^>]+>/g, " ")
    .replace(/&mdash;|&ndash;/g, "-")
    .replace(/&middot;/g, "·")
    .replace(/&rsquo;|&lsquo;/g, "'")
    .replace(/&ldquo;|&rdquo;/g, '"')
    .replace(/&sect;/g, "§")
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .toLowerCase();

const pageText = plain(page);

// Every ## section of the ADR, and a distinctive phrase from each — the
// section's own heading words are the cheapest signal that survives rewording
// inside the section.
const sections = [...adr.matchAll(/^## (\d+(?:\.\d+)?)\. (.+)$/gm)].map((m) => ({
  n: m[1],
  title: m[2].replace(/\s*\(\d{4}-\d{2}-\d{2}\)\s*$/, "").replace(/\s+—.*$/, ""),
}));

// Numbers are the part of a document that goes stale silently and the part a
// reader will act on, so they are checked individually.
const FACTS = [
  ["36.1s", "average total latency"],
  ["12,857", "input tokens per call"],
  ["220 of 232", "conversations using 1-2 tool rounds"],
  ["472", "questions asked"],
  ["4 of 3,583", "site verification coverage"],
  ["2,500", "questions/day design point"],
  ["61", "revised build estimate low"],
  ["74", "revised build estimate high"],
];

console.log("ADR sections vs the blueprint page\n");
let missing = 0;
for (const s of sections) {
  const words = s.title.toLowerCase().split(/\s+/).filter((w) => w.length > 4);
  const hit = words.length === 0 || words.some((w) => pageText.includes(w));
  if (!hit) missing++;
  console.log(`  ${hit ? "covered" : "ABSENT "}  §${s.n} ${s.title}`);
}

console.log("\nFacts the page states, checked individually\n");
let stale = 0;
for (const [needle, what] of FACTS) {
  const inAdr = plain(adr).includes(needle.toLowerCase());
  const inPage = pageText.includes(needle.toLowerCase());
  const flag = inAdr && !inPage ? "ONLY IN ADR" : !inAdr && inPage ? "ONLY ON PAGE" : "agree     ";
  if (flag !== "agree     ") stale++;
  console.log(`  ${flag}  ${needle.padEnd(12)} ${what}`);
}

console.log(
  `\n${sections.length} sections, ${missing} not represented · ${FACTS.length} facts, ${stale} disagreeing`
);
console.log(
  missing || stale
    ? "\nNot a failure. The blueprint is a summary and is allowed to be shorter.\nRead the list and decide; docs/ARCHITECTURE_DECISION.md wins on any fact."
    : "\nThe page represents every ADR section and agrees on every checked fact."
);
