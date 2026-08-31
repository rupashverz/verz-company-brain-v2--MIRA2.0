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

/* ── 4. 16.A.13.3 — THE BUDGET AND THE LEDGER MEASURE THE SAME SPAN ────────
 *
 * Sections 1-3 prove the socket closes. They say nothing about WHICH CLOCK the
 * instant was computed from, and that is the whole of 16.A.13.3: the budget
 * used to run from `loopStartedAt` — after identity resolution, the prefetch
 * and routeQuestion()'s own model call — while `latency_ms` and Vercel's kill
 * measure the request. Measured at 6,667ms best and 21,684ms worst, so an
 * "85s" ceiling produced answers recorded at 106,684ms.
 *
 * A wiring that silently reverts is the failure this repo names most often — a
 * control that looks configured and is not. Nothing else fails if the route
 * stops passing `turnStartedAt`: the budget just quietly goes back to bounding
 * the loop, and the number in the constant starts lying again. Source
 * assertions rather than a live turn, because making a real request miss its
 * deadline needs a hung provider AND a real gateway; what needs guarding here
 * is that the two spans stay wired to one clock. */
console.log("\n4. the budget is measured from the REQUEST, not from the loop");
{
  const { readFileSync } = await import("node:fs");
  const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  const reasoner = read("lib/brain/reasoner.ts");
  const route = read("app/api/brain/ask/route.ts");

  ok(
    "reasoner.ts derives ONE deadline instant, preferring the turn's clock over the loop's",
    /budgetEndsAt\s*=\s*\(opts\.turnStartedAt\s*\?\?\s*loopStartedAt\)\s*\+\s*WALL_CLOCK_BUDGET_MS/.test(
      reasoner
    ),
    "budgetEndsAt = (opts.turnStartedAt ?? loopStartedAt) + WALL_CLOCK_BUDGET_MS"
  );
  ok(
    "…and hands that SAME instant to the provider, rather than recomputing a second one",
    /deadlineAt:\s*budgetEndsAt/.test(reasoner),
    "two places deciding when a turn stops is the two-sources-of-truth shape"
  );
  ok(
    "…and the between-rounds check reads it too, so both halves stop at one time",
    /round > 0 && Date\.now\(\) > budgetEndsAt/.test(reasoner)
  );
  /* The one that actually ties the budget to the ledger: `startedAt` is the
     variable `latency_ms` is computed from, so passing it here is what makes
     the constant and the recorded duration the same measurement. */
  ok(
    "the ask route passes its own startedAt as turnStartedAt",
    /turnStartedAt:\s*startedAt/.test(route)
  );
  ok(
    "…and that is the same variable latency_ms is derived from, so budget and ledger agree",
    /const startedAt = Date\.now\(\)/.test(route) &&
      /latencyMs = Date\.now\(\) - startedAt/.test(route),
    "a budget compared against a wider span is how a correct system reads as broken"
  );
}

/* ── 5. 16.F.37 — A HANG COOLS THE MODEL AND MOVES, RATHER THAN RETRYING IT
 *
 * MEASURED FIRST, then fixed. Every deadline refusal on record landed at
 * **100.0-100.4 seconds** — `WALL_CLOCK_BUDGET_MS` to the tenth of a second,
 * on 10 of 268 human questions — with **tools accounting for 1-2% of that
 * wall clock** across only one to three calls. Never many rounds compounding,
 * never the database: a handful of model calls each running to its full
 * allowance.
 *
 * The arithmetic closed exactly. `PER_CALL_MS` was 45s and an abort with
 * budget left fell through to the generic network retry — same model, no
 * cooldown. 45 + 45 + the 9s stub `min(PER_CALL_MS, remaining)` leaves is
 * ~100s: three attempts against one wall.
 *
 * A 429 had always been handled correctly (cool, re-pick, move). **A hang
 * carries the same information** and was the one overload symptom treated as
 * a blip.
 *
 * ── WHY THIS SECTION EXISTS AT RUNTIME AND NOT AS A REGEX ─────────────────
 *
 * Sections 1-3 above use a 3s budget, which is SHORTER than the per-call cap
 * — so they exercise the "our own clock ran out" path, where cooling a model
 * would be wrong. They cannot reach the new branch at all. Asserting it by
 * reading the source is exactly what let the Lark thread fix ship into a
 * branch that never ran, so `BRAIN_PER_CALL_MS` is lowered to a second here
 * and the real path is driven against the same hung socket.
 */
console.log("\n5. a full-allowance hang is treated as busy, not as a blip");
{
  // Re-import with a tiny per-call cap so an attempt can actually EXHAUST its
  // own allowance in a test. The module reads this once, so the import must
  // be fresh — a cache-busting query string is the standard way.
  process.env.BRAIN_PER_CALL_MS = "1000";
  const { createAiSdkProvider } = await import(`../lib/brain/llm/ai-sdk.ts?fresh=${Date.now()}`);

  const warnings = [];
  const realWarn = console.warn;
  console.warn = (...a) => warnings.push(a.join(" "));

  const { createOpenAICompatible } = await import("@ai-sdk/openai-compatible");
  const client = createOpenAICompatible({ name: "moonshot", baseURL: base, apiKey: "test", includeUsage: true });
  const p = createAiSdkProvider({
    name: "moonshot",
    tierModels: { cheap: "kimi-k2.6", medium: "kimi-k3", strong: "kimi-k3" },
    languageModel: (id) => client(id),
  });

  const t = Date.now();
  let e5 = null;
  try {
    // A budget generous enough that each attempt gets its FULL 1s allowance,
    // so the abort is the model stalling and not our clock expiring.
    await p.chat({ messages: [{ role: "user", content: "ping" }], tier: "cheap", deadlineAt: Date.now() + 8_000 });
  } catch (e) {
    e5 = e;
  }
  const took = Date.now() - t;
  console.warn = realWarn;

  const cooled = warnings.filter((w) => /produced nothing in/i.test(w));
  ok(
    "a hang that used its whole allowance is reported as the model producing nothing",
    cooled.length > 0,
    cooled[0]?.slice(0, 100) ?? `no such warning; saw ${warnings.length} warnings`
  );
  // THE POINT OF THE FIX. Three silent retries against one stalled model is
  // what burned the budget; each attempt must now announce a cooldown.
  ok(
    "…on more than one attempt, so the loop is not silently re-dialling",
    cooled.length >= 2 || /budget is spent/i.test(String(e5?.message ?? "")),
    `${cooled.length} cooldown notices, ended with: ${String(e5?.message ?? "").slice(0, 60)}`
  );
  ok(
    "it still ends inside the caller's budget rather than running on",
    e5 !== null && took < 8_000 + 2_000,
    `${took}ms against an 8,000ms budget`
  );
  delete process.env.BRAIN_PER_CALL_MS;
}

hung.close();

if (fail.length) {
  console.error(`\nFAIL  ${fail.length} of ${pass.length + fail.length}: ${fail.join(", ")}`);
  process.exitCode = 1;
} else {
  console.log(`\nok    ${pass.length} assertions — a hung provider costs the budget, not the function.`);
  process.exitCode = 0;
}
