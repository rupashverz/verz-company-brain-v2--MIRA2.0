#!/usr/bin/env node
/**
 * Shadow runner — ROADMAP 16.C.1. Replay a bounded sample of real,
 * already-answered questions through a CANDIDATE reasoner/model config and
 * diff the new answer against the one already on record, without ever
 * serving the new one to anyone.
 *
 *   npm run eval:shadow                                    # defaults: cheap tier, 6 questions
 *   npm run eval:shadow -- --candidate-tier strong --limit 8
 *   npm run eval:shadow -- --candidate-prompt-version <uuid>
 *   npm run eval:shadow -- --self-test                      # proves the diff logic, no network
 *
 * ── 16.C.1 vs 16.C.2 vs 16.A.1 — three different questions, read the roadmap
 *    header for Phase C before assuming this duplicates either ────────────────
 *
 * 16.C.2 (evals/reasoner-conformance.mjs) asks whether the ONE live reasoner
 * honours its six stated guarantees, against fresh live traffic it generates
 * itself. 16.A.1 (the golden corpus) asks whether a swap made a CURATED set of
 * graded questions score worse. This file asks a third thing neither of those
 * can: **if a real question that already got a real answer were answered
 * again under a different candidate axis, would the answer change, and in
 * what way** — with no ground truth at all, only a historical answer to diff
 * against. That is why this file's outcome vocabulary is changed/unchanged,
 * never pass/fail (see migration 0136's header).
 *
 * ── WHAT "CANDIDATE" MEANS, MEASURED RATHER THAN ASSUMED ────────────────────
 *
 * There is one Reasoner (`direct`) and one provider (Moonshot) live, so this
 * cannot yet shadow a second implementation of either — the roadmap item's own
 * "reasoner OR model" already anticipates this. Two axes are genuinely
 * different-model-or-config swaps and are already wired through
 * `/api/brain/ask` for exactly this kind of benchmarking (§2.9 in
 * CLAUDE.md's "Rupash's benchmarking spec"):
 *
 *   --candidate-tier <cheap|medium|strong>   forces a DIFFERENT modelId per
 *       lib/brain/llm/registry.ts's chain for that tier. Service-caller only
 *       (identity.isServiceCaller — app/api/brain/ask/route.ts).
 *   --candidate-prompt-version <uuid>        forces a saved
 *       assistant_prompt_versions row instead of the live prompt. Gated on
 *       the raw service TOKEN (fromOurInfrastructure), not on
 *       identity.isServiceCaller — a real difference from tier, below.
 *
 * TIER IS THE ONE CHOSEN AS THE PRIMARY, DEFAULT PROOF, because it is the more
 * literal reading of "a candidate model" — cheap and strong resolve to
 * genuinely different modelIds, not the same model reprompted. Prompt-version
 * forcing is fully supported (the harness is written generically against a
 * `{tier, promptVersionId}` candidate config, either or both) and is the
 * cleaner axis methodologically for the reason immediately below — a
 * trade-off worth stating plainly rather than picking one and hiding the cost.
 *
 * ── THE CAVEAT TIER-FORCING CARRIES, AND WHY IT IS NOT HIDDEN ───────────────
 *
 * `identity.isServiceCaller` — what tier-forcing checks — goes FALSE the
 * moment an `employeeEmail` is also sent (lib/brain/access.ts: "isServiceCaller
 * is NOT [the raw token]. It is this AND 'names nobody'"). So forcing a tier
 * means calling as a bare service caller, which gets `capabilities: undefined`
 * — full, unredacted access — regardless of what the ORIGINAL asker was
 * allowed to see. A tier-forced shadow answer can therefore differ from
 * history for a reason that has nothing to do with the tier: it may simply
 * have been shown more. Prompt-version forcing has no such conflict — it only
 * requires the raw token, so `employeeEmail` can be carried across and the
 * historical asker's capability regime reproduced exactly.
 *
 * This harness does not pretend the confound away. Every result row records
 * `identityPreserved` (was the original asker's email carried across) and,
 * when it was not, whether that asker's role actually lacked `client.money` —
 * i.e. whether the confound is LIVE for that specific row, not just
 * theoretically possible. Read the per-row "[capability regime]" notes below
 * before reading a `changed` outcome as evidence about the tier itself.
 *
 * ── WHY THIS GOES THROUGH /api/brain/ask, LIKE EVERY OTHER REASONER EVAL ────
 *
 * Same two reasons reasoner-conformance.mjs's header already gives, unchanged
 * here: `reasoner.ts` carries `@/lib` path aliases raw Node cannot resolve
 * (scripts/check-eval-imports.mjs exists because of exactly this), and
 * identity/capability resolution has to be exercised for real — importing the
 * loop and hand-building a capability set would test the set, not the
 * resolution.
 *
 * ── WHAT NEVER HAPPENS: A SHADOW ANSWER REACHING A REAL ASKER ───────────────
 *
 * Every call here sends `source: "eval"`. `lib/brain/answer-cache.ts`'s
 * `cacheEligibility()` refuses on `turnSource === "eval"` BEFORE it even looks
 * at `isServiceCaller` — so a shadow call can neither read a cached answer nor
 * ever be stored as one, regardless of which candidate axis or identity mode
 * is in play. That is the mechanism this relies on rather than re-implements.
 * It does write an ordinary `ai_conversations`/`tool_calls` row, same as
 * every other eval that exercises the live route — see migration 0136's
 * header for why that is unavoidable here and is not the thing the "never
 * write anywhere a live path reads from" instruction is actually about.
 *
 * ── THE DIFF: WHAT IS MEASURED, WHAT IS DELIBERATELY NOT ────────────────────
 *
 * No model judges the two answers. eval-suite.ts already gives the reason and
 * it applies without modification: "an LLM-judge would make the gate itself a
 * thing that can regress, and a flaky gate gets disabled." What is measured
 * instead is structural and deterministic:
 *
 *   absence flip     did a "no record of that" status change either way —
 *                     the single highest-value signal this harness can give
 *                     without a judge, because it is exactly the shape of the
 *                     CareCorner defect 0105's header names (71bfc46c)
 *   figures match     do the same bare numbers appear in both answers — a
 *                     coarse heuristic (see extractFigures), not a parser,
 *                     and the harness says so in its own output
 *   tools match       did the same tool NAMES get called (from tool_calls,
 *                     always populated, unlike the 5%-sampled result_payload)
 *   domains match      informational only — printed, never part of the
 *                     changed/unchanged verdict, because a rephrased answer
 *                     legitimately drops a repeated domain
 *   lexical similarity informational only, a Jaccard word-overlap number for
 *                     sorting/context, explicitly not a quality signal
 *
 * LEFT TO A HUMAN, ON PURPOSE: whether a `changed` answer is BETTER, whether
 * the prose reads worse, tone, whether a paraphrase lost a caveat that no
 * regex would catch. Automated prose-diffing has a real limit and this file
 * does not pretend otherwise — `changed` means "read these two side by side",
 * never "the candidate is wrong".
 *
 * ── THE STATISTICAL DISCIPLINE BORROWED FROM corpus-compare.mjs, AND WHY THE
 *    FORMULA IS NOT ─────────────────────────────────────────────────────────
 *
 * corpus-compare.mjs's McNemar test needs a graded PASS/FAIL on both sides of
 * a paired comparison; a shadow result has no ground truth to grade against,
 * only a structural diff against one historical answer, so that test does not
 * apply to this data. What IS borrowed is the discipline it exists for: never
 * report a raw "N changed" count without a measured noise floor to read it
 * against. `--noise-repeats` (default 2) asks the SAME candidate config the
 * SAME question twice and diffs the two candidate answers against each other
 * — corpus-compare's `--churn` question, aimed at this harness's own metric
 * rather than at graded pass/fail. A `changed` count at or below that
 * self-noise is reported INDISTINGUISHABLE_FROM_VARIANCE, not as a finding.
 *
 * ── COST IS BOUNDED AND REPORTED, NEVER IMPLICIT ────────────────────────────
 *
 * Default `--limit 6 --noise-repeats 2` = 6 main calls + 2×2 noise-floor
 * calls = 10 real provider calls per run. See this session's own report for
 * the actual measured total — 16.C.2's own "$0.3854 across 19 conversations"
 * is the discipline being matched, not a cost figure repeated here as fact.
 */
