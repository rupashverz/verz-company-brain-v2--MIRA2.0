#!/usr/bin/env node
/**
 * MEASURE `ai_conversations` BEFORE DESIGNING A CORPUS AGAINST IT.
 *
 * ROADMAP 16.A.1 opens with a number: *"the 141 distinct real questions in
 * `ai_conversations`"*. 16.A.11.1 already re-measured it on 2026-08-23 and got
 * **149 distinct out of 605**, so the figure the item is written around was
 * stale before anyone started building. This script exists so the corpus is
 * built against what is in the table today rather than against a sentence
 * somebody wrote a week ago, and so the same numbers can be re-derived after
 * the corpus is seeded instead of re-argued.
 *
 * READ-ONLY. It writes nothing. It is the "measure, don't estimate" step.
 *
 *   node scripts/corpus-measure.mjs          # human-readable
 *   node scripts/corpus-measure.mjs --json   # machine-readable, for the seeder
 *
 * ── WHAT IT COUNTS, AND WHY EACH CUT MATTERS ────────────────────────────────
 *
 * "141 distinct questions" hides four different populations that must not be
 * promoted on the same terms:
 *
 *   source='human'    a person asked. The only rows worth grading.
 *   source='eval'     a suite asked. Grading these certifies the suite against
 *                     itself.
 *   source='machine'  a cron job or a verification curl. Same problem.
 *   pre-0098 rows     `source` was BACKFILLED from `channel = 'api'`, so it is
 *                     a guess, not a recovered fact (see 0098's header). They
 *                     are counted separately here rather than trusted.
 *
 * And "distinct" hides normalisation. Exact-text distinctness treats
 * "When does abc.com expire?" and "when does abc.com expire" as two questions.
 * Both counts are printed, because the gap between them IS the answer to
 * "how much of the repeat factor is just punctuation".
 *
 * ── THE ZERO-ROW SIGNAL ─────────────────────────────────────────────────────
 *
 * `tool_calls.result_rows = 0` on an `ok` call is the failure signal
 * `/admin/platform/quality` already surfaces: the tool ran, nothing came back,
 * and the model answered anyway. A question whose trace contains one is a
 * question we have positive evidence went wrong — which makes it a *candidate
 * for grading*, never an expected answer. This script counts them; it does not
 * grade them.
 *
 * ── THE 1000-ROW CAP AND THE SILENT-COLUMN TRAP ─────────────────────────────
 *
 * `.select()` returns at most 1000 rows and PostgREST returns an ERROR, not a
 * partial result, for a column name that does not exist — and an unchecked
 * error reads as "no rows" (CLAUDE.md, four bugs in one day). Both are handled:
 * `all()` paginates, and every error is thrown rather than swallowed.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";

// ---------------------------------------------------------------------------
// Shared with corpus-seed.mjs and evals/corpus-run.mjs. Kept in this file, and
// imported by them, because "what counts as the same question" is exactly the
// kind of definition that grows a second copy and drifts — the failure this
// repo keeps re-learning about `readFixtureDates()`.
// ---------------------------------------------------------------------------

/**
 * Fold a question to its comparison key.
 *
 * NFKC first: the Lark client sends full-width punctuation from some IMEs, and
 * "？" and "?" must not be two questions. Then collapse whitespace, lowercase,
 * and drop trailing terminal punctuation only — NOT internal punctuation, which
 * carries meaning ("abc.com" must not become "abccom").
 */
export function normaliseQuestion(q) {
  return String(q ?? "")
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .replace(/[?.!。？！]+$/u, "");
}

export function loadEnvLocal() {
  // GATE_OFFLINE makes this behave exactly as CI does: CI has no `.env.local`,
  // so every live suite finds no BRAIN_URL/token and prints SKIPPED. The
  // pre-push hook sets it so that the hook and CI run the SAME effective set.
  //
  // Why a flag here rather than a second list of "safe" scripts in the gate:
  // two lists that can disagree eventually do, and this repo has the scars.
  // 137 files call this one function, so they all inherit the behaviour and
  // there is nothing to keep in step.
  //
  // NOT a way to force an offline run generally - it is read only where a
  // missing credential already means SKIP, and a script that needs a
  // credential to do its job still fails loudly without one.
  if (process.env.GATE_OFFLINE === "1") return { ...process.env, BRAIN_URL: "", BRAIN_BASE_URL: "", BRAIN_API_BASE_URL: "", BRAIN_SERVICE_TOKEN: "" };
  const env = { ...process.env };
  try {
    for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m && !env[m[1]]) env[m[1]] = m[2].trim();
    }
  } catch {
    /* CI has no .env.local */
  }
  return env;
}

/**
 * A service-role client pointed at v2, or a hard exit.
 *
 * CLAUDE.md: a node script can reach anything the process can reach, so every
 * script that touches a database asserts its target first. This one is
 * read-only, but the assertion is cheap and the next script to copy this one
 * will not be.
 */
