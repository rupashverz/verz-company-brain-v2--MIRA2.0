/**
 * eval:source-registry-gate — roadmap 5.11.
 *
 * ── WHAT 5.11 ACTUALLY SAID, AND WHY IT NEEDED A CHECK RATHER THAN A FIX ───
 *
 * The answer footer names where a record came from. A knowledge document's
 * origin is resolved two ways: `CONNECTION_FOR_CITED_SYSTEM` maps it to a
 * `connections` row (which supplies a freshness phrase from that connection's
 * last run), and `NON_CONNECTION_SOURCE_NAMES` covers the ones that legitimately
 * have no connection — `manual` today, for the reason 5.9.2 gives at length.
 *
 * A source in NEITHER resolves to nothing, and the footer prints its raw key
 * with no freshness phrase. 5.11's own words: *"that is the honest failure — it
 * names the right origin awkwardly rather than the wrong one fluently"*. So the
 * behaviour is already correct and there was nothing to fix. **What was missing
 * was anything that NOTICES**, and the item says so: *"Nothing GATES it, so it
 * is written down here rather than left as a hole."*
 *
 * This closes that. It is a gate, not a fix.
 *
 * ── IT READS THE DATABASE, AND SELF-SKIPS WHEN IT CANNOT ───────────────────
 *
 * The question is about the sources that are ACTUALLY in `knowledge_documents`,
 * not about the ones the code happens to name — an unregistered source is by
 * definition one nobody wrote down, so a purely static check would be blind to
 * exactly the case it exists for. It runs under `npm run gate` and self-skips
 * under GATE_OFFLINE, the same as every other live suite here: CI has no
 * `.env.local`, and a suite that fails for lack of credentials teaches people
 * to ignore a red gate.
 */
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

let pass = 0;
let fail = 0;
const ok = (label, cond, detail) => {
  console.log(`  ${cond ? "PASS" : "FAIL"}  ${label}${detail ? `  — ${detail}` : ""}`);
  cond ? pass++ : fail++;
};

console.log("SOURCE REGISTRY GATE — 5.11\n");

// ── The two registries, read from the module that owns them ────────────────
//
// Parsed rather than imported: `answer-provenance.ts` reaches for the path
// alias `@/lib/...`, which raw Node cannot resolve — the constraint
// `check-eval-imports` exists to police. Parsing keeps this suite loadable
// without turning the module inside out for a test's convenience.
const src = readFileSync(new URL("../lib/brain/answer-provenance.ts", import.meta.url), "utf8");
const namesIn = (constName) => {
  const block = src.match(new RegExp(`const ${constName}[^=]*=\\s*\\{([\\s\\S]*?)\\n\\};`));
  if (!block) return null;
  return new Set([...block[1].matchAll(/^\s*(?:"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*)):/gm)].map((m) => m[1] ?? m[2]));
};

const mapped = namesIn("CONNECTION_FOR_CITED_SYSTEM");
const named = namesIn("NON_CONNECTION_SOURCE_NAMES");
ok("CONNECTION_FOR_CITED_SYSTEM is readable", mapped !== null, mapped ? [...mapped].join(", ") : "not found");
ok("NON_CONNECTION_SOURCE_NAMES is readable", named !== null, named ? [...named].join(", ") : "not found");
if (!mapped || !named) {
  console.log("\n1 or more registries could not be read — the shape changed, so this gate is blind.");
  process.exit(1);
}

if (process.env.GATE_OFFLINE === "1") {
  console.log("\n  SKIP  the live half needs credentials — GATE_OFFLINE=1");
  console.log(`\n${fail === 0 ? "all offline checks passed" : `${fail} failed`}`);
  process.exit(fail === 0 ? 0 : 1);
}

const env = { ...process.env };
try {
  for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !env[m[1]]) env[m[1]] = m[2].trim();
  }
} catch {
  /* CI has none — process.env is the source there */
}
if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
  console.log("\n  SKIP  no credentials, so the live half did not run");
  process.exit(fail === 0 ? 0 : 1);
}
// The v2 assertion every script here carries. Read-only, but a suite that
// silently measured production would report a green that is about the wrong
// database — the `BRAIN_URL` trap this repository already records.
if (!env.NEXT_PUBLIC_SUPABASE_URL.includes("jevlmkmfchxuwpuehmgy")) {
  console.error("REFUSING: this is not v2's project ref");
  process.exit(2);
}

const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
});

// ── Every distinct source actually on file ─────────────────────────────────
const { data: docs, error } = await supabase
  .from("knowledge_documents")
  .select("source")
  .is("deleted_at", null);
if (error) {
  // Destructured and checked, because PostgREST answers a bad column name with
  // an error and a null `data`, which reads as "no rows" — and no rows here
  // would be a vacuous pass on the one suite whose job is to notice something.
  console.error(`  FAIL  could not read knowledge_documents: ${error.message}`);
  process.exit(1);
}
const sources = [...new Set((docs ?? []).map((d) => d.source).filter(Boolean))].sort();
ok(
  "there are documents to check",
  sources.length > 0,
  `${docs?.length ?? 0} document(s), ${sources.length} distinct source(s): ${sources.join(", ")}`
);

const { data: connections } = await supabase.from("connections").select("key");
const connectionKeys = new Set((connections ?? []).map((c) => c.key));

// A source resolves if it IS a connection key, if it maps to one, or if it is
// named as a legitimate non-connection origin.
const unregistered = sources.filter(
  (s) => !connectionKeys.has(s) && !mapped.has(s) && !named.has(s)
);
ok(
  "every source on file resolves to a connection or a registered name",
  unregistered.length === 0,
  unregistered.length
    ? `unregistered: ${unregistered.join(", ")} — the footer will print the raw key with no freshness phrase. Add it to NON_CONNECTION_SOURCE_NAMES (with the reason it has no connection) or to CONNECTION_FOR_CITED_SYSTEM.`
    : "none unregistered"
);

// And the reverse, which drifts more quietly: a registry entry for a source
// nothing uses is dead weight that reads as coverage.
const unusedNames = [...named].filter((n) => !sources.includes(n));
ok(
  "no registered name describes a source nothing uses",
  unusedNames.length === 0,
  unusedNames.length ? `stale: ${unusedNames.join(", ")}` : "none stale"
);

console.log(`\n${fail === 0 ? "all checks passed" : `${fail} failed`}`);
// exitCode rather than exit(): a live `process.exit` while supabase-js still
// holds an open fetch trips libuv's "handle is closing" assertion on Windows,
// which prints as a crash and reads like a broken suite rather than a failing
// one. Setting the code lets Node drain and exit on its own.
process.exitCode = fail === 0 ? 0 : 1;
