/**
 * 16.F.34 — PROMPT CACHING IS PER-VENDOR, AND ONE OF THEM HAS TO BE TOLD.
 *
 *   node evals/prompt-cache.mjs
 *
 * Rupash, 2026-08-31: *"use sonnet for basic/simple question for default for
 * Claude and use cache."* — and, earlier the same day, *"Prompt Caching is
 * already enabled. right?"*
 *
 * ── THE ANSWER WAS "FOR ONE VENDOR", AND THE DOCUMENTATION SAID OTHERWISE ──
 *
 * CLAUDE.md records a 96.6% cache hit rate (3,328 of 3,446 tokens). **That
 * figure is Moonshot's.** Moonshot caches automatically; Anthropic caches only
 * where the request carries an explicit `cache_control` breakpoint, and there
 * was not one anywhere in `lib/brain/`. So a measured number for one vendor
 * read as a property of the system — the same shape as the `sin1` deploy-region
 * claim that described the edge and not the function.
 *
 * ── WHY THE BREAKPOINT IS ON THE SYSTEM BLOCK ──────────────────────────────
 *
 * Anthropic's cacheable prefix is ordered **tools → system → messages**, so a
 * marker on the system block covers the tool array as well. The tools are the
 * LARGER half (1,855 tokens against ~1,500 for the prompt, 16.A.8), so marking
 * the tools instead would cache the smaller part while reading as done.
 *
 * ── AND THE ONE THAT WOULD HURT MOST IF WRONG ──────────────────────────────
 *
 * `instructions` is a plain string and cannot carry provider options, so the
 * prompt is folded into a leading system MESSAGE when a breakpoint is wanted.
 * That is a change of call shape. **If it ever dropped the prompt, every
 * answer would get worse in a way no other test would name** — so §2 asserts
 * the prompt arrives on the wire, before asserting anything about caching.
 *
 * Live half self-skips without a key.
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
const section = (t) => {
  console.log(`\n${t}`);
  console.log("─".repeat(78));
};

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => fs.readFileSync(path.resolve(here, "..", p), "utf8");

// CI HAS NO .env.local, AND READING IT UNCONDITIONALLY WOULD THROW BEFORE A
// SINGLE ASSERTION RAN — turning "this suite self-skips offline" into "this
// suite fails the build". The offline half is exactly the part worth keeping
// in CI, so the absence is swallowed rather than allowed to take the file down.
try {
  for (const line of fs.readFileSync(path.resolve(here, "..", ".env.local"), "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
} catch {
  /* no .env.local — the live half self-skips on the missing key below */
}

console.log("PROMPT CACHING — 16.F.34");
console.log("═".repeat(78));

// ── §1 — the vendor split, read off the adapters ───────────────────────────
section("§1  Only the vendor that needs telling carries a breakpoint");

const anthropicSrc = read("lib/brain/llm/anthropic.ts");
const moonshotSrc = read("lib/brain/llm/moonshot.ts");
const adapterSrc = read("lib/brain/llm/ai-sdk.ts");

ok(
  "anthropic declares promptCacheProviderOptions",
  /promptCacheProviderOptions/.test(anthropicSrc) && /cacheControl/.test(anthropicSrc),
  "Claude caches only where a request marks a breakpoint"
);
ok(
  "MOONSHOT DOES NOT — it caches on its own",
  !/promptCacheProviderOptions/.test(moonshotSrc),
  "sending a marker to a vendor that needs none is noise pretending to be a feature"
);
ok(
  "it is a FUNCTION of the model, not a static object",
  /promptCacheProviderOptions:\s*\(modelId\)\s*=>/.test(anthropicSrc),
  "haiku would not cache a prefix this system's real size; sonnet and opus did"
);
ok(
  "…and the capable set is an ALLOWLIST",
  /CACHE_CAPABLE_MODELS\s*=\s*new Set/.test(anthropicSrc),
  "an unrecognised model gets nothing rather than an unverified marker"
);
// NOT tier-gated, unlike the effort lever. A reusable prefix is reusable
// however hard the question is, and gating it on `cheap` would have left the
// expensive tiers paying full price — the opposite of the point.
ok(
  "caching is NOT gated on a tier",
  !/tier === "cheap"[\s\S]{0,200}promptCacheProviderOptions/.test(adapterSrc),
  "a reusable prefix is reusable regardless of how hard the question is"
);