export function v2Client(env) {
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  if (!url) throw new Error("NEXT_PUBLIC_SUPABASE_URL not set");
  const ref = url.replace(/^https?:\/\//, "").split(".")[0];
  if (ref !== "jevlmkmfchxuwpuehmgy") {
    console.error(`REFUSING: not v2 (project ref '${ref}')`);
    process.exit(2);
  }
  return createClient(url, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (u, i) => fetch(u, { ...i, cache: "no-store" }) },
  });
}

/** Every row, past the 1000-row cap, with the error checked. */
export async function selectAll(sb, table, select, orderBy = "created_at") {
  const rows = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb
      .from(table)
      .select(select)
      .order(orderBy, { ascending: true })
      .range(from, from + PAGE - 1);
    // Not optional. A bad column name here returns an error and a null `data`,
    // which reads exactly like an empty table.
    if (error) throw new Error(`select ${table}: ${error.message}`);
    rows.push(...data);
    if (data.length < PAGE) break;
  }
  return rows;
}

/**
 * The whole measurement, as data. `corpus-seed.mjs` imports this rather than
 * re-querying, so the corpus is seeded from exactly the population that was
 * reported.
 */
export async function measure(sb) {
  const convs = await selectAll(
    sb,
    "ai_conversations",
    "id, channel, channel_key, source, question, answer, rating, rating_note, rated_at, " +
      "client_id, model_used, assistant_key, tier, created_at, latency_ms"
  );
  const tools = await selectAll(
    sb,
    "tool_calls",
    "id, conversation_id, tool_name, ok, result_rows, error, created_at"
  );

  // 0098 landed on 2026-08-21; rows before it carry a backfilled guess. Rather
  // than hardcode a timestamp, detect the rows the backfill would have produced
  // and could not have distinguished: channel='api' AND source='machine'.
  // That is not a proof, and it is not used as one — it is reported so the
  // human counts can be read with the right amount of doubt.
  const zeroRowConvs = new Set();
  const erroredConvs = new Set();
  const tracedConvs = new Set();
  const byTool = new Map();
  for (const t of tools) {
    tracedConvs.add(t.conversation_id);
    if (t.ok && t.result_rows === 0) zeroRowConvs.add(t.conversation_id);
    if (!t.ok || t.error) erroredConvs.add(t.conversation_id);
    const e = byTool.get(t.tool_name) ?? { calls: 0, zeroRow: 0, errored: 0 };
    e.calls++;
    if (t.ok && t.result_rows === 0) e.zeroRow++;
    if (!t.ok || t.error) e.errored++;
    byTool.set(t.tool_name, e);
  }

  const groups = new Map(); // normalised question -> group
  for (const c of convs) {
    const key = normaliseQuestion(c.question);
    if (!key) continue;
    let g = groups.get(key);
    if (!g) {
      g = {
        key,
        // The longest raw spelling wins as the canonical text: it is the one
        // most likely to carry the original punctuation and capitalisation.
        text: c.question,
        asks: 0,
        human: 0,
        evalRuns: 0,
        machine: 0,
        channels: new Set(),
        clientIds: new Set(),
        ratings: [],
        conversationIds: [],
        zeroRowAsks: 0,
        erroredAsks: 0,
        tracedAsks: 0,
        firstAsked: c.created_at,
        lastAsked: c.created_at,
      };
      groups.set(key, g);
    }
    if (c.question.length > g.text.length) g.text = c.question;
    g.asks++;
    if (c.source === "human") g.human++;
    else if (c.source === "eval") g.evalRuns++;
    else g.machine++;
    g.channels.add(c.channel_key ?? c.channel);
    if (c.client_id) g.clientIds.add(c.client_id);
    if (c.rating === 1 || c.rating === -1) {
      g.ratings.push({ conversationId: c.id, rating: c.rating, note: c.rating_note, ratedAt: c.rated_at, source: c.source });
    }
    g.conversationIds.push(c.id);
    if (zeroRowConvs.has(c.id)) g.zeroRowAsks++;
    if (erroredConvs.has(c.id)) g.erroredAsks++;
    if (tracedConvs.has(c.id)) g.tracedAsks++;
    if (c.created_at < g.firstAsked) g.firstAsked = c.created_at;
    if (c.created_at > g.lastAsked) g.lastAsked = c.created_at;
  }

  const tally = (rows, f) => {
    const m = new Map();
    for (const r of rows) m.set(String(f(r)), (m.get(String(f(r))) ?? 0) + 1);
    return Object.fromEntries([...m.entries()].sort((a, b) => b[1] - a[1]));
  };

  const human = convs.filter((c) => c.source === "human");
  const humanGroups = [...groups.values()].filter((g) => g.human > 0);

  return {
    measuredAt: new Date().toISOString(),
    rows: convs.length,
    dateRange: [convs[0]?.created_at ?? null, convs[convs.length - 1]?.created_at ?? null],
    bySource: tally(convs, (c) => c.source),
    byChannel: tally(convs, (c) => c.channel),
    byChannelKey: tally(convs, (c) => c.channel_key),
    distinctExact: new Set(convs.map((c) => c.question)).size,
    distinctNormalised: groups.size,
    humanRows: human.length,
    humanDistinct: humanGroups.length,
    // Rows whose `source` came from 0098's backfill and cannot be trusted as a
    // recovered fact.
    backfillSuspect: convs.filter((c) => c.channel === "api" && c.source === "machine").length,
    rated: convs.filter((c) => c.rating === 1 || c.rating === -1).length,
    ratedHuman: human.filter((c) => c.rating === 1 || c.rating === -1).length,
    ratedWithNote: convs.filter((c) => (c.rating === 1 || c.rating === -1) && c.rating_note?.trim()).length,
    tracedConversations: tracedConvs.size,
    zeroRowConversations: zeroRowConvs.size,
    erroredConversations: erroredConvs.size,
    toolCalls: tools.length,
    byTool: Object.fromEntries([...byTool.entries()].sort((a, b) => b[1].calls - a[1].calls)),
    groups: [...groups.values()]
      .map((g) => ({ ...g, channels: [...g.channels], clientIds: [...g.clientIds] }))
      .sort((a, b) => b.asks - a.asks),
  };
}

