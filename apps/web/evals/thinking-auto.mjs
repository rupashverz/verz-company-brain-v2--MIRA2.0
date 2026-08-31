/**
 * 6.16.7 — THINKING OFF FOR SIMPLE QUESTIONS, AND ONLY THOSE.
 *
 *   node evals/thinking-auto.mjs
 *
 * Rupash, 2026-08-31: *"It should be based on the question. if question
 * require thinking then system should activate thinking automatically but if
 * doesn't then bydefault it is OFF."*
 *
 * The classifier already answers "does this need thinking" — `router.ts` maps
 * `simple -> cheap`, `standard -> medium`, `hard -> strong` — so the TIER is
 * the signal and no second classifier exists. This asserts the four things
 * that make that safe, three of them offline.
 *
 * ── WHY THE DEFAULT-OFF ASSERTION IS THE MOST IMPORTANT ONE ────────────────
 *
 * `BRAIN_THINKING_AUTO` defaults to off, so shipping this changed nothing.
 * CLAUDE.md's rule for wiring a key is *default to what the code did
 * YESTERDAY* — 15.2.2 exists because three keys were seeded on
 * `channels.config` and not one was read, and the failure that hides is a
 * behaviour change wearing a refactor's clothes. If this assertion ever
 * fails, every simple question quietly stopped thinking without anyone
 * deciding it should.
 *
 * The live half needs MOONSHOT_API_KEY and self-skips without it.
 */
import { loadEnvLocal } from "../scripts/corpus-measure.mjs";

const env = loadEnvLocal();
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

console.log("THINKING, AUTOMATIC BY QUESTION — 6.16.7");
console.log("═".repeat(78));

// ── §1 — the vendor split, read off the adapters themselves ────────────────
section("§1  Only the vendor with a SAFE way to do it carries the fragment");

// Keys must exist for the factories to construct; borrow from .env.local.
for (const k of ["MOONSHOT_API_KEY", "ANTHROPIC_API_KEY", "OPENROUTER_API_KEY"]) {
  if (!process.env[k] && env[k]) process.env[k] = env[k];
}

const fs = await import("node:fs");
const path = await import("node:path");
const { fileURLToPath } = await import("node:url");
const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => fs.readFileSync(path.resolve(here, "..", p), "utf8");

const moonshotSrc = read("lib/brain/llm/moonshot.ts");
const anthropicSrc = read("lib/brain/llm/anthropic.ts");

ok(
  "moonshot declares thinkingOffProviderOptions",
  /thinkingOffProviderOptions/.test(moonshotSrc) && /type:\s*"disabled"/.test(moonshotSrc),
  "measured: the one spelling Moonshot honours"
);
ok(
  "ANTHROPIC DOES NOT — disabling thinking on Opus 5 is the wrong lever",
  !/thinkingOffProviderOptions/.test(anthropicSrc),
  "the reference documents tool calls leaking into visible text; effort is the lever there"
);

// ── §2 — it is gated on the cheap tier and on the setting ──────────────────
section("§2  Gated on the SIMPLE tier and on an explicit setting");

const adapterSrc = read("lib/brain/llm/ai-sdk.ts");
ok(
  "the gate names the cheap tier",
  /tier === "cheap"/.test(adapterSrc),
  "simple -> cheap is router.ts's own mapping, so the tier IS the classifier's verdict"
);
ok(
  "…and requires BRAIN_THINKING_AUTO to be 'on'",
  /BRAIN_THINKING_AUTO/.test(adapterSrc) && /=== "on"/.test(adapterSrc),
  "an unrecognised value reads as off — the strict direction"
);
ok(
  "resolved ONCE, before the retry loop",
  adapterSrc.indexOf("const thinkingOff =") < adapterSrc.indexOf("for (let attempt"),
  "a failover mid-question must not change whether the model is thinking"
);

// ── §3 — THE DEFAULT. The assertion that matters most. ─────────────────────
section("§3  Default is OFF, so shipping it changed nothing");

const setting = (env.BRAIN_THINKING_AUTO ?? "").trim().toLowerCase();
ok(
  "BRAIN_THINKING_AUTO is not enabled in this environment",
  setting !== "on",
  setting ? `set to ${JSON.stringify(setting)}` : "unset — every question still thinks, exactly as before"
);

// ── §4 — LIVE: the fragment actually changes what the model does ───────────
section("§4  LIVE — the parameter is honoured, not merely accepted");

if (!env.MOONSHOT_API_KEY) {
  console.log("  SKIPPED — no MOONSHOT_API_KEY (GATE_OFFLINE or CI).");
} else {
  const call = async (extra) => {
    const res = await fetch("https://api.moonshot.ai/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${env.MOONSHOT_API_KEY}` },
      body: JSON.stringify({
        model: "kimi-k2.6",
        messages: [{ role: "user", content: "Reply with exactly: ready" }],
        max_tokens: 64,
        ...extra,
      }),
    });
    const j = await res.json();
    const u = j.usage ?? {};
    return u.reasoning_tokens ?? u.completion_tokens_details?.reasoning_tokens ?? null;
  };

  const baseline = await call({});
  const disabled = await call({ thinking: { type: "disabled" } });
  ok(
    "the baseline actually thinks — otherwise there is nothing to disable",
    (baseline ?? 0) > 3,
    `${baseline} reasoning tokens (CP8: a knob that turns off something already off proves nothing)`
  );
  ok(
    "and `thinking: disabled` genuinely reduces it",
    (disabled ?? 0) < (baseline ?? 0),
    `${baseline} -> ${disabled} reasoning tokens`
  );
}

console.log("");
console.log("═".repeat(78));
console.log(`  ${pass} passed, ${fail} failed`);
process.exitCode = fail === 0 ? 0 : 1;