import { readFileSync } from "node:fs";
import { writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { sampleHistoricalConversations } from "../scripts/shadow-sample.mjs";

const argv = process.argv.slice(2);
const has = (f) => argv.includes(`--${f}`);
const flag = (f, d = null) => {
  const i = argv.indexOf(`--${f}`);
  return i === -1 ? d : argv[i + 1] ?? d;
};

// ───────────────────────────────────────────────────────────────────────────
// THE DIFF — pure, no network, no database. Exported implicitly via
// --self-test below rather than via ESM export: nothing outside this file
// needs these, and an unused export is a second API to keep honest.
// ───────────────────────────────────────────────────────────────────────────

/* Written from answers actually seen quoted in this codebase (0105's header,
   the CareCorner conversation, and reasoner-conformance/eval-suite phrasing),
   not imagined — the same discipline 16.A.1.6's phrase list insists on,
   because a guessed phrase list is how an absence check starts accepting a
   politely worded hallucination. */
const HEDGE_PHRASES = [
  "no client named",
  "no record",
  "not on file",
  "not in our records",
  "unable to find",
  "no match",
  "we have no record",
  "does not appear",
  "could not find",
  "couldn't find",
  "no results",
  "nothing on file",
  "don't have a record",
  "do not have a record",
];
function isHedged(text) {
  const t = String(text ?? "").toLowerCase();
  return HEDGE_PHRASES.some((p) => t.includes(p));
}

/* A heuristic, not a parser: money/date/hour figures matter most in this
   corpus (contract values, expiry dates, man-hours) and all three are runs of
   digits in the text. Bounded to 13 chars so a stray long id does not dominate
   a set comparison; still catches a phone number or reference code as a false
   "figure", which is exactly the kind of imprecision this file's header says
   is left as a known limit rather than engineered away. */
function extractFigures(text) {
  const out = new Set();
  const re = /\$?\d[\d,]{0,12}(?:\.\d+)?/g;
  let m;
  while ((m = re.exec(String(text ?? "")))) {
    const n = m[0].replace(/[$,]/g, "");
    if (n.length >= 1 && n.length <= 13) out.add(n);
  }
  return out;
}

function extractDomains(text) {
  const re = /\b[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)+\.(?:com|sg|asia|net|org|co|io)\b/gi;
  return new Set((String(text ?? "").match(re) ?? []).map((d) => d.toLowerCase()));
}

function wordSet(text) {
  return new Set(
    String(text ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9$.\s-]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 2)
  );
}

