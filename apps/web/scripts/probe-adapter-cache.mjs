/**
 * PROBE — does the REAL adapter put a cache breakpoint on the wire?
 *
 *   node scripts/probe-adapter-cache.mjs
 *
 * ── WHY NOT JUST TRUST THE PREVIOUS PROBE ──────────────────────────────────
 *
 * `probe-anthropic-cache.mjs` proves the API caches when you send
 * `cache_control` by hand. That says nothing about whether OUR code sends it.
 * The gap between those two is exactly where this session already lost a fix
 * once: the Lark thread-context change was written into the branch that does
 * not run, and its eval passed because the source contained the code.
 *
 * So this drives `createAnthropicProvider()` — the real adapter, the real
 * `createAiSdkProvider` body, the real message assembly — and reads the
 * OUTGOING request off the wire through the SDK's own fetch hook.
 *
 * Three things it checks, in order of what would hurt most if wrong:
 *
 *   1. The system prompt still arrives. Folding `instructions` into a system
 *      MESSAGE is a change of call shape; if it silently dropped the prompt,
 *      every answer would get worse in a way no test would name.
 *   2. `cache_control` is actually present on that block.
 *   3. Anthropic reports a cache WRITE then a cache READ across two identical
 *      calls — the only evidence that the marker did anything.
 *
 * Costs two real model calls. Not gated.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
for (const line of fs.readFileSync(path.resolve(here, "..", ".env.local"), "utf8").split("\n")) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
}
if (!process.env.ANTHROPIC_API_KEY) {
  console.log("No ANTHROPIC_API_KEY — nothing to probe.");
  process.exit(0);
}

// A system prompt of realistic size. Anthropic will not cache a short prefix,
// so a small fixture would report "no caching" for a reason that has nothing
// to do with the wiring — which is precisely how the first attempt at this
// measurement went wrong.
const SYSTEM = (
  "You are MIRA, the Maintenance Intelligence and Records Assistant at Verz Design. " +
  "You answer questions about clients, maintenance plans, service credits, domains, hosting, " +
  "SSL certificates, CDN configuration, contacts, websites and support tickets, strictly from " +
  "the records available through your tools. You never guess a value that is not on file, and " +
  "you always say which system a figure came from. Service credits and man-hours are the same " +
  "quantity under two names, and paid credits must never be confused with free package hours. "
).repeat(30);

const { createAnthropicProvider } = await import("../lib/brain/llm/anthropic.ts");

// Intercept the outgoing body. `createAnthropic` is constructed inside the
// factory, so the hook goes on globalThis.fetch rather than into the client.
const realFetch = globalThis.fetch;
const sent = [];
globalThis.fetch = async (url, init) => {
  if (String(url).includes("api.anthropic.com") && init?.body) {
    try {
      sent.push(JSON.parse(init.body));
    } catch {
      /* not JSON; not ours */
    }
  }
  return realFetch(url, init);
};

const provider = createAnthropicProvider();

console.log("ADAPTER-LEVEL CACHE CHECK");
console.log("=".repeat(78));

const ask = async () =>
  provider.chat({
    tier: "medium",
    messages: [
      { role: "system", content: SYSTEM },
      { role: "user", content: "Reply with exactly: ready" },
    ],
    maxTokens: 64,
  });

const first = await ask();
const second = await ask();

const body = sent[0] ?? {};
const sys = body.system;

// ① THE PROMPT MUST SURVIVE THE RESHAPE.
const sysText = Array.isArray(sys) ? sys.map((b) => b?.text ?? "").join("") : String(sys ?? "");
const promptIntact = sysText.includes("You are MIRA") && sysText.length > 1000;
console.log(`\n1. system prompt present on the wire: ${promptIntact ? "YES" : "NO  <-- the prompt was lost"}`);
console.log(`   system block shape: ${Array.isArray(sys) ? `array of ${sys.length}` : typeof sys}`);
console.log(`   length: ${sysText.length} chars`);

// ② THE BREAKPOINT.
const marked = Array.isArray(sys) && sys.some((b) => b?.cache_control?.type === "ephemeral");
console.log(`\n2. cache_control on the system block: ${marked ? "YES" : "NO  <-- nothing will be cached"}`);

// ③ DID IT DO ANYTHING. Usage is what settles it; the rest is intent.
const u1 = first?.usage ?? {};
const u2 = second?.usage ?? {};
console.log("\n3. what Anthropic reported");
console.log(`   call 1: input=${u1.inputTokens ?? "?"} cached=${u1.cachedInputTokens ?? 0}`);
console.log(`   call 2: input=${u2.inputTokens ?? "?"} cached=${u2.cachedInputTokens ?? 0}`);

const worked = (u2.cachedInputTokens ?? 0) > 0;
console.log("\n" + "=".repeat(78));
console.log(
  promptIntact && marked && worked
    ? "PASS — the adapter sends the breakpoint, the prompt survives, and the second call read from cache."
    : "CHECK — " +
        [
          promptIntact ? null : "the system prompt did not arrive",
          marked ? null : "no cache_control was sent",
          worked ? null : "the second call reported no cache read",
        ]
          .filter(Boolean)
          .join("; ")
);
