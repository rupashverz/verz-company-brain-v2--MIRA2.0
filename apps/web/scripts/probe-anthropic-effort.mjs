/**
 * PROBE — does Claude's `effort` lever actually reach the wire, and which
 * models accept it?
 *
 *   node scripts/probe-anthropic-effort.mjs
 *
 * ── WHY THIS EXISTS, AND WHY IT INTERCEPTS THE REQUEST BODY ────────────────
 *
 * 16.F.30 wired `effort: "low"` onto the cheap tier for Anthropic on the
 * strength of the field being present in `@ai-sdk/anthropic`'s TYPE
 * DEFINITIONS. That proves the SDK will accept the option. It proves nothing
 * about two things that turned out to matter more:
 *
 *   ① WHERE the SDK puts it. Anthropic rejects a top-level `effort` outright
 *      ("Extra inputs are not permitted") and wants `output_config.effort`.
 *      A provider option that lands in the wrong place is a 400 on every
 *      request, and the type system is perfectly happy either way.
 *
 *   ② WHETHER THE MODEL ACCEPTS IT AT ALL. Measured live, `claude-haiku-4-5`
 *      answers `400 "This model does not support the effort parameter"` —
 *      and haiku is the CHEAP tier, which is the only tier the fragment
 *      applies to. So the first version of that wiring would have broken
 *      every simple question rather than speeding it up.
 *
 * Both are invisible to a test that reads types, and both are invisible to a
 * test that only checks the code does not throw locally. So this probe
 * intercepts the outgoing body through the SDK's own `fetch` hook and prints
 * where the parameter landed, beside what the API said about it.
 *
 * This is the same discipline the Moonshot side needed: three thinking knobs
 * there were ACCEPTED with a 200 and were entirely inert. Acceptance is not
 * effect — and, as haiku shows, absence of effect is not the worst case.
 *
 * Costs a handful of real model calls. Not in `npm run gate`, for the same
 * reason `compare:tools` is not: it is a decision harness, run when the
 * lever or the model list changes.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAnthropic } from "@ai-sdk/anthropic";
import { generateText } from "ai";

const here = path.dirname(fileURLToPath(import.meta.url));
const env = {};
for (const line of fs.readFileSync(path.resolve(here, "..", ".env.local"), "utf8").split("\n")) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
  if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
}
if (!env.ANTHROPIC_API_KEY) {
  console.log("No ANTHROPIC_API_KEY in .env.local — nothing to probe.");
  process.exit(0);
}

// A question with enough structure to invite deliberation, so a lower effort
// has something to reduce. CP8: a prompt the model answers in one token would
// show no difference and prove nothing.
const Q =
  "A shop sells pens 3 for $4 and pencils 5 for $6. I spend exactly $34 and " +
  "buy twice as many pencils as pens. How many pens? Number only.";

let lastBody = null;
const anthropic = createAnthropic({
  apiKey: env.ANTHROPIC_API_KEY,
  ...(env.ANTHROPIC_WORKSPACE_ID ? { headers: { "anthropic-workspace-id": env.ANTHROPIC_WORKSPACE_ID } } : {}),
  // THE POINT OF THE PROBE. Everything else here could be done with a plain
  // fetch; this hook is what shows the SDK's own serialisation rather than a
  // hand-written guess at it.
  fetch: async (url, init) => {
    try {
      lastBody = JSON.parse(init.body);
    } catch {
      lastBody = null;
    }
    return fetch(url, init);
  },
});

async function run(model, providerOptions) {
  lastBody = null;
  try {
    const r = await generateText({
      model: anthropic(model),
      prompt: Q,
      maxOutputTokens: 3000,
      maxRetries: 0,
      ...(providerOptions ? { providerOptions } : {}),
    });
    return { ok: true, out: r.usage?.outputTokens ?? null, body: lastBody };
  } catch (e) {
    return { ok: false, err: String(e?.message ?? e).split("\n")[0].slice(0, 140), body: lastBody };
  }
}

console.log("ANTHROPIC `effort` — where it lands, and who accepts it");
console.log("=".repeat(78));

const CASES = [
  ["claude-opus-5", null],
  ["claude-opus-5", { anthropic: { effort: "low" } }],
  ["claude-sonnet-5", null],
  ["claude-sonnet-5", { anthropic: { effort: "low" } }],
  ["claude-haiku-4-5", null],
  // Included precisely because our adapter must NEVER send this. If this row
  // ever stops erroring, the allowlist in anthropic.ts can be widened — and
  // until then it is the evidence for why haiku is excluded.
  ["claude-haiku-4-5", { anthropic: { effort: "low" } }],
];

for (const [model, po] of CASES) {
  const r = await run(model, po);
  const b = r.body ?? {};
  const where = b.output_config?.effort
    ? `output_config.effort="${b.output_config.effort}"  (correct place)`
    : b.effort
      ? `TOP-LEVEL effort="${b.effort}"  <-- WRONG PLACE, Anthropic rejects this`
      : "(no effort in body)";
  console.log(`\n${model}   providerOptions=${po ? JSON.stringify(po.anthropic) : "none"}`);
  console.log(`  sent:   ${where}`);
  console.log(`  result: ${r.ok ? `OK, ${r.out} output tokens` : `ERROR — ${r.err}`}`);
}

console.log("\n" + "=".repeat(78));
console.log("Read the haiku+effort row as the load-bearing one: it must ERROR,");
console.log("and EFFORT_CAPABLE_MODELS in lib/brain/llm/anthropic.ts must exclude it.");
