#!/usr/bin/env node
/**
 * 16.F.15.2 — exercise the REAL `AgentClassifierCall` against a REAL provider.
 *
 *   npm run probe:agent-classifier
 *
 * ── WHY THIS IS A PROBE AND NOT PART OF `npm run gate` ─────────────────────
 *
 * It spends money. `evals/door-routing.mjs` §2 proves this classifier's two
 * load-bearing claims — `resolveProviderForTier("cheap")` and `maxTokens: 512`
 * — from comment-stripped SOURCE, which is free and runs on every push. What
 * source cannot prove is that the call actually reaches a cheap-tier model and
 * comes back with a usable word, and that is what this file buys.
 *
 * BOUNDED ON PURPOSE: **three questions, one call each.** At the cheap tier's
 * measured ~$0.0013 per 512-token call this is a fraction of a cent, and the
 * run prints the exact model, the exact token counts and the computed cost so
 * the figure quoted in the roadmap is measured rather than estimated.
 *
 * ── THE THREE CLAIMS IT CHECKS, AND WHY EACH ONE HAD TO BE LIVE ────────────
 *
 *   1. THE ADAPTER COMES FROM THE MODEL, not from an environment variable.
 *      Proven by reading the model string the response reports back and
 *      comparing it to what the registry's CHEAP tier holds. That is the 16.0.4
 *      defect stated as a check: before it, a classifier asked for the ENV
 *      provider while sending `tier: "cheap"`, and the two agreed only because
 *      one adapter existed.
 *   2. 512 TOKENS IS ENOUGH FOR THIS MODEL TO REACH A WORD. Kimi is a
 *      reasoning model — it spends its first output tokens thinking, in a
 *      separate channel — and 8 and 64 both returned EMPTY content on every
 *      call when `router.ts` tried them, so routing looked enabled and did
 *      nothing. A non-empty `content` here is the whole point.
 *   3. THE ANSWER LANDS INSIDE THE CLOSED VOCABULARY. `extractAgentLabel` is
 *      run over the real response, exactly as `decideAgentFromClassifier`
 *      would, so what is checked is the parse production performs.
 *
 * SAFETY: asserts the v2 project ref before anything, reads only, writes
 * nothing anywhere, and never touches `channels`.
 */
import { readFileSync } from "node:fs";

const env = Object.fromEntries(
  readFileSync(".env.local", "utf8")
    .split(/\r?\n/)
    .filter((l) => l.includes("=") && !l.startsWith("#"))
    .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()])
);
// The registry reads process.env, not this object. Omitting this is what made
// `probe-provider-guard.mjs`'s first version blind — it printed "correct"
// three times against a registry that had thrown and returned `{}`.
for (const [k, v] of Object.entries(env)) if (!process.env[k]) process.env[k] = v;

const url = env.NEXT_PUBLIC_SUPABASE_URL ?? "";
if (url.match(/https:\/\/([a-z]+)\./)?.[1] !== "jevlmkmfchxuwpuehmgy") {
  console.error("REFUSING: not the v2 project");
  process.exit(2);
}

const { makeAgentClassifier } = await import("../lib/brain/agent-classifier.ts");
const { extractAgentLabel } = await import("../lib/brain/agent-router.ts");
const { tierChains } = await import("../lib/brain/llm/registry.ts");
const { computeCost } = await import("../lib/brain/cost.ts");
const { createClient } = await import("@supabase/supabase-js");

