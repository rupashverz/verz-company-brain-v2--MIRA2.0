#!/usr/bin/env node
/**
 * Read the tool-call traces recorded by migration 0049.
 *
 * `ai_conversations` has always said where an answer landed. `tool_calls` says
 * how it got there, and this is the CLI over it. Three modes, matching the
 * three questions that actually get asked:
 *
 *   node scripts/trace-report.mjs                     -- tool health, last 7 days
 *   node scripts/trace-report.mjs --days 30
 *   node scripts/trace-report.mjs --conversation <id> -- what happened on one question
 *   node scripts/trace-report.mjs --ask "<question>"  -- ask production, then show its trace
 *
 * The aggregate view is the one that changes decisions. A single bad answer is
 * an anecdote; "search_clients returns NOTHING on 12% of questions" is a
 * sentence you can act on, and it is invisible from the answers alone because
 * a tool that fails and a tool that legitimately finds nothing produce the
 * same shrug at the end.
 *
 * `--ask` hits the DEPLOYED endpoint, deliberately, not a local
 * reimplementation — the same discipline as evals/search-combinations.mjs.
 * A check that re-derives the behaviour it is checking passes even when
 * production is broken.
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";

// Same loader as every other script here — no dotenv dependency, and CI
// (which has the vars in the environment already) falls through the catch.
function loadEnvLocal() {
  const env = { ...process.env };
  try {
    for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m && !env[m[1]]) env[m[1]] = m[2].trim();
    }
  } catch {
    /* CI */
  }
  return env;
}
const env = loadEnvLocal();

const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? null : argv[i + 1] ?? "";
};

const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
  global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
});

const API_BASE = env.BRAIN_API_BASE_URL ?? "https://verz-company-brain.vercel.app";

/** Percentile without pulling in a stats dependency. Sorted input assumed. */
function pct(sorted, p) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[i];
}

async function printTrace(conversationId) {
  const { data: rows, error } = await supabase
    .from("tool_calls")
    .select("seq, round, tool_name, arguments, ok, result_summary, result_rows, error, duration_ms")
    .eq("conversation_id", conversationId)
    .order("seq");
  if (error) throw error;

  // The conversation may legitimately not exist: a reasoner that threw wrote a
  // trace and no conversation row, which is exactly the case worth seeing.
  const { data: convo } = await supabase
    .from("ai_conversations")
    .select("question, answer, model_used, latency_ms, cost_usd, created_at")
    .eq("id", conversationId)
    .maybeSingle();

  console.log(`\nconversation ${conversationId}`);
  if (convo) {
    console.log(`  asked   ${convo.created_at}`);
    console.log(`  Q       ${convo.question}`);
    console.log(`  model   ${convo.model_used}  ${convo.latency_ms}ms  $${convo.cost_usd ?? "?"}`);
    console.log(`  A       ${(convo.answer ?? "").replace(/\s+/g, " ").slice(0, 300)}`);
  } else {
    console.log(`  NO CONVERSATION ROW — the answer failed before it could be logged.`);
  }

  if (!rows?.length) {
    console.log(`  (no tool calls — answered from the model alone, or from the static introduction)`);
    return;
  }
  console.log(`\n  path (${rows.length} tool call${rows.length === 1 ? "" : "s"}):`);
  for (const r of rows) {
    const args = JSON.stringify(r.arguments ?? {});
    const mark = !r.ok ? "✗" : r.result_rows === 0 ? "∅" : "✓";
    console.log(
      `   ${mark} #${r.seq} round ${r.round}  ${r.tool_name} ${args.length > 90 ? args.slice(0, 90) + "…" : args}`
    );
    console.log(
      `        ${String(r.duration_ms).padStart(5)}ms  ${r.result_summary}${r.error ? `  ERROR: ${r.error}` : ""}`
    );
  }
}

