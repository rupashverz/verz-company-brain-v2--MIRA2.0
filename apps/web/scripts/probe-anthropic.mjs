#!/usr/bin/env node
/**
 * DOES THE ANTHROPIC ADAPTER ACTUALLY ANSWER, AND CAN IT CALL A TOOL?
 *
 *   npm run probe:anthropic
 *
 * The adapter compiles and `providerFor("anthropic")` returns something named
 * "anthropic" — neither of which is evidence that Claude answered anything.
 * This is the same discipline the Moonshot adapter got: *"verified live:
 * kimi-k3 returns correct tool calls"*, in CLAUDE.md's own words.
 *
 * ── WHAT IT PROVES, IN ORDER OF WHAT WOULD FAIL FIRST ──────────────────────
 *
 *   1. the key is real and the model id is real — a made-up id 404s, and the
 *      date-suffix habit (`claude-opus-5-20260101`) is exactly the shape that
 *      would produce one
 *   2. a plain question comes back with text
 *   3. **a TOOL CALL comes back correctly formed** — the thing the reasoner
 *      depends on and the only reason the provider is worth having
 *   4. usage is reported, so cost accounting is not silently zero
 *
 * Three tiers, because `TIER_MODELS` names three ids and an unchecked one is
 * a 404 waiting for whichever question happens to route there.
 *
 * Costs a few cents. Writes nothing.
 */
import { loadEnvLocal } from "./corpus-measure.mjs";

// The adapter reads process.env, not the .env.local loader, so bridge them.
const env = loadEnvLocal();
for (const k of ["ANTHROPIC_API_KEY", "ANTHROPIC_WORKSPACE_ID", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]) {
  if (!process.env[k] && env[k]) process.env[k] = env[k];
}
if (!process.env.ANTHROPIC_API_KEY) {
  console.error("probe:anthropic needs ANTHROPIC_API_KEY in apps/web/.env.local");
  process.exit(2);
}

const { providerFor } = await import("../lib/brain/llm/index.ts");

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

console.log("ANTHROPIC ADAPTER — does Claude actually answer?");
console.log("=".repeat(78));

const anthropic = providerFor("anthropic");
ok("the adapter is named anthropic", anthropic.name === "anthropic", anthropic.name);

const TIERS = ["cheap", "medium", "strong"];
for (const tier of TIERS) {
  console.log(`\n  tier "${tier}" -> ${anthropic.modelFor(tier)}`);
}

// ── 1 & 2. A plain question, on every tier ─────────────────────────────────
console.log("\nEvery tier answers (a wrong model id 404s here, which is the point):");
for (const tier of TIERS) {
  try {
    const res = await anthropic.chat({
      tier,
      system: "Answer in exactly one word.",
      messages: [{ role: "user", content: "What is the capital of France?" }],
      maxTokens: 512,
    });
    const text = String(res.content ?? "").trim();
    ok(
      `${tier} (${anthropic.modelFor(tier)}) answered`,
      /paris/i.test(text),
      `${JSON.stringify(text.slice(0, 40))} · in=${res.usage?.inputTokens ?? "?"} out=${res.usage?.outputTokens ?? "?"}`
    );
    // 4. Usage must be real, or every cost figure for this provider is zero
    // and the spend cap silently stops being a cap.
    ok(
      `${tier} reported usage`,
      (res.usage?.inputTokens ?? 0) > 0 && (res.usage?.outputTokens ?? 0) > 0,
      "a provider that reports no usage makes computeCost() charge nothing"
    );
  } catch (err) {
    ok(`${tier} (${anthropic.modelFor(tier)}) answered`, false, String(err.message ?? err).slice(0, 120));
  }
}

// ── 3. THE ONE THAT MATTERS: a correctly formed tool call ──────────────────
console.log("\nTool calling — the only reason this provider is worth having:");
const TOOL = {
  name: "get_hosting",
  description: "HOSTING LINES for one client and nothing else: plan, provider, expiry.",
  parameters: {
    type: "object",
    properties: { clientId: { type: "string", description: "The client's id." } },
    required: ["clientId"],
  },
};
try {
  const res = await anthropic.chat({
    tier: "medium",
    system: "You are MIRA. Use the tools to answer. The client id is abc-123.",
    messages: [{ role: "user", content: "When does hosting expire for client abc-123?" }],
    tools: [TOOL],
    maxTokens: 1024,
  });
  const calls = res.toolCalls ?? [];
  ok("Claude emitted a tool call", calls.length > 0, `${calls.length} call(s)`);
  if (calls.length) {
    const c = calls[0];
    ok("…it named the right tool", c.name === "get_hosting", c.name);
    // Parsed, never string-matched: the reference warns that current Claude
    // models may escape tool-input JSON differently, so raw matching on the
    // serialized input is exactly the wrong check.
    const args = typeof c.arguments === "string" ? JSON.parse(c.arguments) : c.arguments;
    ok("…with the argument filled in", args?.clientId === "abc-123", JSON.stringify(args));
    ok("…and it carries an id the loop can reply to", Boolean(c.id), String(c.id ?? "").slice(0, 24));
  }
} catch (err) {
  ok("Claude emitted a tool call", false, String(err.message ?? err).slice(0, 140));
}

console.log("");
console.log("=".repeat(78));
console.log(`  ${pass} passed, ${fail} failed`);
console.log("");
console.log("  BUILT IS NOT IN USE. `model_providers.status` for anthropic is still");
console.log("  inactive, so nothing routes here until it is switched on in /admin/models.");
process.exitCode = fail === 0 ? 0 : 1;
