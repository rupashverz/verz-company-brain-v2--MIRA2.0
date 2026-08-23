#!/usr/bin/env node
/**
 * The one decision in the chat's markdown renderer that can go badly wrong:
 * telling a TABLE from a sentence containing a pipe.
 *
 * Get it wrong and
 *
 *     We migrated from Business 40 | ISV20 last year.
 *
 * becomes a one-row table that swallows the lines around it. That string is
 * real — it appears in `maintenance_history` notes, and it is the sentence that
 * once made "Business 40" map to three different hosting-type integers.
 *
 * NO DATABASE, NO NETWORK, NO CREDENTIALS. Pure functions over strings, so it
 * runs in CI beside the other deterministic checks rather than only on a
 * machine with `.env.local`.
 *
 * It tests the SAME functions the component calls, not a copy of the logic —
 * the `readFixtureDates()` lesson, where a CLI fix and a console fix drifted
 * and the same prompt scored 9/9 one way and 8/9 the other.
 */
import { isSeparator, looksLikeRow, tableStartsAt, cells, heading } from "../lib/ui/markdown-blocks.ts";

let failed = 0;
const check = (what, ok, detail = "") => {
  console.log(`  ${ok ? "pass" : "FAIL"}  ${what}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failed++;
};

console.log("\nmarkdown block detection\n");

// ── separators ──────────────────────────────────────────────────────────────
console.log("1. what counts as a separator row");
for (const [line, want] of [
  ["|---|---|", true],
  ["| --- | --- |", true],
  ["|:---|---:|", true],
  ["---|---", true],
  // A single dash is an em-dash bullet, which MIRA emits constantly.
  ["|-|-|", false],
  ["- Domain expires soon", false],
  ["— renewed", false],
  ["", false],
  ["| Client | Service |", false],
]) {
  check(`${JSON.stringify(line)} -> ${want}`, isSeparator(line) === want);
}

// ── THE TRAP ────────────────────────────────────────────────────────────────
console.log("\n2. prose containing a pipe is NOT a table");
{
  const prose = ["We migrated from Business 40 | ISV20 last year.", "It has a pipe and no separator."];
  check("a piped sentence with no separator beneath it", !tableStartsAt(prose, 0));
  check("...even though the line itself looks like a row", looksLikeRow(prose[0]));

  // And the shape that IS a table.
  const table = ["| Client | Expires |", "|---|---|", "| Kumon | 24 Sep 2026 |"];
  check("a header followed by a separator IS a table", tableStartsAt(table, 0));
  check("but not starting at the separator itself", !tableStartsAt(table, 1));
}

// ── cells ───────────────────────────────────────────────────────────────────
console.log("\n3. cells");
{
  const c = cells("| **Kumon Asia** | 24 Sep 2026 | 1,200.00 |");
  check("pipes stripped, values trimmed", c.length === 3 && c[0] === "**Kumon Asia**" && c[2] === "1,200.00",
    JSON.stringify(c));
  const noEdges = cells("a | b");
  check("a row without edge pipes still splits", noEdges.length === 2, JSON.stringify(noEdges));
}

// ── headings ────────────────────────────────────────────────────────────────
console.log("\n4. headings");
for (const [line, want] of [
  ["# One", 1],
  ["## Two", 2],
  ["### Three", 3],
  // Four is not a heading here: MIRA is told to use at most three, and a
  // renderer that accepts more would display something the prompt forbids.
  ["#### Four", null],
  ["#NoSpace", null],
  ["Not a heading", null],
]) {
  const got = heading(line);
  check(`${JSON.stringify(line)} -> ${want ?? "not a heading"}`, (got?.level ?? null) === want);
}

console.log(failed === 0 ? "\nAll checks passed." : `\n${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
