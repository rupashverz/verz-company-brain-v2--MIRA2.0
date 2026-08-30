#!/usr/bin/env node
/**
 * DOES THE MODEL BATCH TOOL CALLS WHEN THE TOOLS REQUIRE IT?
 *
 *   npm run probe:parallel-tools
 *
 * Rupash's architecture, 2026-08-29: replace the one big `client_360` with
 * small single-responsibility tools (maintenance, tickets, credits, domain,
 * hosting, ssl) and have the agent orchestrate them — call what is needed, in
 * parallel, then combine.
 *
 * That is the right shape and it rests on ONE assumption worth testing before
 * rebuilding anything: **the model must emit the calls TOGETHER, in a single
 * assistant turn.**
 *
 * ── WHY THAT ASSUMPTION IS THE WHOLE DESIGN ─────────────────────────────────
 *
 * Measured over all 1,591 traced rounds: the model emits more than one tool
 * call in a round **6.0% of the time** (95 rounds). 94% are one call. That is
 * the same 6% CLAUDE.md's latency section already records as "parallel tool
 * execution would help 6% of rounds".
 *
 * With today's tools that costs nothing, because `client_360` already returns
 * everything in one call. With six specialised tools it is the difference
 * between:
 *
 *     batched   — 1 round of 6 parallel calls + 1 to compose  =  2 model turns
 *     serial    — 6 rounds + 1 to compose                     =  7 model turns
 *
 * and 96% of this system's latency is model time, at roughly 7s a turn. So the
 * same question is ~14s or ~49s depending on an answer nobody has measured.
 *
 * ── SO THIS ASKS THE REAL MODEL, WITH THE REAL SHAPE ────────────────────────
 *
 * Six fine-grained tool definitions written the way the new ones would be, one
 * question that genuinely needs all of them, and a count of how many tool calls
 * come back in the FIRST assistant turn. No database, no side effects — it
 * never executes a tool, it only reads what the model asked for.
 *
 * Run against each tier, because the cheap and medium models are different
 * models and may behave differently — the router picks per question.
 */
import { loadEnvLocal } from "./corpus-measure.mjs";

const env = loadEnvLocal();
const KEY = env.MOONSHOT_API_KEY;
if (!KEY) {
  console.error("MOONSHOT_API_KEY missing — cannot probe.");
  process.exit(2);
}

/** Written as the replacement tools would be: one responsibility each. */
const FINE_GRAINED = [
  ["get_maintenance", "The client's maintenance contracts: plan type, start and end dates, and whether each is active or expired."],
  ["get_service_credits", "The client's service-credit (man-hour) balances: contracted, used and remaining, and whether they are paid or free."],
  ["get_tickets", "The client's Freshdesk support tickets: subject, status, priority and dates."],
  ["get_domains", "The client's domain registrations and their expiry dates."],
  ["get_hosting", "The client's hosting lines: plan, provider and expiry date."],
  ["get_ssl", "The client's SSL certificates and their expiry dates."],
].map(([name, description]) => ({
  type: "function",
  function: {
    name,
    description,
    parameters: {
      type: "object",
      properties: { clientId: { type: "string", description: "The client's id." } },
      required: ["clientId"],
    },
  },
}));

const QUESTION = "Give me a complete overview of client ABC Pte Ltd (id c-123): their maintenance, service credits, tickets, domains, hosting and SSL.";

async function probe(model) {
  const started = Date.now();
  const res = await fetch("https://api.moonshot.ai/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
    body: JSON.stringify({
      model,
      messages: [
        {
          role: "system",
          content:
            "You are MIRA, Verz Design's internal assistant. Use the tools to answer from Verz's own records. " +
            "Call every tool you need. You may call several tools at once.",
        },
        { role: "user", content: QUESTION },
      ],
      tools: FINE_GRAINED,
      tool_choice: "auto",
      max_tokens: 1024,
    }),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    console.log(`  ${model.padEnd(22)} HTTP ${res.status} — ${JSON.stringify(body).slice(0, 120)}`);
    return null;
  }
  const calls = body?.choices?.[0]?.message?.tool_calls ?? [];
  const names = calls.map((c) => c.function?.name);
  console.log(`  ${model.padEnd(22)} ${String(calls.length).padStart(2)} tool call(s) in the FIRST turn  ·  ${Date.now() - started}ms`);
  if (names.length) console.log(`  ${" ".repeat(22)} ${names.join(", ")}`);
  return calls.length;
}

console.log("Does the model batch tool calls when the tools require it?");
console.log("─".repeat(78));
console.log(`  question: "${QUESTION.slice(0, 62)}..."`);
console.log(`  ${FINE_GRAINED.length} fine-grained tools offered, all six genuinely needed`);
console.log("");

const results = [];
for (const model of ["kimi-k2.6", "kimi-k3"]) {
  results.push([model, await probe(model)]);
}

console.log("");
console.log("─".repeat(78));
const best = Math.max(...results.map(([, n]) => n ?? 0));
if (best >= 4) {
  console.log(`  BATCHES. Up to ${best} of 6 requested together, so a specialised tool set costs`);
  console.log("  ONE round of parallel calls rather than one round per tool. The architecture holds.");
} else if (best >= 2) {
  console.log(`  PARTIALLY. At most ${best} of 6 together — the rest would come in later rounds,`);
  console.log("  so the design works but costs more model turns than the ideal.");
} else {
  console.log("  DOES NOT BATCH. One call per turn means six specialised tools would take six");
  console.log("  sequential model round trips — at ~7s each, the opposite of the intent.");
  console.log("  The orchestration would need to be CODE deciding the fan-out, not the model.");
}
