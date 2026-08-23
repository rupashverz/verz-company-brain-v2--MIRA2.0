/**
 * The block-level decisions behind the chat's markdown renderer.
 *
 * SEPARATED FROM THE COMPONENT ON PURPOSE. `components/markdown.tsx` is TSX,
 * which raw Node cannot parse, so anything living there cannot be tested by an
 * eval — and the one decision in this renderer that can go badly wrong is a
 * pure function over a string.
 *
 * ── THE DECISION THAT MATTERS ───────────────────────────────────────────────
 *
 * Telling a TABLE from a sentence containing a pipe. Get it wrong and
 *
 *     We migrated from Business 40 | ISV20 last year.
 *
 * becomes a one-row table that swallows the lines around it. That exact string
 * is real — it appears in `maintenance_history` notes, and it is the sentence
 * that once made "Business 40" map to three different hosting-type integers.
 *
 * So a table requires a header row AND a separator row beneath it. One piped
 * line is prose, always.
 */

/** `| a | b |` split into cells, leading and trailing pipes dropped. */
export function cells(line: string): string[] {
  return line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());
}

/**
 * A markdown separator row: `|---|`, `|---|---:|`, `:--- | ---:`.
 *
 * Requires at least two dashes per column. A single `-` would match an em-dash
 * bullet line, and MIRA emits those constantly.
 */
export function isSeparator(line: string): boolean {
  if (!line.includes("-")) return false;
  return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);
}

/** A line that could be a table row — necessary, never sufficient. */
export function looksLikeRow(line: string): boolean {
  return line.includes("|") && line.trim().length > 1;
}

/**
 * Does a table start at `i`? Header plus separator, both required.
 *
 * Returned as a helper rather than inlined so the eval tests the same function
 * the component calls, not a copy of its logic — the `readFixtureDates()`
 * lesson, where two callers disagreed about what a correct answer was.
 */
export function tableStartsAt(lines: string[], i: number): boolean {
  return looksLikeRow(lines[i]) && i + 1 < lines.length && isSeparator(lines[i + 1]);
}

/** A heading line, or null. `#`, `##`, `###` only. */
export function heading(line: string): { level: number; text: string } | null {
  const m = line.match(/^(#{1,3})\s+(.*)$/);
  return m ? { level: m[1].length, text: m[2] } : null;
}
