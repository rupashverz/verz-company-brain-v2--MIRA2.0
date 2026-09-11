/**
 * EVERY FINDING THE CHECKER CAN WRITE IS A FINDING THE TABLE WILL ACCEPT.
 *
 *   node evals/site-findings.mjs
 *
 * ── THE NIGHT THIS WAS NEEDED ─────────────────────────────────────────────
 *
 * `form_not_seen` was added on 2026-09-06 and `form_after_click` on
 * 2026-09-07, both to stop the nightly check reporting healthy client contact
 * forms as broken. Neither was added to `site_checks_finding_check`.
 *
 * So from that push onward the nightly run raised
 *
 *   new row for relation "site_checks" violates check constraint
 *   "site_checks_finding_check"
 *
 * and stored NOTHING. Site health stopped being recorded entirely, which is a
 * worse failure than the false alarms the two findings were introduced to
 * prevent. Rupash found it in the 06:30 sync report.
 *
 * ── WHY NOTHING CAUGHT IT, WHICH IS THE POINT ─────────────────────────────
 *
 * Both changes were covered by assertions in `eval:form-selection`, both were
 * verified against live sites, and the production build passed. None of that
 * could have caught this: every one of those checks runs against the CODE, and
 * the constraint lives in the DATABASE. The gate has no database, deliberately
 * and correctly, so `GATE_OFFLINE=1` can run anywhere.
 *
 * The fix is not to remember harder. It is to read both sides from the files
 * that define them and compare, which needs no database at all.
 *
 * ── AND IT CHECKS THE OTHER DIRECTION TOO ─────────────────────────────────
 *
 * A value permitted by the constraint that no code can emit is not a failure,
 * because old rows carry old findings and dropping a value would break them.
 * It is reported, not failed, so the list stays legible without becoming a
 * second thing to maintain.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let pass = 0;
let fail = 0;
const ok = (name, cond, detail = "") => {
  if (cond) {
    pass++;
    console.log(`  PASS  ${name}${detail ? `  — ${detail}` : ""}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}${detail ? `  — ${detail}` : ""}`);
  }
};

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..", "..", "..");

console.log("SITE FINDINGS — what the checker writes against what the table accepts");
console.log("═".repeat(78));

// ── What the code can emit ────────────────────────────────────────────────
const src = fs.readFileSync(path.resolve(here, "..", "lib", "site-health", "full-check.mjs"), "utf8");
const emitted = [...src.matchAll(/result\.finding\s*=\s*"([a-z_]+)"/g)].map((m) => m[1]);
ok("the checker's findings can be read from its source", emitted.length > 0, `${emitted.length} assignment(s)`);

// ── What the constraint permits, from the LAST migration that defines it ──
//
// Last, not first: the constraint is dropped and recreated by several
// migrations, and only the most recent one is in force. Reading any earlier
// one would pass while production rejected the row, which is the exact shape
// of bug this file exists to catch.
const dir = path.join(repo, "supabase", "migrations");
const defining = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith(".sql"))
  .sort()
  .filter((f) => /add constraint site_checks_finding_check/i.test(fs.readFileSync(path.join(dir, f), "utf8")));

ok("a migration defines the constraint", defining.length > 0, defining.join(", ") || "none found");

const latest = defining[defining.length - 1];
const sql = latest ? fs.readFileSync(path.join(dir, latest), "utf8") : "";
const block = sql.slice(sql.search(/add constraint site_checks_finding_check/i));
const allowed = [...block.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
ok("…and its permitted values can be read", allowed.length > 0, `${latest}: ${allowed.length} value(s)`);

// ── The assertion that matters ────────────────────────────────────────────
const rejected = emitted.filter((f) => !allowed.includes(f));
ok(
  "every finding the checker writes is accepted by the table",
  rejected.length === 0,
  rejected.length
    ? `${rejected.join(", ")} would be REJECTED — the whole run stores nothing`
    : `${[...new Set(emitted)].sort().join(", ")}`
);

// Reported, never failed: old rows carry old findings.
const unused = allowed.filter((f) => !emitted.includes(f));
if (unused.length) {
  console.log(`  NOTE  permitted but no longer written: ${unused.join(", ")} — kept for rows already stored`);
}

console.log("");
console.log("═".repeat(78));
console.log(`  ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
