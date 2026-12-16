/**
 * NO SERVER FILE READS A VALUE OUT OF A "use client" FILE.
 *
 *   node scripts/check-client-imports.mjs
 *
 * ── THE SCREEN THIS WAS NEEDED FOR ────────────────────────────────────────
 *
 * The site history page (server) imported the LABELS table from
 * findings-table.tsx ("use client"). On the server such an import is not the
 * object, it is a placeholder, and looking inside it throws:
 *
 *   Cannot access form_broken.text on the server. You cannot dot into a
 *   client module from a server component.
 *
 * The page only looks a label up when a check did NOT pass, so it loaded for a
 * healthy site and showed "This screen did not load" for exactly the sites
 * somebody opens it to investigate. Typecheck, lint and `next build` all pass
 * with the mistake in place (the page is rendered per request, never at build),
 * which is why this reads the source.
 *
 * ── WHAT IS ALLOWED ───────────────────────────────────────────────────────
 *
 * Importing a component and rendering it, or passing an imported name along as
 * a prop, is how the two sides are meant to meet. Looking INSIDE it is not:
 * NAME.x, NAME[x], NAME(x), ...NAME. Types are erased and are ignored.
 *
 * A file without the directive that only client files import would be safe and
 * is still flagged: the fix is the same cheap one either way — move the value
 * into a plain module both sides can import.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : /\.tsx?$/.test(e.name) ? [p] : [];
  });
}

const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\/|(^|[^:\\])\/\/[^\n]*/g, "$1");
const isClient = (file) => /^\s*["']use client["']/.test(stripComments(fs.readFileSync(file, "utf8")));

function resolve(from, spec) {
  const base = spec.startsWith("@/")
    ? path.join(root, spec.slice(2))
    : spec.startsWith(".")
      ? path.resolve(path.dirname(from), spec)
      : null;
  if (!base) return null;
  return [`${base}.tsx`, `${base}.ts`, path.join(base, "index.tsx"), path.join(base, "index.ts")].find(fs.existsSync) ?? null;
}

/** Local names an import clause binds, leaving out anything type-only. */
function boundNames(clause) {
  if (/^type\s/.test(clause)) return [];
  const names = [];
  const braces = clause.match(/\{([\s\S]*)\}/);
  for (const part of braces ? braces[1].split(",") : []) {
    const p = part.trim();
    if (!p || /^type\s/.test(p)) continue;
    names.push(p.split(/\s+as\s+/).pop());
  }
  const rest = clause.replace(/\{[\s\S]*\}/, "");
  const star = rest.match(/\*\s+as\s+([\w$]+)/);
  if (star) names.push(star[1]);
  const def = rest.replace(/\*\s+as\s+[\w$]+/, "").match(/[\w$]+/);
  if (def) names.push(def[0]);
  return names;
}

const IMPORT = /^import\s+([^"';]+?)\s+from\s+["']([^"']+)["'];?/gm;

const problems = [];
let checked = 0;
for (const file of ["app", "components", "lib"].flatMap((d) => walk(path.join(root, d)))) {
  if (isClient(file)) continue;
  const code = stripComments(fs.readFileSync(file, "utf8"));
  const body = code.replace(IMPORT, "").replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, '""');
  for (const [, clause, spec] of code.matchAll(IMPORT)) {
    const target = resolve(file, spec);
    if (!target || !isClient(target)) continue;
    for (const name of boundNames(clause)) {
      checked++;
      const n = name.replace(/\$/g, "\\$");
      if (new RegExp(`(?<![\\w$.])${n}(?:\\?\\.|\\.|\\[|\\()|\\.\\.\\.${n}(?![\\w$])|<${n}\\.`).test(body)) {
        problems.push(`${path.relative(root, file)} looks inside \`${name}\` from ${path.relative(root, target)} ("use client")`);
      }
    }
  }
}

if (problems.length) {
  console.error("FAIL  a server file reads a value from a client file — it will throw when that page renders:\n");
  for (const p of problems) console.error(`  ${p}`);
  console.error("\nMove the value into a plain module (no \"use client\") and import it from there on both sides.");
  process.exit(1);
}
console.log(`ok    no server file looks inside a client import (${checked} imports checked)`);