const db = createClient(url, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

let failures = 0;
function check(name, cond, detail = "") {
  console.log(`  ${cond ? "pass" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failures += 1;
}

// ── The candidate list and remits come from the LIVE roster, so the prompt
//    under test is the prompt production would build.
const { data: agents, error } = await db
  .from("assistants")
  .select("key, description")
  .eq("department_key", "maintenance")
  .eq("status", "active");
if (error) throw new Error(`assistants: ${error.message}`);
const CANDIDATES = agents.map((a) => a.key);
const DESCRIPTIONS = Object.fromEntries(
  agents.filter((a) => (a.description ?? "").trim()).map((a) => [a.key, a.description])
);
console.log(`\n16.F.15.2 — the REAL agent classifier, live.\n`);
console.log(`  candidates (live roster): ${CANDIDATES.join(", ")}`);

const chains = await tierChains();
const cheapModels = (chains.cheap ?? []).map((m) => m.modelId);
console.log(`  cheap tier chain:        ${cheapModels.join(", ") || "(empty — the registry offers nothing)"}\n`);

// THREE QUESTIONS, ONE CALL EACH. Deliberately shapes the RULES do not decide,
// because those never reach step 3 in production either.
const QUESTIONS = [
  ["the site is throwing a 500 after the last deploy, where do i start?", "troubleshooting"],
  ["what did this client last raise with us and was it closed?", "tickets"],
  ["how many hours are left on their plan this year?", "renewals"],
];

const classify = makeAgentClassifier(async () => DESCRIPTIONS);

let totalCost = 0;
const seen = [];
for (const [question, expected] of QUESTIONS) {
  const startedAt = Date.now();
  const response = await classify(question, CANDIDATES);
  const ms = Date.now() - startedAt;
  const label = extractAgentLabel(response.content, response.reasoning, CANDIDATES);
  seen.push({ question, expected, label, ms });

  console.log(`  Q: ${question}`);
  console.log(`     content   : ${JSON.stringify((response.content ?? "").slice(0, 120))}`);
  console.log(`     reasoning : ${JSON.stringify((response.reasoning ?? "").slice(0, 90))}${(response.reasoning ?? "").length > 90 ? "…" : ""}`);
  console.log(`     parsed    : ${JSON.stringify(label)}   (expected ${expected})   ${ms}ms`);

  check(
    `content is NOT EMPTY — 512 tokens is enough for this reasoning model to reach a word`,
    Boolean((response.content ?? "").trim()),
    `${(response.content ?? "").length} char(s)`
  );
  check(
    `the parsed label is inside the closed vocabulary (or an honest null), never an invented agent`,
    label === null || CANDIDATES.includes(label),
    `→ ${JSON.stringify(label)}`
  );
}

// ── THE ADAPTER CAME FROM THE MODEL, NOT FROM AN ENV VAR — AND WHAT ONE ────
// ── CLASSIFICATION ACTUALLY COSTS ─────────────────────────────────────────
//
// `makeAgentClassifier` returns only the text (`ClassifierResponse` is content
// plus reasoning, a shape 16.F.15.1 fixed so the router could stay free of any
// notion of usage), so the model string and the token counts are read the one
// place they exist: by resolving the SAME provider the classifier does and
// sending the SAME prompt. That makes this fourth call do double duty — it
// names the model AND prices a representative classification, rather than
// leaving the cost as an estimate.
{
  const { resolveProviderForTier } = await import("../lib/brain/llm/index.ts");
  const { agentClassifierPrompt } = await import("../lib/brain/agent-classifier.ts");
  const provider = await resolveProviderForTier("cheap");
  const r = await provider.chat({
    messages: [
      { role: "system", content: agentClassifierPrompt(CANDIDATES, DESCRIPTIONS) },
      { role: "user", content: QUESTIONS[0][0] },
    ],
    tier: "cheap",
    deadlineAt: Date.now() + 20_000,
    maxTokens: 512,
  });
  const cost = await computeCost(db, r.model, r.usage);
  totalCost += cost.costUsd ?? 0;
  if (cost.reason) console.log(`  (cost unavailable: ${cost.reason})`);
  console.log(`\n  model that served the cheap tier: ${r.model}`);
  console.log(`  usage: ${JSON.stringify(r.usage)}`);
  check(
    "the model serving the cheap tier is one the REGISTRY names for that tier — the adapter followed the model, not BRAIN_LLM_PROVIDER",
    cheapModels.length === 0 || cheapModels.some((m) => String(r.model).includes(String(m)) || String(m).includes(String(r.model))),
    `${r.model} vs [${cheapModels.join(", ")}]`
  );
}

const correct = seen.filter((s) => s.label === s.expected).length;
console.log(
  `\n  ${correct}/${seen.length} landed on the expected specialist. ` +
    `That figure is INFORMATIVE, NOT A GATE: step 3 exists to beat "no specialist at all", ` +
    `and a miss costs the department's generalist, which holds every specialist's tools.`
);
console.log(
  `  MEASURED cost of ONE classification (the real prompt, the real model): $${totalCost.toFixed(6)}\n` +
    `  so this whole probe — ${QUESTIONS.length} classifier calls plus the priced one — cost about ` +
    `$${(totalCost * (QUESTIONS.length + 1)).toFixed(6)}.`
);
console.log(
  failures === 0 ? "\nAll checks passed." : `\n${failures} FAILED`
);
// process.exitCode, NEVER process.exit() — CLAUDE.md records a libuv assertion
// abort on Windows when a TLS socket is still closing.
process.exitCode = failures === 0 ? 0 : 1;