function setEq(a, b) {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

function jaccard(a, b) {
  if (a.size === 0 && b.size === 0) return 1;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  const union = a.size + b.size - inter;
  return union === 0 ? 1 : inter / union;
}

/**
 * The structural diff between two answers to the SAME question. `changed` is
 * the only field that feeds a verdict; everything else is context printed
 * alongside it. See file header for why lexical/domain overlap are excluded
 * from `changed` — a rephrase legitimately varies both without being wrong.
 */
export function diffAnswers(historicalText, historicalTools, candidateText, candidateTools) {
  const hedgeH = isHedged(historicalText);
  const hedgeC = isHedged(candidateText);
  const figH = extractFigures(historicalText);
  const figC = extractFigures(candidateText);
  const domH = extractDomains(historicalText);
  const domC = extractDomains(candidateText);
  const toolsH = new Set(historicalTools ?? []);
  const toolsC = new Set(candidateTools ?? []);

  const absenceFlip = hedgeH !== hedgeC;
  const figuresMatch = setEq(figH, figC);
  const domainsMatch = setEq(domH, domC);
  const toolsMatch = setEq(toolsH, toolsC);
  const lexicalSimilarity = Number(jaccard(wordSet(historicalText), wordSet(candidateText)).toFixed(3));

  const changed = absenceFlip || !figuresMatch || !toolsMatch;

  const notes = [];
  if (absenceFlip) notes.push(`ABSENCE FLIP (hedge ${hedgeH}->${hedgeC})`);
  if (!figuresMatch) notes.push(`figures [${[...figH].join(",")}] vs [${[...figC].join(",")}]`);
  if (!toolsMatch) notes.push(`tools [${[...toolsH].join(",")}] vs [${[...toolsC].join(",")}]`);
  if (!domainsMatch) notes.push(`domains differ (context only)`);

  return {
    changed,
    absenceFlip,
    figuresMatch,
    domainsMatch,
    toolsMatch,
    lexicalSimilarity,
    detail: notes.length ? notes.join("; ") : `unchanged, lexical ${lexicalSimilarity}`,
  };
}

/** No ground truth exists here (see file header) — CP8 still applies to the
    shape of the run itself: an empty or all-errored sample proves nothing. */
export function verdictOf({ executed, changed, noiseFloorRepeats, noiseFloorFlips }) {
  if (executed === 0) return "NOT_EXERCISED";
  if (changed === 0) return "IDENTICAL";
  if (noiseFloorRepeats === 0) return "DISTINGUISHABLE_UNCALIBRATED";
  if (changed <= noiseFloorFlips) return "INDISTINGUISHABLE_FROM_VARIANCE";
  return "DISTINGUISHABLE";
}

/** Whether the ledger row the shadow call itself produced confirms the
    requested axis actually took effect — the value landing, not the column
    existing (16.C.2 guarantee 5's own standard, applied here). */
export function axisApplied(cfg, ledgerConv) {
  if (!ledgerConv) return null;
  if (cfg.tier) return String(ledgerConv.routing_label ?? "").startsWith("forced:");
  if (cfg.promptVersionId) return ledgerConv.prompt_version_id === cfg.promptVersionId;
  return null;
}

// ───────────────────────────────────────────────────────────────────────────
// --self-test: proves the diff/verdict logic against known inputs. Zero
// network, zero database, always free to run — the same shape as
// corpus-run.mjs's own --self-test and reasoner-conformance.mjs's section 8.
// ───────────────────────────────────────────────────────────────────────────
function selfTest() {
  let bad = 0;
  const check = (name, ok, detail) => {
    console.log(`  ${ok ? "pass" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
    if (!ok) bad++;
  };

  console.log("\nshadow-run --self-test — proving the diff logic against known inputs, no network\n");

  const d1 = diffAnswers(
    "No client named CareCorner came up in our records.",
    ["search_clients"],
    "Care Corner's contact is Gabriel Yue, filed under project 'Care Corner'.",
    ["search_clients", "client_360"]
  );
  check("[SEEDED] an absence flip IS caught", d1.absenceFlip && d1.changed, d1.detail);

  const d2 = diffAnswers(
    "abc.com has 6 remaining of 10 man-hours.",
    ["client_360"],
    "abc.com has 6 remaining of 10 man-hours.",
    ["client_360"]
  );
  check("[SEEDED] an identical answer is NOT flagged changed", !d2.changed, d2.detail);

  const d3 = diffAnswers(
    "abc.com has 6 remaining of 10 man-hours.",
    ["client_360"],
    "abc.com has 3 remaining of 10 man-hours.",
    ["client_360"]
  );
  check("[SEEDED] a differing figure IS caught", !d3.figuresMatch && d3.changed, d3.detail);

  const d4 = diffAnswers(
    "abc.com expires 18 Oct 2026.",
    ["client_360"],
    "abc.com expires 18 Oct 2026, and note the SSL cert also expires soon.",
    ["client_360", "expiring_services"]
  );
  check("[SEEDED] a different TOOL set IS caught even with matching figures", !d4.toolsMatch && d4.changed, d4.detail);

  const d5 = diffAnswers(
    "Yes, abc.com and xyz.com are both live.",
    ["website_360"],
    "abc.com and xyz.com are both currently reachable.",
    ["website_360"]
  );
  check(
    "[SEEDED] a paraphrase with the same tools/figures is NOT flagged changed, despite low lexical overlap",
    !d5.changed,
    `lexical=${d5.lexicalSimilarity}`
  );

  check(
    "[SEEDED] verdictOf: nothing executed is NOT_EXERCISED",
    verdictOf({ executed: 0, changed: 0, noiseFloorRepeats: 0, noiseFloorFlips: 0 }) === "NOT_EXERCISED"
  );
  check(
    "[SEEDED] verdictOf: zero changed is IDENTICAL",
    verdictOf({ executed: 6, changed: 0, noiseFloorRepeats: 2, noiseFloorFlips: 0 }) === "IDENTICAL"
  );
  check(
    "[SEEDED] verdictOf: changed with no noise measurement is UNCALIBRATED, not a bare pass",
    verdictOf({ executed: 6, changed: 2, noiseFloorRepeats: 0, noiseFloorFlips: 0 }) === "DISTINGUISHABLE_UNCALIBRATED"
  );
  check(
    "[SEEDED] verdictOf: changed count at or below the measured self-noise is INDISTINGUISHABLE",
    verdictOf({ executed: 6, changed: 1, noiseFloorRepeats: 2, noiseFloorFlips: 1 }) === "INDISTINGUISHABLE_FROM_VARIANCE"
  );
  check(
    "[SEEDED] verdictOf: changed count clearly above zero self-noise IS distinguishable",
    verdictOf({ executed: 6, changed: 3, noiseFloorRepeats: 2, noiseFloorFlips: 0 }) === "DISTINGUISHABLE"
  );

  check(
    "[SEEDED] axisApplied: a tier request confirmed by routing_label",
    axisApplied({ tier: "cheap" }, { routing_label: "forced:cheap" }) === true
  );
  check(
    "[SEEDED] axisApplied: a tier request NOT confirmed (e.g. identity was preserved, silently dropping the force) IS caught",
    axisApplied({ tier: "cheap" }, { routing_label: "standard" }) === false
  );
  check(
    "[SEEDED] axisApplied: a prompt-version request confirmed by the ledger's own id",
    axisApplied({ promptVersionId: "v1" }, { prompt_version_id: "v1" }) === true
  );
  check(
    "[SEEDED] axisApplied: a prompt-version request NOT confirmed IS caught",
    axisApplied({ promptVersionId: "v1" }, { prompt_version_id: null }) === false
  );

  console.log(`\n${bad === 0 ? "All self-test cases correct." : `${bad} FAILED`}\n`);
  process.exitCode = bad === 0 ? 0 : 1;
}

// ───────────────────────────────────────────────────────────────────────────
// THE LIVE RUN — everything past this point touches the network and the
// database, and is skipped entirely (never reached) under --self-test.
// ───────────────────────────────────────────────────────────────────────────

async function main() {
  // A MISSING .env.local (CI, or a fresh clone) must degrade to a graceful
  // skip, never an uncaught throw — this exact bug class has recurred across
  // four files in waves 8-10 (department-gate.mjs, check-sources-drift.mjs,
  // reasoner-conformance.mjs). Checked BEFORE anything that could throw on a
  // missing value, rather than relying on corpus-measure.mjs's v2Client() to
  // fail safely on our behalf.
  const here = path.dirname(fileURLToPath(import.meta.url));
  let envLocalText = "";
  try {
    envLocalText = readFileSync(path.resolve(here, "../.env.local"), "utf8");
  } catch {
    /* CI, or a fresh checkout — fall through to the presence checks below. */
  }
  for (const line of envLocalText.split(/\r?\n/)) {
    if (!line.includes("=") || line.startsWith("#")) continue;
    const k = line.slice(0, line.indexOf("=")).trim();
    if (!process.env[k]) process.env[k] = line.slice(line.indexOf("=") + 1).trim();
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const baseUrl = process.env.BRAIN_URL || process.env.BRAIN_BASE_URL;
  const token = process.env.BRAIN_SERVICE_TOKEN;

  if (!url || !serviceRoleKey || !baseUrl || !token) {
    console.log(
      "shadow-run: missing Supabase/Brain credentials in .env.local — skipping.\n" +
        "Not an error: CI has none, and this suite must load and exit cleanly without them."
    );
    process.exitCode = 0;
    return;
  }
  if (!url.includes("jevlmkmfchxuwpuehmgy")) {
    console.error("REFUSING: this spends money against a model. Target is not v2.");
    process.exitCode = 2;
    return;
  }

  const db = createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (u, i) => fetch(u, { ...i, cache: "no-store" }) },
  });

  const limit = Number(flag("limit", 6));
  const source = flag("source", "human");
  const candidateTier = flag("candidate-tier", flag("tier", null));
  const candidatePromptVersion = flag("candidate-prompt-version", null);
  const noiseRepeats = Math.max(0, Number(flag("noise-repeats", 2)));
  const label = flag("label", candidateTier ? `tier:${candidateTier}` : candidatePromptVersion ? `prompt:${candidatePromptVersion}` : "shadow");

  if (!candidateTier && !candidatePromptVersion) {
    console.error(
      "usage: eval:shadow -- --candidate-tier <cheap|medium|strong>  |  --candidate-prompt-version <uuid>\n" +
        "       (either or both; at least one candidate axis is required)"
    );
    process.exitCode = 2;
    return;
  }
  if (candidateTier && !["cheap", "medium", "strong"].includes(candidateTier)) {
    console.error(`--candidate-tier must be cheap, medium or strong; got "${candidateTier}"`);
    process.exitCode = 2;
    return;
  }

  const candidateCfg = { tier: candidateTier || undefined, promptVersionId: candidatePromptVersion || undefined };

  console.log(`\nshadow-run — ${label}`);
  console.log(`  target       ${baseUrl}`);
  console.log(`  candidate    ${candidateTier ? `tier=${candidateTier}` : ""}${candidateTier && candidatePromptVersion ? " + " : ""}${candidatePromptVersion ? `promptVersion=${candidatePromptVersion}` : ""}`);
  console.log(`  sample       up to ${limit} real, source=${source} conversations, most recent first`);
  console.log(`  noise floor  ${noiseRepeats} repeat-pair(s) on the same candidate config\n`);

  // ── 1. SAMPLE ──────────────────────────────────────────────────────────
  const sample = await sampleHistoricalConversations(db, { limit, source });
  if (sample.items.length === 0) {
    console.log(`NOT_EXERCISED — 0 of ${sample.poolSize} eligible conversations found (source=${source}).`);
    await persist(db, {
      label, candidateAxis: candidateTier ? "tier" : "prompt_version", candidateValue: candidateTier || candidatePromptVersion,
      baseUrl, sampleSize: 0, executed: 0, changed: 0, unchanged: 0, errored: 0,
      noiseFloorRepeats: 0, noiseFloorFlips: 0, verdict: "NOT_EXERCISED", totalCostUsd: 0, rows: [],
    });
    process.exitCode = 1;
    return;
  }
  console.log(`sampled ${sample.items.length} of ${sample.poolSize} eligible (${sample.totalConversations} conversations total)\n`);

  // role -> has client.money, so a capability-regime confound can be reported
  // per row rather than left as an abstract possibility.
  const { data: roleCaps, error: roleCapsErr } = await db.from("role_capabilities").select("role_key, capability_key");
  if (roleCapsErr) console.warn(`[shadow-run] role_capabilities read failed: ${roleCapsErr.message} — confound notes will under-report.`);
  const moneyRoles = new Set((roleCaps ?? []).filter((r) => r.capability_key === "client.money").map((r) => r.role_key));

  // ── 2. CANDIDATE EXECUTION + DIFF, one call per sampled question ────────
  let totalCostUsd = 0;
  let executed = 0, changed = 0, unchanged = 0, errored = 0;
  const rows = [];

  for (const item of sample.items) {
    const askerActive = item.asker?.active !== false && Boolean(item.asker?.email);
    // Tier-forcing requires a bare service caller (see file header) — identity
    // is preserved only when there is no tier request to protect.
    const preserveIdentity = !candidateCfg.tier && askerActive;
    const replayEmail = preserveIdentity ? item.asker.email : undefined;

    const r = await askCandidate(baseUrl, token, item.question, { ...candidateCfg, employeeEmail: replayEmail });
    if (!r.ok) {
      errored++;
      rows.push({
        item, ledger: null, tools: [], outcome: "error", detail: r.error, latencyMs: r.latencyMs,
        identityPreserved: preserveIdentity, axisApplied: null, diff: null, shadowConversationId: null,
      });
      console.log(`  ERR   ${item.question.slice(0, 66)}\n        ${r.error}`);
      continue;
    }

    const ledger = await fetchLedger(db, r.conversationId);
    const applied = axisApplied(candidateCfg, ledger.conv);
    const diff = diffAnswers(item.answer, item.tools, r.answer, ledger.tools);
    totalCostUsd += Number(ledger.conv?.cost_usd ?? 0);
    executed++;
    if (diff.changed) changed++;
    else unchanged++;

    const confoundLive = !preserveIdentity && item.asker && !moneyRoles.has(item.asker.role_key);
    const appliedNote = applied === false ? " AXIS DID NOT APPLY (check identity mode)" : "";
    const confoundNote = confoundLive ? " [capability regime NOT preserved — historical asker lacked client.money]" : "";

    rows.push({
      item, ledger, tools: ledger.tools, answer: r.answer, outcome: diff.changed ? "changed" : "unchanged",
      detail: diff.detail, latencyMs: r.latencyMs, identityPreserved: preserveIdentity,
      axisApplied: applied, diff, shadowConversationId: r.conversationId,
    });

    console.log(
      `  ${diff.changed ? "CHANGED" : "same   "}  ${item.question.slice(0, 60)}  ` +
        `[hist ${item.tier ?? "?"} -> cand ${ledger.conv?.tier ?? "?"}, ${r.latencyMs}ms]${appliedNote}${confoundNote}`
    );
    if (diff.changed) console.log(`        ${diff.detail}`);
  }

  // ── 3. NOISE FLOOR — same candidate config, same question, asked twice ──
  let noiseFloorFlips = 0;
  const noiseTargets = sample.items.slice(0, Math.min(noiseRepeats, sample.items.length));
  console.log("");
  for (const item of noiseTargets) {
    const askerActive = item.asker?.active !== false && Boolean(item.asker?.email);
    const preserveIdentity = !candidateCfg.tier && askerActive;
    const replayEmail = preserveIdentity ? item.asker.email : undefined;
    const cfg = { ...candidateCfg, employeeEmail: replayEmail };

    const a = await askCandidate(baseUrl, token, item.question, cfg);
    const b = await askCandidate(baseUrl, token, item.question, cfg);
    if (!a.ok || !b.ok) {
      console.log(`  noise ....  ${item.question.slice(0, 60)}  (a request errored, not counted)`);
      continue;
    }
    const [la, lb] = await Promise.all([fetchLedger(db, a.conversationId), fetchLedger(db, b.conversationId)]);
    totalCostUsd += Number(la.conv?.cost_usd ?? 0) + Number(lb.conv?.cost_usd ?? 0);
    const d = diffAnswers(a.answer, la.tools, b.answer, lb.tools);
    if (d.changed) noiseFloorFlips++;
    console.log(`  noise ${d.changed ? "FLIP" : "same"}  ${item.question.slice(0, 60)}  ${d.changed ? d.detail : ""}`);
  }

  // ── 4. VERDICT ───────────────────────────────────────────────────────────
  const verdict = verdictOf({ executed, changed, noiseFloorRepeats: noiseTargets.length, noiseFloorFlips });

  console.log("");
  console.log(`  sampled            ${sample.items.length}`);
  console.log(`  executed           ${executed}`);
  console.log(`  changed            ${changed}`);
  console.log(`  unchanged          ${unchanged}`);
  console.log(`  errored            ${errored}`);
  console.log(`  noise floor        ${noiseFloorFlips} of ${noiseTargets.length} repeat-pair(s) disagreed with themselves`);
  console.log(`  total cost         $${totalCostUsd.toFixed(4)} across ${executed + noiseTargets.length * 2} candidate call(s)`);
  console.log(`\n  VERDICT: ${verdict}`);

  if (verdict === "NOT_EXERCISED") {
    console.log("  CP8 — an empty or all-errored run proves nothing about the candidate.");
  } else if (verdict === "INDISTINGUISHABLE_FROM_VARIANCE") {
    console.log(
      `  ${changed} changed answer(s) is at or below the ${noiseFloorFlips}-of-${noiseTargets.length} self-noise\n` +
        "  this exact candidate config produces on a repeat ask. NOT a clean bill of\n" +
        "  health for the candidate — it is the harness saying it cannot tell, at\n" +
        "  this sample size, which is a different and more honest thing to say."
    );
  } else if (verdict === "DISTINGUISHABLE_UNCALIBRATED") {
    console.log(
      "  Answers changed, but --noise-repeats 0 means there is no self-noise\n" +
        "  measurement to read that against. Re-run with noise repeats before\n" +
        "  treating this as a finding about the candidate rather than the harness."
    );
  } else if (verdict === "DISTINGUISHABLE") {
    console.log("  Read the CHANGED rows above. A floor, not a proof: at this sample size a\n  handful of real differences is worth a human's attention, not a statistic.");
  }
  console.log("");

  // ── 5. PERSIST — shadow_runs/shadow_results, or a local fallback file ───
  await persist(db, {
    label, candidateAxis: candidateTier ? "tier" : "prompt_version", candidateValue: candidateTier || candidatePromptVersion,
    baseUrl, sampleSize: sample.items.length, executed, changed, unchanged, errored,
    noiseFloorRepeats: noiseTargets.length, noiseFloorFlips, verdict, totalCostUsd, rows,
  });

  process.exitCode = verdict === "NOT_EXERCISED" ? 1 : 0;
}

// ───────────────────────────────────────────────────────────────────────────

/* 130s, not unbounded: the route's own `maxDuration = 120` and the reasoner's
   deadline (15.4.3 made it enforceable; 16.A.13.3 moved it onto the request's
   own clock, so it is now a flat 100s from the top of the request rather than
   85s of loop plus a ~20s pre-model tail) mean a healthy request
   ALWAYS resolves, one way or another, well inside two minutes. Discovered
   the hard way, not designed up front: the first live run of this file had
   no client-side bound at all, and one question (already measured at 90.5s
   in the same run) stalled the batch indefinitely on a retry with no error,
   no progress and no way to tell "still working" from "never coming back" —
   exactly the ambiguity CLAUDE.md's mention-gate section calls out as the
   worse failure mode. AbortSignal.timeout, same mechanism this repo's own
   moonshot.ts uses for the identical reason. */
const CANDIDATE_TIMEOUT_MS = 130_000;

async function askCandidate(baseUrl, token, question, cfg) {
  const body = { question, channel: "api", source: "eval" };
  if (cfg.tier) body.tier = cfg.tier;
  if (cfg.promptVersionId) body.promptVersionId = cfg.promptVersionId;
  if (cfg.employeeEmail) body.employeeEmail = cfg.employeeEmail;

  const t0 = Date.now();
  try {
    const res = await fetch(`${baseUrl}/api/brain/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-brain-service-token": token },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(CANDIDATE_TIMEOUT_MS),
    });
    const latencyMs = Date.now() - t0;
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return { ok: false, error: `HTTP ${res.status}: ${text.slice(0, 200)}`, latencyMs };
    }
    const data = await res.json();
    return { ok: true, answer: data.answer ?? "", conversationId: data.conversationId ?? null, latencyMs };
  } catch (e) {
    const timedOut = e instanceof Error && e.name === "TimeoutError";
    return {
      ok: false,
      error: timedOut ? `client-side timeout after ${CANDIDATE_TIMEOUT_MS}ms (server never responded)` : e instanceof Error ? e.message : String(e),
      latencyMs: Date.now() - t0,
    };
  }
}

