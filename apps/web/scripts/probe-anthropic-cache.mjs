/**
 * PROBE — is Claude's prompt caching actually doing anything for us?
 *
 *   node scripts/probe-anthropic-cache.mjs
 *
 * ── WHY THIS IS NOT THE SAME QUESTION AS "IS CACHING ENABLED" ──────────────
 *
 * CLAUDE.md records that prompt caching is working and measured — 3,328 of
 * 3,446 tokens served from cache, 96.6%. **That figure is Moonshot's, and
 * Moonshot caches AUTOMATICALLY.** Anthropic does not: a prefix is cached
 * only where the request carries an explicit `cache_control` breakpoint, and
 * nothing in `lib/brain/` sets one.
 *
 * So the honest position before this probe was that switching the default
 * provider to Claude would silently lose a 96% cache hit rate, and the only
 * visible sign would be the bill. A measured figure for one vendor read as a
 * property of the system — the same shape as the `sin1` deploy-region claim
 * that turned out to describe the edge and not the function.
 *
 * This measures both arms against the real API: the same long prefix sent
 * twice with no breakpoint, and sent twice with one. Cache reads bill at a
 * tenth of the normal rate and cache writes at 1.25x, so the arithmetic at
 * the end is what decides whether wiring it is worth doing.
 *
 * Costs four real calls. Not gated.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const env = {};
for (const line of fs.readFileSync(path.resolve(here, "..", ".env.local"), "utf8").split("\n")) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
  if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
}
if (!env.ANTHROPIC_API_KEY) {
  console.log("No ANTHROPIC_API_KEY — nothing to probe.");
  process.exit(0);
}

// A system prompt of roughly the size this system really sends. The real one
// is ~1,500 tokens and the tool array another ~1,855 (CLAUDE.md, 16.A.8), so
// a short fixture would sit under Anthropic's minimum cacheable length and
// report "no caching" for a reason that has nothing to do with the wiring.
const BLOCK = (
  "You are MIRA, the Maintenance Intelligence and Records Assistant at Verz Design. " +
  "You answer questions about clients, maintenance plans, service credits, domains, hosting, " +
  "SSL certificates, CDN configuration, contacts, websites and support tickets, strictly from " +
  "the records available through your tools. You never guess a value that is not on file, and " +
  "you always say which system a figure came from. Service credits and man-hours are the same " +
  "quantity under two names. Paid credits and free package hours must never be conflated. "
).repeat(24);

const call = async (useCache) => {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
      ...(env.ANTHROPIC_WORKSPACE_ID ? { "anthropic-workspace-id": env.ANTHROPIC_WORKSPACE_ID } : {}),
    },
    body: JSON.stringify({
      model: "claude-haiku-4-5",
      max_tokens: 32,
      system: [
        {
          type: "text",
          text: BLOCK,
          // THE ONLY DIFFERENCE BETWEEN THE TWO ARMS.
          ...(useCache ? { cache_control: { type: "ephemeral" } } : {}),
        },
      ],
      messages: [{ role: "user", content: "Reply with exactly: ready" }],
    }),
  });
  const j = await res.json();
  if (!res.ok) return { err: `${res.status} ${j.error?.message}` };
  const u = j.usage ?? {};
  return {
    input: u.input_tokens ?? 0,
    write: u.cache_creation_input_tokens ?? 0,
    read: u.cache_read_input_tokens ?? 0,
  };
};

console.log("ANTHROPIC PROMPT CACHING — measured, not assumed");
console.log("=".repeat(78));

console.log("\nARM A — no cache_control (what this system sends TODAY)");
const a1 = await call(false);
const a2 = await call(false);
for (const [n, r] of [["call 1", a1], ["call 2", a2]]) {
  console.log(`  ${n}: ${r.err ?? `input=${r.input}  cache_write=${r.write}  cache_read=${r.read}`}`);
}

console.log("\nARM B — with one cache_control breakpoint on the system block");
const b1 = await call(true);
const b2 = await call(true);
for (const [n, r] of [["call 1", b1], ["call 2", b2]]) {
  console.log(`  ${n}: ${r.err ?? `input=${r.input}  cache_write=${r.write}  cache_read=${r.read}`}`);
}

// Anthropic's published multipliers: a cache WRITE costs 1.25x a normal input
// token, a cache READ costs 0.1x. So the second call is where the saving is,
// and the first is where it is paid for.
const billed = (r) => (r.input ?? 0) + (r.write ?? 0) * 1.25 + (r.read ?? 0) * 0.1;
console.log("\n" + "=".repeat(78));
if (!a2.err && !b2.err) {
  const before = billed(a2);
  const after = billed(b2);
  console.log(`Second call, billed input-token equivalent:  ${before.toFixed(0)}  ->  ${after.toFixed(0)}`);
  const pct = before > 0 ? ((1 - after / before) * 100).toFixed(1) : "0";
  console.log(`Saving on a warm prefix: ${pct}%`);
  console.log(
    b2.read > 0
      ? "\nCaching WORKS on Claude and this system is not using it."
      : "\nNo cache read on the second call — check the prefix is long enough to be cacheable."
  );
}
