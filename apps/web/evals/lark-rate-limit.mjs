/**
 * A LARK "TOO BUSY" ANSWER IS ASKED AGAIN, AND ONLY THAT.
 *
 *   node evals/lark-rate-limit.mjs
 *
 * ── THE RUNS THIS WAS NEEDED FOR ──────────────────────────────────────────
 *
 * From 2026-12-15 the Freshdesk + Lark sync failed on every run at its first
 * Lark call: `rate_limit, code 429, "TAT endpoint rate limited"`, which Lark
 * itself labels `retryable: true`. The wiki sync had been given a retry for the
 * same error on 2026-11-11; the main Lark sync was not, so a condition meant to
 * be waited out ended the night's sync instead.
 *
 * Offline: the helper takes its wait as a parameter, so nothing here sleeps and
 * nothing touches Lark. What it proves is the contract, in both directions —
 * a rate limit is retried, and a real error (a missing scope) is NOT, because
 * retrying one only delays the message that says what is wrong.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isLarkRateLimit, retryOnLarkRateLimit } from "../scripts/lark-identity.mjs";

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

// The message exactly as larkCliError produces it for the failure in the log.
const RATE = new Error(
  'lark-cli base failed: {"type":"api","subtype":"rate_limit","code":429,"message":"TAT endpoint rate limited (HTTP 429)","retryable":true}'
);
const SCOPE = new Error('lark-cli base failed: {"type":"permission","code":99991672,"message":"missing scope base:record:read"}');

console.log("LARK RATE LIMIT — retried when busy, thrown at once when it is a real error");
console.log("═".repeat(78));

ok("the real 429 from the log is recognised", isLarkRateLimit(RATE));
ok("a missing scope is not mistaken for one", !isLarkRateLimit(SCOPE));
ok("an unrelated error mentioning nothing is not one", !isLarkRateLimit(new Error("ENOENT: no such file")));

const quiet = () => {};

{
  let calls = 0;
  const waits = [];
  const out = retryOnLarkRateLimit(
    () => {
      calls++;
      if (calls < 3) throw RATE;
      return "records";
    },
    { log: quiet, wait: (ms) => waits.push(ms) }
  );
  ok("two refusals then success returns the answer", out === "records" && calls === 3, `${calls} calls`);
  ok(
    "the wait widens between attempts (5s then 10s, plus jitter)",
    waits.length === 2 && waits[0] >= 5000 && waits[0] < 7000 && waits[1] >= 10000 && waits[1] < 12000,
    waits.join("ms, ") + "ms"
  );
}

{
  let calls = 0;
  let thrown;
  try {
    retryOnLarkRateLimit(() => (calls++, (() => { throw SCOPE; })()), { log: quiet, wait: quiet });
  } catch (e) {
    thrown = e;
  }
  ok("a real error fails on the first try, unchanged", calls === 1 && thrown === SCOPE, `${calls} call`);
}

{
  let calls = 0;
  let thrown;
  try {
    retryOnLarkRateLimit(() => (calls++, (() => { throw RATE; })()), { attempts: 5, log: quiet, wait: quiet });
  } catch (e) {
    thrown = e;
  }
  ok("a limit that never lifts gives up after the attempts, with Lark's own words", calls === 5 && thrown === RATE, `${calls} calls`);
}

// One definition, two callers — the shape this repo keeps paying for when it is
// two copies and only one of them gets the fix.
const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts");
for (const f of ["sync-lark.mjs", "sync-lark-wiki.mjs"]) {
  const src = fs.readFileSync(path.join(scripts, f), "utf8");
  ok(`${f} retries through the shared helper`, src.includes("retryOnLarkRateLimit("), "not a copy of its own");
}

console.log("");
console.log("═".repeat(78));
console.log(`  ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