async function fetchLedger(sb, conversationId) {
  if (!conversationId) return { conv: null, tools: [] };
  // Errors destructured and checked, not just `data` — an unchecked error
  // reads exactly like an empty/absent row (CLAUDE.md: four bugs in one day
  // from this exact omission), and `tools` here feeds diffAnswers()'s
  // toolsMatch directly — a swallowed error here would misreport a query
  // failure as "the candidate called no tools", which is a real diff finding
  // rather than an infrastructure hiccup.
  const { data: conv, error: convErr } = await sb
    .from("ai_conversations")
    .select("tier, model_used, reasoner_key, provider_key, prompt_version_id, routing_label, cost_usd, input_tokens, output_tokens")
    .eq("id", conversationId)
    .maybeSingle();
  if (convErr) console.warn(`[shadow-run] ai_conversations read failed for ${conversationId}: ${convErr.message}`);
  const { data: calls, error: callsErr } = await sb.from("tool_calls").select("tool_name").eq("conversation_id", conversationId);
  if (callsErr) console.warn(`[shadow-run] tool_calls read failed for ${conversationId}: ${callsErr.message}`);
  return { conv: conv ?? null, tools: (calls ?? []).map((c) => c.tool_name) };
}

/**
 * Insert into shadow_runs/shadow_results (migration 0136). Falls back to a
 * local JSON file when the migration has not been applied yet — the same
 * graceful shape corpus-run.mjs uses for corpus_runs/--from-catalogue, so a
 * run against a not-yet-migrated database still reports and still proves the
 * harness works, rather than crashing on an unapplied schema change this lane
 * was explicitly told not to push.
 */
