#!/usr/bin/env node
/**
 * Every `.ts` file an eval reaches must be loadable by RAW NODE.
 *
 * ── WHY THIS EXISTS, AND WHY IT DID NOT ─────────────────────────────────────
 *
 * `tsconfig.json` has said since 2026-08-21 that "`scripts/check-eval-imports.mjs`
 * now guards it". **It did not exist.** The comment was written describing the
 * fix for the `client360.ts` incident — one aliased import broke `eval:money`
 * for two commits while typecheck, lint and build all passed — and the guard it
 * promised was never built. So the incident could recur silently, which is the
 * whole thing the note was there to prevent.
 *
 * Built 2026-08-21 while doing 16.0.4, after the same class of problem blocked
 * a test for `lib/brain/llm/`: `registry.ts` imported `@/lib/supabase`, the
 * local imports carried no `.ts`, and `types.ts` used constructor parameter
 * properties. Three separate violations in a layer nobody had tried to import.
 *
 * ── WHAT BREAKS RAW NODE ────────────────────────────────────────────────────
 *
 * Node strips TypeScript types on import. It does not resolve tsconfig paths,
 * it does not add extensions, and it cannot strip syntax that EMITS code:
 *
 *   @/lib/x              path alias         Node has never heard of it
 *   from "./x"           no extension       bundler-only resolution
 *   constructor(readonly a: string)         parameter property, emits an assignment
 *   enum E {}                               emits an object
 *   namespace N {}                          emits an object
 *   @decorator                              emits a call
 *
 * All six fail at IMPORT time with an error that names the importing file
 * rather than the offending one, which is what makes them expensive to chase.
 *
 * ── STATIC, NOT EXECUTED ────────────────────────────────────────────────────
 *
 * Deliberately does not `import()` the modules to find out. Several of them
 * construct database clients or read env at module scope, so a checker that
 * proved loadability by loading would need credentials — and would then fail in
 * CI, which has none, for reasons having nothing to do with imports.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(here, "..");
const EVALS = path.join(WEB, "evals");

/**
 * Blank out comments and string literals, preserving line count so reported
 * line numbers stay true. Character-by-character rather than regex, because a
 * regex for "not in a comment" is the problem it is trying to solve.
 */
function stripComments(src) {
  let out = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === "/" && d === "/") {
      while (i < n && src[i] !== "\n") { out += " "; i++; }
    } else if (c === "/" && d === "*") {
      out += "  "; i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) {
        out += src[i] === "\n" ? "\n" : " "; i++;
      }
      out += "  "; i += 2;
    } else if (c === '"' || c === "'" || c === "`") {
      const quote = c; out += " "; i++;
      while (i < n && src[i] !== quote) {
        if (src[i] === "\\") { out += "  "; i += 2; continue; }
        out += src[i] === "\n" ? "\n" : " "; i++;
      }
      out += " "; i++;
    } else {
      out += c; i++;
    }
  }
  return out;
}

