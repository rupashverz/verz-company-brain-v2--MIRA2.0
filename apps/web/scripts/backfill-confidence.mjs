#!/usr/bin/env node
/**
 * 16.E.11 — score the turns that already have a trace.
 *
 *   npm run backfill:confidence          # report the distribution, write nothing
 *   npm run backfill:confidence -- --write
 *
 * ── THIS CORRECTS 0174, WHICH SAID NOT TO DO IT ─────────────────────────────
 *
 * Migration 0174's header says the existing rows are left NULL because
 * *"backfilling one would be inventing it."* That is right about a
 * SELF-REPORTED score and wrong about this one, and the distinction matters:
 *
 *   * a model asked today how confident it was about an answer it gave in
 *     August would be inventing a memory — there is nothing to read;
 *   * `tool_calls` (migration 0049) has recorded which tools ran, whether they
 *     succeeded and how many rows they returned, since August. Deriving a score
 *     from THAT is the identical computation the live path performs, applied to
 *     evidence that was already captured.
 *
 * So the wait for "a week of real scores" before choosing a threshold was
 * unnecessary. The evidence has been on disk the whole time.
 *
 * ── THE GUARD THAT MATTERS: NO TRACE IS NOT THE SAME AS NO TOOLS ────────────
 *
 * `deriveConfidence([])` returns 0 with reason `no_tools_ran`, which is correct
 * on the live path — an empty trace there really does mean the model answered
 * from its prompt.
 *
 * Retroactively it is NOT. `tool_calls` arrived in migration 0049; every
 * conversation before it has no trace because TRACING DID NOT EXIST, not
 * because no tool ran. Scoring those 0 would invent a fact and, worse, would
 * poison the distribution this backfill exists to produce — filling the bottom
 * of the histogram with turns nobody observed.
 *
 * **So only conversations that HAVE at least one `tool_calls` row are scored.**
 * The rest stay NULL, which 0174 defines as "never scored" and which is exactly
 * what they are.
 */
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";
import { deriveConfidence, LOW_CONFIDENCE } from "../lib/brain/answer-confidence.ts";

const env = loadEnvLocal();

const ref = String(env.NEXT_PUBLIC_SUPABASE_URL ?? "").match(/https:\/\/([a-z0-9]+)\.supabase\.co/)?.[1];
if (ref !== "jevlmkmfchxuwpuehmgy") {
  console.error(`REFUSING: not v2 (resolved project ref: ${ref ?? "none"})`);
  process.exit(2);
}

const WRITE = process.argv.includes("--write");
const sb = v2Client(env);

/**
 * PAGINATED, because a plain `.select()` stops at 1,000 rows with no error and
 * no warning. Half a trace produces a confident wrong score — a conversation
 * whose successful calls landed on page two would look like it found nothing.
 */
async function fetchAll(table, columns) {
  const out = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb.from(table).select(columns).order("id").range(from, from + PAGE - 1);
    if (error) throw new Error(`${table}: ${error.message}`);
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

const calls = await fetchAll("tool_calls", "conversation_id, tool_name, ok, result_rows");
const convs = await fetchAll("ai_conversations", "id, channel, confidence");

const byConv = new Map();
for (const c of calls) {
  if (!c.conversation_id) continue;
  if (!byConv.has(c.conversation_id)) byConv.set(c.conversation_id, []);
  byConv.get(c.conversation_id).push({
    toolName: c.tool_name,
    ok: c.ok === true,
    resultRows: c.result_rows,
  });
}

console.log("16.E.11 — backfilling confidence from recorded traces");
console.log("─".repeat(78));
console.log(`  ${calls.length} tool_calls across ${byConv.size} conversation(s)`);
console.log(`  ${convs.length} conversations total, ${convs.filter((c) => c.confidence != null).length} already scored`);

const scored = [];
let skippedNoTrace = 0;

for (const conv of convs) {
  const trace = byConv.get(conv.id);
  if (!trace) {
    // See the header. No trace predating 0049 may be read as "no tools ran".
    skippedNoTrace++;
    continue;
  }
  if (conv.confidence != null) continue;
  const c = deriveConfidence(trace);
  scored.push({ id: conv.id, channel: conv.channel, ...c });
}

console.log(`  ${scored.length} scoreable and unscored, ${skippedNoTrace} left NULL for having no trace at all`);

if (scored.length === 0) {
  console.log("\n  Nothing to backfill.");
  process.exit(0);
}

// ── THE DISTRIBUTION, which is the point of running this ────────────────────
const human = scored.filter((s) => s.channel !== "api");
const bucket = (rows) => {
  const b = new Map();
  for (const r of rows) {
    const k = r.score.toFixed(2);
    b.set(k, (b.get(k) ?? 0) + 1);
  }
  return [...b.entries()].sort((a, b2) => Number(a[0]) - Number(b2[0]));
};

const report = (label, rows) => {
  console.log(`\n  ${label} — ${rows.length} turn(s)`);
  if (rows.length === 0) return;
  for (const [score, n] of bucket(rows)) {
    const bar = "█".repeat(Math.max(1, Math.round((n / rows.length) * 40)));
    console.log(`    ${score}  ${String(n).padStart(4)}  ${bar}`);
  }
  const below = rows.filter((r) => r.score < LOW_CONFIDENCE).length;
  console.log(`    -> ${below} of ${rows.length} (${((below / rows.length) * 100).toFixed(1)}%) fall below the current ${LOW_CONFIDENCE} threshold`);
  const reasons = new Map();
  for (const r of rows) for (const x of r.reasons) reasons.set(x, (reasons.get(x) ?? 0) + 1);
  console.log(`    reasons: ${[...reasons.entries()].sort((a, b2) => b2[1] - a[1]).map(([k, v]) => `${k}=${v}`).join("  ")}`);
};

// HUMAN FIRST AND SEPARATELY. The threshold governs what a person is told, so
// it must be read off the traffic people actually sent — the api channel is
// eval runs, and letting them shape it is the machine-traffic failure this
// repo has now found three times.
report("HUMAN turns (the ones the threshold is for)", human);
report("machine (api) turns — shown for contrast, NOT for setting the threshold", scored.filter((s) => s.channel === "api"));

if (!WRITE) {
  console.log(`\n  Report only — nothing written. Re-run with --write to score ${scored.length} turn(s).`);
  process.exit(0);
}

let written = 0;
for (const s of scored) {
  const { error } = await sb
    .from("ai_conversations")
    .update({ confidence: s.score, confidence_reasons: s.reasons })
    .eq("id", s.id)
    // Never overwrite a score the live path already wrote. Two derivations of
    // the same turn should agree, but if they ever do not, the one taken at
    // answer time saw the trace whole.
    .is("confidence", null);
  if (error) throw new Error(`updating ${s.id}: ${error.message}`);
  written++;
}

const { count, error: cErr } = await sb
  .from("ai_conversations")
  .select("id", { count: "exact", head: true })
  .not("confidence", "is", null);
if (cErr) throw new Error(`verify: ${cErr.message}`);
console.log(`\n  ${written} turn(s) scored. ${count} row(s) now carry a confidence.`);