async function aggregate(days) {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  // Paginated: PostgREST caps a plain .select() at 1000 rows silently, and a
  // busy week will exceed that. Same trap as the sync scripts' fetchAll().
  const all = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from("tool_calls")
      .select("tool_name, ok, result_rows, duration_ms, conversation_id")
      .gte("created_at", since)
      .range(from, from + 999);
    if (error) throw error;
    all.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }

  if (!all.length) {
    console.log(`No tool calls in the last ${days} days.`);
    return;
  }

  const byTool = new Map();
  for (const r of all) {
    let t = byTool.get(r.tool_name);
    if (!t) byTool.set(r.tool_name, (t = { calls: 0, errors: 0, empty: 0, ms: [] }));
    t.calls++;
    if (!r.ok) t.errors++;
    // An `ok` call that returned zero rows is the interesting middle case: it
    // did not fail, and it did not answer anything either.
    else if (r.result_rows === 0) t.empty++;
    t.ms.push(r.duration_ms ?? 0);
  }

  const conversations = new Set(all.map((r) => r.conversation_id)).size;
  console.log(`\nTool health — last ${days} days`);
  console.log(`${all.length} tool calls across ${conversations} answers ` +
    `(${(all.length / conversations).toFixed(1)} per answer)\n`);
  console.log(
    "  tool".padEnd(24) + "calls".padStart(7) + "errors".padStart(9) + "empty".padStart(9) +
      "p50".padStart(8) + "p95".padStart(8)
  );
  for (const [name, t] of [...byTool.entries()].sort((a, b) => b[1].calls - a[1].calls)) {
    const ms = t.ms.sort((a, b) => a - b);
    const pctStr = (n) => (t.calls ? `${((n / t.calls) * 100).toFixed(0)}%` : "-");
    console.log(
      `  ${name}`.padEnd(24) +
        String(t.calls).padStart(7) +
        `${t.errors} ${pctStr(t.errors)}`.padStart(9) +
        `${t.empty} ${pctStr(t.empty)}`.padStart(9) +
        `${pct(ms, 50)}ms`.padStart(8) +
        `${pct(ms, 95)}ms`.padStart(8)
    );
  }

  // The headline number. A search that finds nothing is where a good answer
  // becomes a shrug, and it is the one metric that maps onto a fix: either the
  // matching is too narrow, or the client genuinely is not in the Brain.
  const search = byTool.get("search_clients");
  // Only when it actually happened. A report that prints an alarming
  // sentence at 0% teaches the reader to skim past it at 12%.
  if (search?.empty) {
    const rate = ((search.empty / search.calls) * 100).toFixed(1);
    console.log(
      `\n  search_clients found NOTHING on ${search.empty}/${search.calls} calls (${rate}%).` +
        `\n  Every one of those is a question MIRA could not ground in a real client.`
    );
  }
  const knowledge = byTool.get("knowledge_search");
  if (knowledge?.empty) {
    const rate = ((knowledge.empty / knowledge.calls) * 100).toFixed(1);
    console.log(
      `\n  knowledge_search found NOTHING on ${knowledge.empty}/${knowledge.calls} calls (${rate}%).` +
        `\n  Each is a process question the SOPs should have answered. The corpus is the gap, not the code.`
    );
  }

  // Answers that called a tool but have no conversation row: the reasoner
  // threw. These are invisible in every other view in the system.
  const ids = [...new Set(all.map((r) => r.conversation_id))];
  const { data: known } = await supabase.from("ai_conversations").select("id").in("id", ids.slice(0, 500));
  const knownIds = new Set((known ?? []).map((c) => c.id));
  const orphans = ids.slice(0, 500).filter((id) => !knownIds.has(id));
  if (orphans.length) {
    console.log(`\n  ${orphans.length} answer(s) FAILED mid-loop (trace, no conversation row):`);
    for (const id of orphans.slice(0, 10)) console.log(`    --conversation ${id}`);
  }
}

async function ask(question) {
  const token = env.BRAIN_SERVICE_TOKEN;
  if (!token) throw new Error("BRAIN_SERVICE_TOKEN is not set in apps/web/.env.local");
  console.log(`asking production: ${question}`);
  const t0 = Date.now();
  const res = await fetch(`${API_BASE}/api/brain/ask`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-brain-service-token": token },
    body: JSON.stringify({ question, channel: "api", source: "eval" }),
  });
  const json = await res.json();
  console.log(`HTTP ${res.status} in ${Date.now() - t0}ms`);
  if (!json.conversationId) {
    console.log(`no conversationId returned: ${JSON.stringify(json).slice(0, 400)}`);
    return;
  }
  await printTrace(json.conversationId);
}

const conversation = flag("conversation");
const question = flag("ask");
if (conversation) await printTrace(conversation);
else if (question) await ask(question);
else await aggregate(Number(flag("days") ?? 7) || 7);
