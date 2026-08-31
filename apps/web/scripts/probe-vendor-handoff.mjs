/**
 * PROBE — can a question move from one vendor to another MID-QUESTION?
 *
 *   node scripts/probe-vendor-handoff.mjs
 *
 * ── THE OBJECTION THIS EXISTS TO SETTLE ────────────────────────────────────
 *
 * `reasoner.ts` resolves the provider ONCE per question, and its comment gives
 * the reason: *"a mid-question vendor switch would carry one model's tool
 * calls into another's context."* 16.F.40 makes exactly that switch when a
 * provider fails retryably, so the objection has to be answered with a
 * measurement rather than an argument — the alternative is shipping a
 * failover path that produces a 400 the first time it is needed, which is
 * strictly worse than not having one.
 *
 * WHAT IT ACTUALLY DOES, in the order the reasoner would:
 *
 *   1. Ask MOONSHOT a question with a tool available, so it emits a real
 *      `tool_call` with an id Moonshot minted.
 *   2. Append a tool RESULT for that id, exactly as the reasoner's loop does.
 *   3. Hand that entire history — another vendor's tool-call ids and all — to
 *      ANTHROPIC and ask it to continue.
 *
 * If Anthropic accepts the history and answers from the tool result, the
 * switch is safe and the original comment is narrower than it reads. If it
 * rejects it, 16.F.40 must be reverted to a fail-fast and nothing more.
 *
 * Costs two real model calls, one per vendor. Not gated.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
for (const line of fs.readFileSync(path.resolve(here, "..", ".env.local"), "utf8").split("\n")) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
}
if (!process.env.ANTHROPIC_API_KEY || !process.env.MOONSHOT_API_KEY) {
  console.log("Needs both MOONSHOT_API_KEY and ANTHROPIC_API_KEY.");
  process.exit(0);
}

const { createMoonshotProvider } = await import("../lib/brain/llm/moonshot.ts");
const { createAnthropicProvider } = await import("../lib/brain/llm/anthropic.ts");

const TOOLS = [
  {
    name: "get_hosting",
    description: "The hosting lines on file for one client, by client id.",
    parameters: {
      type: "object",
      properties: { clientId: { type: "string", description: "The client's id." } },
      required: ["clientId"],
    },
  },
];

const SYSTEM =
  "You are MIRA, Verz Design's records assistant. Answer only from tool results. " +
  "When a tool result is present, state its facts plainly and do not call the tool again.";

console.log("CROSS-VENDOR HANDOFF");
console.log("=".repeat(78));

// ── 1. Moonshot, with a tool available ─────────────────────────────────────
const moonshot = createMoonshotProvider();
const first = await moonshot.chat({
  tier: "medium",
  tools: TOOLS,
  maxTokens: 512,
  messages: [
    { role: "system", content: SYSTEM },
    { role: "user", content: "What hosting does client 42 have? Use the tool." },
  ],
});

const call = first.toolCalls?.[0];
console.log(`\n1. moonshot (${first.model})`);
console.log(`   tool_calls: ${first.toolCalls?.length ?? 0}`);
if (!call) {
  console.log("   Moonshot did not call a tool, so there is no cross-vendor history to test.");
  console.log("   Re-run; this probe needs a tool call to be meaningful (CP8).");
  process.exit(0);
}
console.log(`   id minted by moonshot: ${call.id}`);
console.log(`   name/args: ${call.name} ${JSON.stringify(call.arguments).slice(0, 60)}`);

// ── 2. The history the reasoner would be holding at the moment of a switch ─
const history = [
  { role: "system", content: SYSTEM },
  { role: "user", content: "What hosting does client 42 have? Use the tool." },
  { role: "assistant", content: first.content ?? "", toolCalls: first.toolCalls },
  {
    role: "tool",
    toolCallId: call.id,
    content: JSON.stringify({
      hosting: [{ plan: "VPS Managed Hosting", provider: "GCE", expires_at: "2027-03-01", status: "Active" }],
    }),
  },
];

// ── 3. ANTHROPIC continues it ──────────────────────────────────────────────
console.log("\n2. handing that history to anthropic");
let second = null;
let err = null;
try {
  const anthropic = createAnthropicProvider();
  second = await anthropic.chat({ tier: "medium", tools: TOOLS, maxTokens: 512, messages: history });
} catch (e) {
  err = e;
}

if (err) {
  console.log(`   REJECTED — ${String(err?.message ?? err).slice(0, 200)}`);
} else {
  console.log(`   accepted by ${second.model}`);
  console.log(`   answer: ${String(second.content ?? "").slice(0, 220).replace(/\n/g, " ")}`);
}

console.log("\n" + "=".repeat(78));
const carried = !err && /VPS|GCE|2027|managed/i.test(String(second?.content ?? ""));
console.log(
  err
    ? "FAIL — a mid-question vendor switch is NOT safe; 16.F.40 must fail fast instead of switching."
    : carried
      ? "PASS — Anthropic accepted another vendor's tool-call history AND answered from the tool result."
      : "CHECK — accepted, but the answer does not quote the tool result; read it above before trusting the switch."
);