/** Relative import specifiers in a source file, with their line numbers. */
function importsOf(src) {
  const out = [];
  const re = /(?:^|\n)\s*(?:import|export)\b[^;\n]*?from\s+["']([^"']+)["']/g;
  let m;
  while ((m = re.exec(src))) {
    out.push({ spec: m[1], line: src.slice(0, m.index).split("\n").length });
  }
  // `import "./x"` with no bindings, and dynamic import().
  const bare = /(?:^|\n)\s*import\s+["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/g;
  while ((m = bare.exec(src))) {
    out.push({ spec: m[1] ?? m[2], line: src.slice(0, m.index).split("\n").length });
  }
  return out;
}

/**
 * Syntax Node cannot strip. Each pattern is deliberately narrow: a false
 * positive here blocks a push, and a checker people switch off protects
 * nothing.
 */
const NON_ERASABLE = [
  {
    what: "constructor parameter property",
    // constructor( ... readonly x: T / private x: T ... )
    re: /constructor\s*\([^)]*\b(?:readonly|private|public|protected)\s+\w+\s*[?:]/s,
    fix: "declare the field and assign it in the constructor body",
  },
  {
    what: "enum",
    re: /(?:^|\n)\s*(?:export\s+)?(?:const\s+)?enum\s+\w+\s*\{/,
    fix: "use a const object plus a union type",
  },
  {
    what: "namespace / module block",
    re: /(?:^|\n)\s*(?:export\s+)?namespace\s+\w+\s*\{/,
    fix: "use plain exports",
  },
  {
    what: "decorator",
    re: /(?:^|\n)\s*@[A-Za-z_$][\w$]*\s*(?:\([^)]*\))?\s*(?:\n\s*)?(?:export\s+)?(?:abstract\s+)?class\b/,
    fix: "call it as a function instead",
  },
];

const problems = [];
const visited = new Set();

function resolveLocal(fromFile, spec) {
  if (!spec.startsWith(".")) return null;
  return path.resolve(path.dirname(fromFile), spec);
}

function walk(file, chain) {
  if (visited.has(file)) return;
  visited.add(file);

  let src;
  try {
    src = readFileSync(file, "utf8");
  } catch {
    problems.push({ file, chain, kind: "missing", detail: "cannot be read" });
    return;
  }

  if (file.endsWith(".ts") || file.endsWith(".tsx")) {
    // SCAN CODE, NOT COMMENTS. The first run of this checker reported
    // `types.ts` as still holding a parameter property. It does not — the match
    // was inside the COMMENT explaining why parameter properties were removed
    // from it, which quotes the offending syntax verbatim.
    //
    // That is the second time in one day a checker fired on its own
    // documentation: the roadmap struck-id regex read `~~16.A.3~~` quoted
    // inside the entry describing that very check. A pattern that describes
    // bad code will be written down near the code it describes, so a checker
    // that greps raw source will keep finding the explanation.
    const code = stripComments(src);
    for (const rule of NON_ERASABLE) {
      if (rule.re.test(code)) {
        problems.push({
          file,
          chain,
          kind: "non-erasable syntax",
          detail: `${rule.what} — ${rule.fix}`,
        });
      }
    }
  }

  for (const { spec, line } of importsOf(src)) {
    // Bare package specifiers are fine; node_modules resolves normally.
    if (!spec.startsWith(".") && !spec.startsWith("@/")) continue;

    if (spec.startsWith("@/")) {
      problems.push({
        file,
        chain,
        kind: "path alias",
        detail: `line ${line}: "${spec}" — Node does not read tsconfig paths. Use a relative path with a .ts extension.`,
      });
      continue;
    }

    const target = resolveLocal(file, spec);
    if (!target) continue;

    const hasExt = /\.(ts|tsx|mjs|js|json)$/.test(spec);
    if (!hasExt) {
      problems.push({
        file,
        chain,
        kind: "extensionless import",
        detail: `line ${line}: "${spec}" — Node's ESM resolver needs the extension. Add .ts.`,
      });
      continue;
    }

    walk(target, [...chain, path.relative(WEB, file)]);
  }
}

const evalFiles = readdirSync(EVALS).filter((f) => f.endsWith(".mjs"));
for (const f of evalFiles) walk(path.join(EVALS, f), []);

const tsReached = [...visited].filter((f) => f.endsWith(".ts")).length;

console.log(
  `eval import graph: ${evalFiles.length} suites, ${tsReached} TypeScript modules reached\n`
);

if (problems.length === 0) {
  console.log("  Every module an eval reaches is loadable by raw Node.");
  console.log(
    "\n  This is not the same claim as `npm run build` passing. The bundler\n" +
      "  resolves aliases and extensions that Node does not, so a build can be\n" +
      "  green while every eval is broken — which is exactly what happened to\n" +
      "  eval:money on 2026-08-21, for two commits."
  );
  process.exit(0);
}

for (const p of problems) {
  console.error(`  ${p.kind.toUpperCase()}  ${path.relative(WEB, p.file)}`);
  console.error(`      ${p.detail}`);
  if (p.chain.length) console.error(`      reached via: ${p.chain.join(" -> ")}`);
}
console.error(
  `\n${problems.length} problem(s). These break \`node evals/*.mjs\` at import time\n` +
    "while typecheck, lint and build all pass."
);
process.exit(1);