// ---------------------------------------------------------------------------

async function main() {
  const env = loadEnvLocal();
  const sb = v2Client(env);
  const m = await measure(sb);

  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(m, null, 2));
    return;
  }

  const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");
  const line = (k, v) => console.log(`  ${String(k).padEnd(42)} ${v}`);

  console.log(`\nai_conversations, measured ${m.measuredAt}`);
  console.log(`  ${m.dateRange[0]} .. ${m.dateRange[1]}\n`);

  console.log("POPULATION");
  line("rows", m.rows);
  line("distinct questions, exact text", m.distinctExact);
  line("distinct questions, normalised", m.distinctNormalised);
  line("repeat factor (rows / distinct)", (m.rows / Math.max(1, m.distinctNormalised)).toFixed(2) + "x");
  console.log("");

  console.log("WHO ASKED");
  for (const [k, n] of Object.entries(m.bySource)) line(`source = ${k}`, `${n}  (${pct(n, m.rows)})`);
  line("human rows", m.humanRows);
  line("distinct questions with >=1 human ask", m.humanDistinct);
  line("rows whose source is 0098's backfill guess", `${m.backfillSuspect}  (${pct(m.backfillSuspect, m.rows)})`);
  console.log("");

  console.log("BY CHANNEL / CHANNEL_KEY");
  for (const [k, n] of Object.entries(m.byChannel)) line(`channel = ${k}`, n);
  for (const [k, n] of Object.entries(m.byChannelKey)) line(`channel_key = ${k}`, n);
  console.log("");

  console.log("SIGNAL AVAILABLE FOR GRADING");
  line("rated at all (-1 or +1)", `${m.rated}  (${pct(m.rated, m.rows)})`);
  line("  of those, source = human", m.ratedHuman);
  line("  of those, with a written note", m.ratedWithNote);
  line("conversations with any traced tool call", `${m.tracedConversations}  (${pct(m.tracedConversations, m.rows)})`);
  line("conversations with a ZERO-ROW tool call", m.zeroRowConversations);
  line("conversations with an ERRORED tool call", m.erroredConversations);
  console.log("");

  console.log("TOOL CALLS");
  line("total", m.toolCalls);
  for (const [k, e] of Object.entries(m.byTool)) {
    line(`  ${k}`, `calls ${String(e.calls).padEnd(6)} zero-row ${String(e.zeroRow).padEnd(6)} errored ${e.errored}`);
  }
  console.log("");

  const humanGroups = m.groups.filter((g) => g.human > 0);
  console.log(`TOP 30 DISTINCT QUESTIONS WITH A HUMAN ASK (${humanGroups.length} total)`);
  for (const g of humanGroups.slice(0, 30)) {
    const flags = [
      g.ratings.length ? `rated:${g.ratings.map((r) => (r.rating > 0 ? "+" : "-")).join("")}` : "",
      g.zeroRowAsks ? `zero-row:${g.zeroRowAsks}` : "",
      g.erroredAsks ? `err:${g.erroredAsks}` : "",
    ]
      .filter(Boolean)
      .join(" ");
    console.log(
      `  ${String(g.asks).padStart(3)}x (${g.human}h)  ${g.text.slice(0, 96).replace(/\s+/g, " ")}${flags ? `   [${flags}]` : ""}`
    );
  }
  console.log("");
}

// `file://${argv[1]}` does NOT work on Windows: import.meta.url is
// `file:///C:/...` with three slashes and a forward-slash drive path, so the
// comparison silently failed and this script ran to completion printing
// nothing. pathToFileURL produces the same spelling Node uses.
// argv[1] is undefined under `node -e`, where this module is only ever
// imported. Guarding rather than assuming keeps it importable from anywhere.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