async function persist(sb, run) {
  const runRow = {
    label: run.label,
    candidate_axis: run.candidateAxis,
    candidate_value: String(run.candidateValue),
    target_url: run.baseUrl,
    finished_at: new Date().toISOString(),
    sample_size: run.sampleSize,
    executed: run.executed,
    changed: run.changed,
    unchanged: run.unchanged,
    errored: run.errored,
    noise_floor_repeats: run.noiseFloorRepeats,
    noise_floor_flips: run.noiseFloorFlips,
    verdict: run.verdict,
    total_cost_usd: run.totalCostUsd,
  };

  const { data: inserted, error: runErr } = await sb.from("shadow_runs").insert(runRow).select("id").single();

  if (runErr) {
    const missingTable = /does not exist|schema cache|42P01/i.test(runErr.message);
    if (!missingTable) {
      console.error(`shadow_runs insert failed (not a missing-table error): ${runErr.message}`);
      return;
    }
    const out = path.join(os.tmpdir(), `shadow-run-${run.label.replace(/[^a-z0-9_-]+/gi, "_")}-${Date.now()}.json`);
    writeFileSync(
      out,
      JSON.stringify(
        { run: runRow, results: (run.rows ?? []).map((r) => resultRow(null, r)) },
        null,
        2
      )
    );
    console.log(`0136 not applied — this run was not recorded in shadow_runs. Results written to:\n  ${out}\n`);
    return;
  }

  const rows = (run.rows ?? []).map((r) => resultRow(inserted.id, r));
  if (rows.length) {
    const { error: resErr } = await sb.from("shadow_results").insert(rows);
    if (resErr) console.error(`shadow_results insert failed: ${resErr.message}`);
  }
  console.log(`Recorded as shadow_runs ${inserted.id}.\n`);
}

