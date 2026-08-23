/**
 * 15.4.3 — proves the request deadline ACTUALLY ABORTS, against a server that
 * never answers.
 *
 * WHY A REAL SERVER AND NOT AN ASSERTION ABOUT THE ARITHMETIC. The defect being
 * fixed is that no outbound model call had a timeout: `MAX_TOOL_ROUNDS = 6` and
 * `MAX_ATTEMPTS = 3` means one question could issue eighteen unbounded fetches
 * under a 120s platform kill, and `WALL_CLOCK_BUDGET_MS` is checked BETWEEN
 * rounds — which bounds how many rounds start and bounds nothing about how long
 * one takes. Testing that `deadlineAt - Date.now()` computes the number I
 * expected would prove my arithmetic and nothing about whether the socket
 * closes. So this stands up a listener that accepts the connection and then
 * says nothing, which is exactly the shape of the failure.
 *
 * It also asserts the part that is easy to get wrong in the other direction: an
 * abort must NOT be retried as a network blip. `AbortSignal.timeout` rejects
 * with a TimeoutError, which arrives in the same catch as a dropped connection,
 * and treating it as retryable turns one timeout into three.
 *
 * No database, no credentials, no network beyond localhost.
 */
import { createServer } from "node:http";

const pass = [];
const fail = [];
const ok = (name, cond, detail = "") => {
  (cond ? pass : fail).push(name);
  console.log(`  ${cond ? "pass" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
};

/* A server that accepts and then never responds. */
const hung = createServer(() => {
  /* deliberately empty: the socket stays open, no bytes are written */
});
await new Promise((r) => hung.listen(0, "127.0.0.1", r));
const port = hung.address().port;
const base = `http://127.0.0.1:${port}`;

process.env.MOONSHOT_BASE_URL = base;
process.env.MOONSHOT_API_KEY = process.env.MOONSHOT_API_KEY || "test-key-not-used";

const { createMoonshotProvider } = await import("../lib/brain/llm/moonshot.ts");
const provider = createMoonshotProvider();

console.log("\n1. a hung provider is abandoned, not waited on");
const BUDGET_MS = 3_000;
const started = Date.now();
let err = null;
try {
  await provider.chat({
    messages: [{ role: "user", content: "ping" }],
    tier: "cheap",
    deadlineAt: started + BUDGET_MS,
  });
} catch (e) {
  err = e;
}
const elapsed = Date.now() - started;

ok("the call returns instead of hanging", err !== null, `threw after ${elapsed}ms`);
ok(
  "it gives up close to the deadline, not at the platform kill",
  elapsed < BUDGET_MS + 2_000,
  `${elapsed}ms against a ${BUDGET_MS}ms budget (120,000ms is what happens without this)`
);
ok(
  "and not absurdly early, which would mean it never dialled",
  elapsed >= BUDGET_MS - 500,
  `${elapsed}ms`
);

console.log("\n2. a timeout is not retried as a network blip");
/* Three attempts inside a 3s budget would take ~9s plus backoff. Staying near
   one budget is the evidence that the abort short-circuited the retry loop. */
ok(
  "the retry loop did not multiply the timeout",
  elapsed < BUDGET_MS * 2,
  `${elapsed}ms — three retries of this budget would be ${BUDGET_MS * 3}ms plus backoff`
);
ok(
  "the failure is an LlmError, not a crash inside the adapter",
  err !== null && err.constructor?.name === "LlmError" && typeof err.retryable === "boolean",
  `${err?.constructor?.name} retryable=${String(err?.retryable)}`
);
ok(
  "the error says the budget is what ran out, and names a real number",
  err !== null &&
    /timed out after [0-9]+ms/i.test(String(err?.message ?? "")) &&
    !/is not defined|undefined|NaN/i.test(String(err?.message ?? "")),
  String(err?.message ?? "").slice(0, 110)
);
ok(
  "and marks itself NOT retryable, so a caller cannot loop on it",
  err !== null && err.retryable !== true,
  `retryable=${String(err?.retryable)}`
);

console.log("\n3. an already-spent budget is refused without dialling");
const t0 = Date.now();
let err2 = null;
try {
  await provider.chat({
    messages: [{ role: "user", content: "ping" }],
    tier: "cheap",
    deadlineAt: Date.now() - 1,
  });
} catch (e) {
  err2 = e;
}
const elapsed2 = Date.now() - t0;
ok("it refuses immediately", err2 !== null && elapsed2 < 500, `${elapsed2}ms`);
ok(
  "and says so, rather than reporting a network failure",
  err2 !== null && /deadline exceeded/i.test(String(err2?.message ?? "")),
  String(err2?.message ?? "").slice(0, 90)
);

hung.close();

if (fail.length) {
  console.error(`\nFAIL  ${fail.length} of ${pass.length + fail.length}: ${fail.join(", ")}`);
  process.exitCode = 1;
} else {
  console.log(`\nok    ${pass.length} assertions — a hung provider costs the budget, not the function.`);
  process.exitCode = 0;
}
