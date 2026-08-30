/**
 * THE REAL `brainTools` ARRAY, read out of `lib/brain/tools.ts` itself.
 *
 * `tools.ts` cannot be imported by raw Node — it carries `@/lib` path aliases
 * that only the bundler resolves, which is why `evals/permission-order.mjs`
 * and friends read `route.ts` as text rather than calling it. But the tool
 * DEFINITIONS in that file are pure data: `{ name, description, parameters }`
 * and nothing else, with the dispatch living separately in
 * `executeBrainTool`. So the array can be extracted and evaluated without
 * executing any of the module around it.
 *
 * **The point is that there is no second copy.** `scripts/compare-paths.mjs`
 * and `scripts/compare-tools.mjs` both hand-wrote their tool descriptions,
 * which is fine for comparing two SHAPES and useless for measuring the real
 * descriptions — a harness with its own copy of the text under test measures
 * the copy. This reads the file that ships.
 *
 * Fails loudly rather than silently returning fewer tools: an extraction that
 * quietly missed half the array would make every measurement built on it wrong
 * in the flattering direction.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOLS_PATH = path.join(HERE, "..", "lib", "brain", "tools.ts");

const OPEN = "export const brainTools: LlmToolDef[] = [";

/** Every tool definition exactly as `lib/brain/tools.ts` declares it. */
export function loadRealToolDefs() {
  const src = fs.readFileSync(TOOLS_PATH, "utf8");
  const start = src.indexOf(OPEN);
  if (start === -1) {
    throw new Error(
      `real-tool-defs: could not find "${OPEN}" in lib/brain/tools.ts — the declaration was renamed or retyped, ` +
        "and this extractor must be updated rather than left to return nothing."
    );
  }

  // Brace-match from the opening `[` to its partner, skipping anything inside
  // a string or a comment. A naive indexOf("];") lands inside the first
  // description that happens to contain that pair.
  const from = start + OPEN.length - 1;
  let depth = 0;
  let end = -1;
  let i = from;
  while (i < src.length) {
    const c = src[i];
    const two = src.slice(i, i + 2);
    if (two === "//") {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (two === "/*") {
      i += 2;
      while (i < src.length && src.slice(i, i + 2) !== "*/") i++;
      i += 2;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      const q = c;
      i++;
      while (i < src.length && src[i] !== q) {
        if (src[i] === "\\") i += 2;
        else i++;
      }
      i++;
      continue;
    }
    if (c === "[") depth++;
    else if (c === "]") {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
    i++;
  }
  if (end === -1) throw new Error("real-tool-defs: the brainTools array is not brace-balanced — extraction aborted.");

  const body = src.slice(from, end + 1);
  let defs;
  try {
    // The array is `{name, description, parameters}` objects and nothing else:
    // no identifiers, no calls, no TS syntax inside. If that ever stops being
    // true this throws, which is the correct outcome.
    defs = new Function(`"use strict"; return (${body});`)();
  } catch (err) {
    throw new Error(
      `real-tool-defs: brainTools is no longer a plain data literal (${err.message}). ` +
        "Something executable was added to a tool definition; this extractor must not guess around it."
    );
  }

  if (!Array.isArray(defs) || defs.length === 0) throw new Error("real-tool-defs: extracted no tools.");
  for (const d of defs) {
    if (!d || typeof d.name !== "string" || typeof d.description !== "string" || !d.parameters) {
      throw new Error(`real-tool-defs: a tool came out malformed: ${JSON.stringify(d)?.slice(0, 120)}`);
    }
  }
  return defs;
}

/** OpenAI/Moonshot wire shape. */
export function asChatTools(defs) {
  return defs.map((d) => ({ type: "function", function: { name: d.name, description: d.description, parameters: d.parameters } }));
}
