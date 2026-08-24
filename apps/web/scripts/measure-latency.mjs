#!/usr/bin/env node
/**
 * Time the same questions against the live API, so a latency change can be
 * shown rather than argued about.
 *
 *   node scripts/measure-latency.mjs            # 3 questions, one pass
 *   node scripts/measure-latency.mjs --label off
 *
 * Written for the 2026-08-17 routing decision. The claim being tested was
 * ARITHMETIC, not a measurement: median total 29.4s minus 1.3s of tool time,
 * divided by four model calls, put the complexity classifier at roughly 7s per
 * question. That is a reasonable inference and a bad thing to rebuild a system
 * on, so it gets measured before and after.
 *
 * The questions are deliberately the SIMPLE shape — a single client lookup —
 * because that is the only shape where routing changes anything. Timing a hard
 * question would compare two paths that were always identical.
 */
import { readFileSync } from "node:fs";

const env = { ...process.env };
try {
  for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !env[m[1]]) env[m[1]] = m[2].trim();
  }
} catch {
  /* CI */
}

const BASE = env.BRAIN_URL || "https://verz-company-brain.vercel.app";
const labelIdx = process.argv.indexOf("--label");
const LABEL = labelIdx !== -1 ? process.argv[labelIdx + 1] : "run";

const QUESTIONS = [
  "Who is our contact at Tan Wei Auto's?",
  "Contact person of pactrims.org?",
  "When does beautylanguage.com expire?",
  // 16.A.7 — added to measure the pre-emptive first lookup. Deliberately
  // domain-shaped: measured against 400 real search_clients/find_client
  // tool_calls rows (see evals/prefetch.mjs and lib/brain/prefetch-candidates.ts's
  // headers), the model's own query equalled the raw question 0/398 times and
  // was a strict SUBSTRING of it 94.7% of the time — so a prefetch fired on
  // the raw question can only ever land for the minority shape where a
  // domain/email token is mechanically extractable from the sentence. The
  // first three questions above are a real, useful SPLIT sample for this: two
  // are domain-named (pactrims.org, beautylanguage.com — where a prefetch hit
  // is possible) and one is a bare company name (Tan Wei Auto — where it
  // structurally cannot be, and this file reports both, not a pooled average
  // that would hide which is which).
  "What is the domain expiry for kumon.com.sg?",
];

const results = [];
for (const q of QUESTIONS) {
  const t0 = Date.now();
  let model = "?";
  let cost = 0;
  try {
    const res = await fetch(`${BASE}/api/brain/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-brain-service-token": env.BRAIN_SERVICE_TOKEN },
      body: JSON.stringify({ question: q, channel: "api", source: "eval" }),
    });
    const j = await res.json();
    model = j.model_used ?? j.model ?? "?";
    cost = j.cost_usd ?? 0;
  } catch (err) {
    model = `ERROR ${String(err).slice(0, 40)}`;
  }
  const ms = Date.now() - t0;
  results.push({ ms, model, cost });
  console.log(`  ${String(ms).padStart(6)}ms  ${String(model).padEnd(12)} $${cost.toFixed(4)}  "${q.slice(0, 38)}"`);
}

const times = results.map((r) => r.ms).sort((a, b) => a - b);
const totalCost = results.reduce((a, b) => a + b.cost, 0);
console.log(
  `\n[${LABEL}] median ${times[Math.floor(times.length / 2)]}ms · ` +
    `mean ${Math.round(times.reduce((a, b) => a + b, 0) / times.length)}ms · ` +
    `total cost $${totalCost.toFixed(4)}`
);
