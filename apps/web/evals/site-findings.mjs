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

// ── AND THE OTHER HALF OF THE SAME NIGHT ──────────────────────────────────
//
// The wiki sync failed on 2026-09-10 and reported its own command line back
// instead of the reason, because execFileSync throws with the command as its
// message while lark-cli prints a JSON explanation on stdout and exits 1.
// There were TWO callers written that way and fixing one would have left the
// other, which is the duplication this repository keeps paying for.
const scripts = path.resolve(here, "..", "scripts");
const shared = fs.readFileSync(path.join(scripts, "lark-identity.mjs"), "utf8");
ok(
  "one definition reads what the CLI actually said",
  /export function larkCliError/.test(shared),
  "the reason lives in err.stdout, which every caller was discarding"
);
ok(
  "…and it redacts the profile, which CI holds as a secret",
  shared.includes("--profile <redacted>"),
  "an error message must not reintroduce a value the workflow log masks"
);
for (const f of ["sync-lark.mjs", "sync-lark-wiki.mjs"]) {
  const src = fs.readFileSync(path.join(scripts, f), "utf8");
  ok(
    `${f} uses it rather than keeping its own copy`,
    src.includes("larkCliError(err, args)"),
    "two copies is how one of them keeps a fix the other missed"
  );
}

// ── AND THE SAME DISTINCTION MUST SURVIVE TWO MORE LAYERS ─────────────────
//
// form_not_seen exists so a page we could not see is not reported as a broken
// client form. On 2026-09-11 it was, twice over: check-watchlist counted it as
// a flagged site, and send-sync-report turned the resulting 'degraded' into
// FAILED. The 06:30 message opened with "Overnight sync FAILED" because one
// form could not be seen.
//
// A red headline that is sometimes only a site finding is how a daily report
// stops being opened, which is the argument every other alarm in here follows.
const watchlist = fs.readFileSync(path.join(scripts, "check-watchlist.mjs"), "utf8");
const report = fs.readFileSync(path.join(scripts, "send-sync-report.mjs"), "utf8");

ok(
  "a not-established finding is not counted as a flagged site",
  watchlist.includes("NOT_A_FAULT") && watchlist.includes("form_not_seen"),
  "counting it rebuilt the false alarm one layer up"
);
ok(
  "…and is still shown, rather than hidden",
  watchlist.includes("not established ("),
  "a form untested for a week is worth knowing about; it is just not a fault"
);
ok(
  "'degraded' is its own state in the morning report, not 'failed'",
  report.includes('state = "degraded"') && report.includes('r.state !== "degraded"'),
  "check-watchlist records degraded deliberately: the run did its job"
);
ok(
  "…and the headline is about the syncs, not the sites",
  report.includes("OK, with findings"),
  "an overnight sync that completed is not an overnight sync failure"
);

// ── AND A PARTIAL INGEST IS NOT A SUCCESSFUL SYNC ─────────────────────────
//
// 2026-09-11: seven of fifteen wiki documents failed to fetch, each was
// skipped and logged, and the run then recorded status "ok" with "8
// document(s)". The morning report showed a green tick. MIRA answers SOP
// questions from these, so for one night she was missing the SLA, the
// pricelist, the renewal SOP and the ticket etiquette, and nothing said so.
const wiki = fs.readFileSync(path.join(scripts, "sync-lark-wiki.mjs"), "utf8");
ok(
  "documents that could not be read are counted, not only printed",
  wiki.includes("unreadable.push"),
  "the difference between ingesting the knowledge base and half of it"
);
ok(
  "…and a partial ingest records degraded rather than ok",
  wiki.includes('status: unreadable.length ? "degraded" : "ok"'),
  "skipping one bad document is right; calling that a success is not"
);
ok(
  "…and says which ones, in the summary the report reads",
  wiki.includes("could NOT be read"),
  "visible on the Platform screen and at 06:30, not only in a job log"
);
ok(
  "a single fetch is retried before being given up on",
  wiki.includes("withRetry(") && wiki.includes("attempts = 3"),
  "eight succeeded and seven failed in one run, on the same credentials"
);

console.log("");
console.log("═".repeat(78));
console.log(`  ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