// ── §2 — LIVE, THROUGH THE REAL ADAPTER ────────────────────────────────────
section("§2  LIVE — the real adapter, not a hand-built request");

if (process.env.GATE_OFFLINE === "1" || !process.env.ANTHROPIC_API_KEY) {
  console.log("  SKIPPED — GATE_OFFLINE or no ANTHROPIC_API_KEY.");
} else {
  // Realistic size on purpose. Anthropic will not cache a short prefix, and a
  // small fixture would report "no caching" for a reason unrelated to the
  // wiring — which is exactly how the first attempt at this measurement went
  // wrong, reporting cache_write 0 on both arms of a 2,581-token prompt.
  const SYSTEM = (
    "You are MIRA, the Maintenance Intelligence and Records Assistant at Verz Design. " +
    "You answer strictly from the records available through your tools, never guess a value " +
    "that is not on file, and always say which system a figure came from. Service credits and " +
    "man-hours are the same quantity under two names. "
  ).repeat(30);

  const realFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("api.anthropic.com") && init?.body) {
      try {
        sent.push(JSON.parse(init.body));
      } catch {
        /* not ours */
      }
    }
    return realFetch(url, init);
  };

  const { createAnthropicProvider } = await import("../lib/brain/llm/anthropic.ts");
  const provider = createAnthropicProvider();
  const ask = () =>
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
  globalThis.fetch = realFetch;

  const sys = sent[0]?.system;
  const sysText = Array.isArray(sys) ? sys.map((b) => b?.text ?? "").join("") : String(sys ?? "");

  // THE ASSERTION THAT MATTERS MOST, AND IT IS NOT ABOUT CACHING. Folding the
  // prompt into a system message is a reshape; losing it would degrade every
  // answer silently.
  ok(
    "the system prompt still reaches the wire after the reshape",
    sysText.includes("You are MIRA") && sysText.length > 1000,
    `${sysText.length} chars`
  );
  ok(
    "a cache_control breakpoint is actually sent",
    Array.isArray(sys) && sys.some((b) => b?.cache_control?.type === "ephemeral"),
    "intent in the source proves nothing about the wire"
  );
  // CP8 in its usual place: the first call must NOT read from cache, or the
  // second reading from it would prove nothing about this change.
  //
  // ── A WARM CACHE IS UNMEASURABLE, NOT A FAILURE (2026-09-01) ────────────
  //
  // This assertion used to fail outright when the first call came back warm,
  // and it does that whenever the gate is run twice inside Anthropic's
  // five-minute ephemeral TTL — which happens routinely while iterating, and
  // happened here. **The cache was working perfectly; the eval said FAIL.**
  //
  // That is the same defect this repository already fixed once, in
  // `thinking-auto`: a 429 was read as "null reasoning tokens" and reported as
  // a measurement rather than as a failure to measure. The rule that came out
  // of it applies unchanged — **separate "measured zero" from "could not
  // measure", and print the second rather than scoring it.** A red suite that
  // is red for a reason unrelated to its subject is how a team learns to skim
  // past red suites.
  //
  // Deliberately NOT a pass: nothing was proven, so nothing is claimed. It is
  // reported and the run continues, and the next cold run checks it properly.
  const firstCached = first?.usage?.cachedInputTokens ?? 0;
  if (firstCached > 0) {
    console.log(
      `  UNMEASURED  the first call writes rather than reads  — already warm ` +
        `(${firstCached} cached). Anthropic's ephemeral cache lives ~5 minutes; ` +
        `re-run after that to measure a cold start.`
    );
  } else {
    ok("the first call writes rather than reads", true, "0 cached tokens — a genuine cold start");
  }
  ok(
    "…and the second call READS from cache",
    (second?.usage?.cachedInputTokens ?? 0) > 0,
    `${second?.usage?.cachedInputTokens ?? 0} of ${second?.usage?.inputTokens ?? "?"} input tokens served from cache`
  );
}

console.log("");
console.log("═".repeat(78));
console.log(`  ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
