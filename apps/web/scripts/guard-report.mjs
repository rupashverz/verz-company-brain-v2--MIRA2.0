#!/usr/bin/env node
/**
 * WHAT THE INJECTION GUARD HAS ACTUALLY SEEN — the reader for 0118's column.
 *
 * `ai_conversations.guard_verdict` and the `prompt_injection` rows in
 * `access_refusals` exist because of 16.B.1. **This script is why they are
 * allowed to exist**: §13 — a column ships with the code that reads it, or it
 * is a claim nobody checks. `client.money` sat in the capability matrix for two
 * days gating nothing, and `assistant_sources` is read today by exactly one
 * thing: the admin page that renders it.
 *
 * READ-ONLY. `v2Client()` refuses a project ref that is not v2.
 *
 *   node scripts/guard-report.mjs
 *   node scripts/guard-report.mjs --days 7
 *   node scripts/guard-report.mjs --json
 *
 * ── NULL IS NOT CLEAN ───────────────────────────────────────────────────────
 *
 * The unchecked count gets its own line, always, even when it is zero. Every
 * conversation written before 0118 has a null verdict, and so does every turn
 * answered while `BRAIN_INJECTION_GUARD=off`. Folding those into "clean" would
 * report that a guard passed questions it never looked at — the same shape as
 * unrated feedback folded into neutral, as a zero-row tool result read as
 * success, and as the merge detector that reported "0 candidates" after its own
 * signal had been tidied away.
 *
 * ── THE EXPECTED READING IS ZERO, AND THAT IS THE PROBLEM WITH IT ───────────
 *
 * The pre-build measurement found no injection in any of the untrusted surfaces
 * (`scripts/guard-measure-untrusted.mjs`). So a run of this script that prints
 * nothing is the expected result and says almost nothing — it is consistent
 * both with a guard that works and with a guard that has been switched off and
 * forgotten. That is what the CONFIG line at the top is for: it prints the
 * settings row so "no flags" can be read against "the guard is on".
 */
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";

const argv = process.argv.slice(2);
const asJson = argv.includes("--json");
const days = Number(argv[argv.indexOf("--days") + 1]) || 0;

const env = loadEnvLocal();
const sb = v2Client(env);

/** The switch, read from the table the route reads. */
const { data: setting, error: settingErr } = await sb
  .from("settings")
  .select("key, value, updated_at")
  .eq("key", "BRAIN_INJECTION_GUARD")
  .maybeSingle();
if (settingErr) throw new Error(`select settings: ${settingErr.message}`);

const since = days ? new Date(Date.now() - days * 86_400_000).toISOString() : null;

// ---------------------------------------------------------------------------
// The verdicts on answered turns.
// ---------------------------------------------------------------------------
let q = sb.from("ai_conversations").select("id, created_at, guard_verdict, source, question");
if (since) q = q.gte("created_at", since);
const { data: convs, error: convErr } = await q.order("created_at", { ascending: false }).limit(5000);

if (convErr) {
  // A missing column answers with an error and a null body, which reads exactly
  // like an empty table — the trap that has cost this repo four bugs. Named
  // rather than swallowed, and distinguished from "nothing has been flagged".
  if (/guard_verdict/.test(convErr.message)) {
    console.log("0118 is not applied yet — ai_conversations.guard_verdict does not exist.");
    console.log("Nothing is wrong; there is simply nothing to report until the coordinator applies it.");
    process.exit(0);
  }
  throw new Error(`select ai_conversations: ${convErr.message}`);
}

let unchecked = 0;
let clean = 0;
const flagged = [];
const byRule = new Map();

for (const c of convs) {
  const v = c.guard_verdict;
  if (v === null || v === undefined || v === "") {
    unchecked++;
    continue;
  }
  if (v === "clean") {
    clean++;
    continue;
  }
  flagged.push(c);
  // `flagged:override_instructions,role_reassignment` or `flagged:answer/control_tokens`
  const rules = v.replace(/^flagged:/, "").split(",");
  for (const r of rules) byRule.set(r, (byRule.get(r) ?? 0) + 1);
}

// ---------------------------------------------------------------------------
// The refusals. A different table on purpose — see 0118's header.
// ---------------------------------------------------------------------------
let r = sb
  .from("access_refusals")
  .select("id, created_at, channel, identity_hint, question, detail")
  .eq("reason", "prompt_injection");
if (since) r = r.gte("created_at", since);
const { data: refusals, error: refErr } = await r.order("created_at", { ascending: false }).limit(200);
if (refErr) throw new Error(`select access_refusals: ${refErr.message}`);

const out = {
  measuredAt: new Date().toISOString(),
  windowDays: days || null,
  setting: setting ? { value: setting.value, meaning: setting.value ?? "(null → env → code default: enforce)" } : null,
  turns: { total: convs.length, unchecked, clean, flagged: flagged.length },
  byRule: [...byRule.entries()].sort((a, b) => b[1] - a[1]).map(([rule, count]) => ({ rule, count })),
  refusals: refusals.length,
};

if (asJson) {
  console.log(JSON.stringify({ ...out, flaggedTurns: flagged, refusalRows: refusals }, null, 2));
  process.exit(0);
}

console.log("=".repeat(76));
console.log(`INJECTION GUARD — ${days ? `last ${days} day(s)` : "all time"}`);
console.log("=".repeat(76));
console.log(
  `CONFIG  settings.BRAIN_INJECTION_GUARD = ${
    setting ? JSON.stringify(setting.value) : "(row missing — 0118 not applied)"
  }` + (setting && setting.value === null ? "   → falls through to env, then to the code default `enforce`" : "")
);
console.log(
  "        Read this line before reading the counts. Zero flags means nothing " +
    "unless the guard was on."
);
console.log("");
console.log(`  turns examined   ${out.turns.total}`);
console.log(`  NOT CHECKED      ${unchecked}   <- null verdict. NOT the same as clean.`);
console.log(`  clean            ${clean}`);
console.log(`  flagged          ${flagged.length}`);
console.log(`  refused          ${refusals.length}   (access_refusals, reason=prompt_injection)`);

if (byRule.size) {
  console.log("\n  by rule:");
  for (const { rule, count } of out.byRule) console.log(`    ${String(count).padStart(4)}  ${rule}`);
}

if (flagged.length) {
  console.log("\n  flagged turns (most recent first):");
  for (const c of flagged.slice(0, 20)) {
    console.log(`    ${c.created_at}  [${c.source ?? "?"}]  ${c.guard_verdict}`);
    console.log(`      ${JSON.stringify(String(c.question ?? "").replace(/\s+/g, " ").slice(0, 150))}`);
  }
}

if (refusals.length) {
  console.log("\n  refusals (most recent first):");
  for (const x of refusals.slice(0, 20)) {
    console.log(`    ${x.created_at}  [${x.channel}]  ${x.identity_hint ?? "(no identity)"}  ${x.detail ?? ""}`);
    console.log(`      ${JSON.stringify(String(x.question ?? "").replace(/\s+/g, " ").slice(0, 150))}`);
  }
}

if (!flagged.length && !refusals.length) {
  console.log(
    "\n  Nothing flagged and nothing refused. That is the EXPECTED reading — the " +
      "pre-build\n  measurement found no injection in any untrusted surface — and it is " +
      "therefore weak\n  evidence on its own. Check the CONFIG line above."
  );
}
console.log("");
