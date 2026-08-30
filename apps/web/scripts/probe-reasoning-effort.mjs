#!/usr/bin/env node
/**
 * DOES MOONSHOT EXPOSE A REASONING-EFFORT CONTROL?
 *
 *   npm run probe:reasoning-effort
 *
 * ROADMAP 6.16.7 has sat at **UNVERIFIED** since 2026-08-17, and it is the one
 * latency item whose value is unknown rather than merely unbuilt: *"if Moonshot
 * exposes a reasoning-effort or thinking-budget parameter this could be the
 * single largest lever."*
 *
 * The reason it might be: Kimi is a REASONING model. CLAUDE.md records that it
 * deliberates in a hidden channel before answering — which is why the
 * classifier's token cap had to be 512 and not 8, because 8 truncated it
 * mid-thought and returned EMPTY content while looking like a working call.
 * Most of a turn is spent in that channel. If it can be capped for simple
 * questions, that is time removed from every answer rather than from a subset.
 *
 * ── THIS ANSWERS THE QUESTION EITHER WAY, WHICH IS THE POINT ────────────────
 *
 * An unsupported parameter is a RESULT, not a failed run. The item can then be
 * closed as "asked and answered" instead of sitting unverified for another
 * month — the same reason `npm run triggers` reports UNKNOWN with a reason
 * rather than a proxy.
 *
 * Three probes, cheapest first, all on ONE trivially short question so the
 * comparison is about deliberation rather than about writing:
 *
 *   1. baseline           no parameter
 *   2. reasoning_effort   OpenAI's spelling, which several vendors mirror
 *   3. thinking budget    the Anthropic/Gemini shape
 *
 * Whether a parameter is ACCEPTED is not the same as whether it DOES anything:
 * an API that ignores an unknown field returns 200 and changes nothing. So each
 * accepted parameter is also measured — reasoning tokens and wall clock against
 * the baseline — because "it did not error" is the weakest possible evidence
 * and is exactly how a setting comes to be believed in without being real.
 */
import { loadEnvLocal } from "./corpus-measure.mjs";

const env = loadEnvLocal();
const KEY = env.MOONSHOT_API_KEY;
if (!KEY) {
  console.error("probe:reasoning-effort needs MOONSHOT_API_KEY — it calls the real API.");
  process.exit(2);
}

const MODEL = "kimi-k2.6";
const QUESTION = "Reply with exactly the word: ready";
const now = () => Number(process.hrtime.bigint() / 1_000_000n);

async function call(label, extra) {
  const body = {
    model: MODEL,
    messages: [{ role: "user", content: QUESTION }],
    max_tokens: 64,
    ...extra,
  };
  const t0 = now();
  const res = await fetch("https://api.moonshot.ai/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
    body: JSON.stringify(body),
  });
  const ms = now() - t0;
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  if (!res.ok) {
    return { label, ok: false, status: res.status, ms, error: (json?.error?.message ?? text).slice(0, 150) };
  }
  const u = json?.usage ?? {};
  return {
    label,
    ok: true,
    status: res.status,
    ms,
    completion: u.completion_tokens ?? null,
    // The field name differs by vendor; report whichever is present rather
    // than assuming one, and say so when none is.
    reasoning:
      u.reasoning_tokens ??
      u.completion_tokens_details?.reasoning_tokens ??
      null,
    content: String(json?.choices?.[0]?.message?.content ?? "").slice(0, 40),
  };
}

console.log("DOES MOONSHOT EXPOSE A REASONING-EFFORT CONTROL? (ROADMAP 6.16.7)");
console.log("═".repeat(78));
console.log(`  model ${MODEL} · one trivial question · measuring acceptance AND effect\n`);

const probes = [
  ["baseline (no parameter)", {}],
  ["reasoning_effort: low", { reasoning_effort: "low" }],
  ["reasoning_effort: minimal", { reasoning_effort: "minimal" }],
  ["thinking: disabled", { thinking: { type: "disabled" } }],
  ["thinking_budget: 0", { thinking_budget: 0 }],
];

const results = [];
for (const [label, extra] of probes) {
  const r = await call(label, extra);
  results.push(r);
  if (r.ok) {
    console.log(
      `  ACCEPTED  ${label.padEnd(28)} ${String(r.ms).padStart(6)}ms · completion ${r.completion} · reasoning ${r.reasoning ?? "not reported"}`
    );
  } else {
    console.log(`  REJECTED  ${label.padEnd(28)} HTTP ${r.status} — ${r.error}`);
  }
}

const baseline = results[0];
const accepted = results.slice(1).filter((r) => r.ok);

console.log("");
console.log("═".repeat(78));
if (!baseline.ok) {
  console.log("  INCONCLUSIVE — the BASELINE itself failed, so nothing here is about the parameter.");
  console.log(`  ${baseline.error}`);
  process.exitCode = 1;
} else if (accepted.length === 0) {
  console.log("  ANSWER: NO. Every reasoning-effort spelling was rejected by the API.");
  console.log("  6.16.7 can be closed as asked-and-answered rather than left unverified.");
} else {
  console.log(`  ${accepted.length} parameter(s) ACCEPTED. Acceptance is not effect — compare below.`);
  console.log(`  baseline: ${baseline.ms}ms, reasoning ${baseline.reasoning ?? "not reported"}`);
  for (const r of accepted) {
    console.log(`    ${r.label.padEnd(28)} ${r.ms}ms (${r.ms - baseline.ms >= 0 ? "+" : ""}${r.ms - baseline.ms}ms), reasoning ${r.reasoning ?? "not reported"}`);
  }
  console.log("");
  console.log("  A parameter that is accepted and changes NOTHING is the dangerous outcome:");
  console.log("  it reads as a working control. If reasoning tokens are not reported at all,");
  console.log("  this cannot distinguish the two and must say so rather than pick one.");
}
console.log("");
console.log("  ONE SHORT QUESTION IS NOT A LATENCY STUDY. This establishes whether the knob");
console.log("  EXISTS. If one is accepted and moves reasoning tokens, the next step is");
console.log("  measure-latency.mjs on the real three-question set, not this.");