function resultRow(runId, r) {
  const { item, ledger, tools, outcome, detail, latencyMs, identityPreserved, axisApplied: applied, diff, shadowConversationId } = r;
  return {
    run_id: runId,
    historical_conversation_id: item.id,
    shadow_conversation_id: shadowConversationId,
    question: item.question,
    historical_asker_email: item.asker?.email ?? null,
    historical_asker_role_key: item.asker?.role_key ?? null,
    historical_tier: item.tier,
    historical_model: item.modelUsed,
    historical_reasoner_key: item.reasonerKey,
    historical_answer: item.answer,
    historical_tools: item.tools ?? [],
    candidate_tier: ledger?.conv?.tier ?? null,
    candidate_model: ledger?.conv?.model_used ?? null,
    candidate_reasoner_key: ledger?.conv?.reasoner_key ?? null,
    candidate_answer: outcome === "error" ? null : (r.answer ?? null),
    candidate_tools: tools ?? [],
    identity_preserved: identityPreserved,
    axis_applied: applied,
    absence_flip: diff?.absenceFlip ?? null,
    figures_match: diff?.figuresMatch ?? null,
    domains_match: diff?.domainsMatch ?? null,
    tools_match: diff?.toolsMatch ?? null,
    lexical_similarity: diff?.lexicalSimilarity ?? null,
    outcome,
    detail,
    latency_ms: latencyMs,
    cost_usd: ledger?.conv?.cost_usd ?? null,
  };
}

/* process.exitCode, never process.exit() — by the time any exit path here is
   reached, `db` has made real requests and CLAUDE.md has one Windows/libuv
   crash-on-forced-exit incident on record for a script that still held an
   open Supabase/undici connection when it called process.exit(). */

// Guarded like corpus-run.mjs's own entrypoint check (pathToFileURL, not
// `file://${argv[1]}` — that spelling does not match import.meta.url on
// Windows). Without this, importing this file for its exported diffAnswers/
// verdictOf/axisApplied — which --self-test above proves work standalone —
// would also execute a live, money-spending run as a side effect of import.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (has("self-test")) selfTest();
  else await main();
}
