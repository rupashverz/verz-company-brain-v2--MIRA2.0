#!/usr/bin/env node
/**
 * MEASURE THE REAL LANE SPLIT — ROADMAP 16.A.11.
 *
 * READ-ONLY. It writes nothing. `v2Client()` / `selectAll()` are imported from
 * corpus-measure.mjs rather than re-implemented, so there is exactly one place
 * that decides whether a script is pointed at v2 and exactly one place that
 * checks a PostgREST error rather than swallowing it.
 *
 *   node scripts/lane-split-measure.mjs          # human-readable
 *   node scripts/lane-split-measure.mjs --json
 *
 * ── WHAT "LANE" MEANS HERE, AND WHY IT IS NOT routing_label ─────────────────
 *
 * `routing_label` (0096) answers "which TIER, and why" — simple/standard/hard,
 * forced:<tier>, routing-off — a question that only exists ONCE a request has
 * already been decided to need a model. It is null for both the identity fast
 * path and the dify branch, because neither of those picks a tier at all.
 *
 * "Lane" is the question one level up: did this request touch a model AT ALL?
 * Three real values exist in `ai_conversations` today, all reachable from
 * `app/api/brain/ask/route.ts`:
 *
 *   static_answer   the identity fast path (`isIdentityQuestion`) — a fixed
 *                   string, no model call. model_used = 'static:introduction'.
 *   cache_hit       16.A.5's answer cache served a previous model's answer —
 *                   no NEW model call this turn. model_used = CACHE_HIT_MODEL
 *                   ('cache:hit'), routing_label = 'cache-hit'.
 *   model           a model actually ran — the direct reasoner (cache miss) or
 *                   the dify branch. Includes 'deadline:exceeded'
 *                   (lib/brain/reasoners.ts): the reasoner DID invoke a model
 *                   and burned tool rounds before its wall-clock budget ran
 *                   out, so it is a model-lane OUTCOME (a failure mode), not a
 *                   no-model lane — shadow-sample.mjs treats it as "no usable
 *                   answer to diff", which is a different question than "did a
 *                   model run".
 *
 * A fourth value — 16.A.6's fast-path router, which also answers with no
 * model, from one tool call against Postgres rather than a cached prior
 * answer — is NOT measured here because nothing produces it yet. Reporting a
 * `fast_path` share of 0% would read as "built and unused" rather than
 * "not built", which is the exact "control that renders as configured, isn't"
 * shape CLAUDE.md keeps finding (client.money, model_providers.status). When
 * 16.A.6 ships its first real answer, this script picks it up automatically —
 * lib/brain/lane.ts's LIVE_LANE_VALUES is the one place that would need a
 * fourth string added, and this script's percentages fall out of a GROUP BY,
 * not a hardcoded list of buckets.
 *
 * ── REAL COLUMN, OR DERIVED — AND IT SAYS WHICH ─────────────────────────────
 *
 * Migration 0148 adds `ai_conversations.lane` and backfills every existing row
 * from `model_used` with the exact mapping above. Until the coordinating
 * session applies that migration, the column does not exist on the live
 * database, so this script PROBES for it first (the same `tableIsThere()`
 * shape `evals/cache-capability-split.mjs` uses for `answer_cache`) and falls
 * back to deriving the same mapping from `model_used` alone. Both paths must
 * agree — that is what "backfilled from the exact mapping above" buys — so the
 * reported split is the same whichever mode ran, and the report SAYS which
 * mode it used rather than leaving that to be assumed.
 */
import { pathToFileURL } from "node:url";
import { loadEnvLocal, v2Client, selectAll, normaliseQuestion } from "./corpus-measure.mjs";

// Mirrors migration 0148's backfill CASE and lib/brain/lane.ts's three live
// values. Kept as local literals rather than imported, the same choice
// scripts/shadow-sample.mjs already made for these exact two sentinels ("kept
// local rather than imported because that file is read-only" — this script is
// the same shape): route.ts sets these by literal, not by importing a
// constant, so a script reading the ledger names them the same way route.ts
// does, with a comment pointing at the source rather than a shared import.
const STATIC_ANSWER_MODEL = "static:introduction"; // app/api/brain/ask/route.ts
const CACHE_HIT_MODEL_SENTINEL = "cache:hit"; // lib/brain/answer-cache.ts's CACHE_HIT_MODEL

/** The same mapping migration 0148 backfills with. Keep the two in step. */
function deriveLane(modelUsed) {
  if (modelUsed === STATIC_ANSWER_MODEL) return "static_answer";
  if (modelUsed === CACHE_HIT_MODEL_SENTINEL) return "cache_hit";
  return "model";
}

async function laneColumnExists(sb) {
  const { error } = await sb.from("ai_conversations").select("lane").limit(1);
  return !error;
}

export async function measureLaneSplit(sb) {
  const hasRealColumn = await laneColumnExists(sb);

  const convs = await selectAll(
    sb,
    "ai_conversations",
    hasRealColumn
      ? "id, lane, model_used, routing_label, source, channel, question, created_at"
      : "id, model_used, routing_label, source, channel, question, created_at"
  );

  // Consistency check, run regardless of mode: does the DERIVED lane agree
  // with the REAL column wherever both are known? A disagreement here would
  // mean the migration's backfill CASE and this script's deriveLane() have
  // drifted apart — the canonical_domain()/canonical-domain.mjs shape, caught
  // rather than assumed.
  let backfillMismatches = 0;
  const mismatchExamples = [];
  for (const c of convs) {
    const derived = deriveLane(c.model_used);
    if (hasRealColumn && c.lane && c.lane !== derived) {
      backfillMismatches++;
      if (mismatchExamples.length < 5) {
        mismatchExamples.push({ id: c.id, stored: c.lane, derived, model_used: c.model_used });
      }
    }
  }

  const lane = (c) => (hasRealColumn ? c.lane : deriveLane(c.model_used));

  // routing_label is set in the SAME branch as model_used = CACHE_HIT_MODEL
  // (app/api/brain/ask/route.ts), so every cache_hit row must also carry
  // routing_label = 'cache-hit'. A real disagreement would mean the two
  // independently-set facts have drifted — worth surfacing, not assuming away.
  let cacheHitLabelMismatches = 0;
  for (const c of convs) {
    if (lane(c) === "cache_hit" && c.routing_label !== "cache-hit") cacheHitLabelMismatches++;
  }

  const bySource = { human: [], eval: [], machine: [], other: [] };
  for (const c of convs) {
    const bucket = bySource[c.source] ? c.source : "other";
    bySource[bucket].push(c);
  }

  const splitOf = (rows) => {
    const counts = { static_answer: 0, cache_hit: 0, model: 0 };
    for (const c of rows) counts[lane(c)] = (counts[lane(c)] ?? 0) + 1;
    const total = rows.length;
    const noModel = counts.static_answer + counts.cache_hit;
    return { total, counts, noModel, noModelPct: total ? (noModel / total) * 100 : null };
  };

  const distinctNormalised = new Set(convs.map((c) => normaliseQuestion(c.question)).filter(Boolean)).size;

  return {
    measuredAt: new Date().toISOString(),
    mode: hasRealColumn ? "real_column (migration 0148 applied)" : "derived_from_model_used (migration 0148 NOT yet applied)",
    rows: convs.length,
    distinctNormalised,
    repeatFactor: convs.length && distinctNormalised ? convs.length / distinctNormalised : null,
    backfillMismatches,
    mismatchExamples,
    cacheHitLabelMismatches,
    all: splitOf(convs),
    human: splitOf(bySource.human),
    eval: splitOf(bySource.eval),
    machine: splitOf(bySource.machine),
    other: splitOf(bySource.other),
    otherCount: bySource.other.length,
  };
}

async function main() {
  const sb = v2Client(loadEnvLocal());
  const m = await measureLaneSplit(sb);

  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(m, null, 2));
    return;
  }

  const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");
  const line = (k, v) => console.log(`  ${String(k).padEnd(42)} ${v}`);

  console.log(`\nLANE SPLIT — 16.A.11, measured ${m.measuredAt}\n`);
  line("mode", m.mode);
  line("ai_conversations rows", m.rows);
  line("distinct normalised questions", m.distinctNormalised);
  line("repeat factor", m.repeatFactor ? `${m.repeatFactor.toFixed(2)}x` : "—");
  console.log("");

  if (m.backfillMismatches > 0) {
    console.log(`  !! ${m.backfillMismatches} rows where the stored lane disagrees with model_used-derived lane:`);
    for (const ex of m.mismatchExamples) {
      console.log(`       ${ex.id}  stored=${ex.stored}  derived=${ex.derived}  model_used=${JSON.stringify(ex.model_used)}`);
    }
    console.log("");
  }
  if (m.cacheHitLabelMismatches > 0) {
    console.log(`  !! ${m.cacheHitLabelMismatches} cache_hit rows do NOT carry routing_label = 'cache-hit'\n`);
  }

  const printSplit = (title, s) => {
    console.log(title);
    line("  total", s.total);
    line("  static_answer (identity fast path)", `${s.counts.static_answer}  (${pct(s.counts.static_answer, s.total)})`);
    line("  cache_hit (16.A.5)", `${s.counts.cache_hit}  (${pct(s.counts.cache_hit, s.total)})`);
    line("  model (reasoner ran, incl. deadline:exceeded)", `${s.counts.model}  (${pct(s.counts.model, s.total)})`);
    line("  NO MODEL AT ALL (static_answer + cache_hit)", `${s.noModel}  (${pct(s.noModel, s.total)})`);
    console.log("");
  };

  console.log("ALL TRAFFIC — human + eval + machine. The number the ADR's 'Fast lane' row needs is NOT this one alone.");
  printSplit("", m.all);

  console.log("HUMAN TRAFFIC ONLY — the number that answers 'what fraction of real questions never touched a model'.");
  console.log("(16.A.5.2's own precedent: quoting the all-traffic figure as the human one is the mistake to avoid.)");
  printSplit("", m.human);

  console.log(`EVAL TRAFFIC (${m.eval.total} rows) and MACHINE TRAFFIC (${m.machine.total} rows) — reported, not folded in.`);
  printSplit("  eval", m.eval);
  printSplit("  machine", m.machine);

  if (m.otherCount > 0) {
    line("rows with an unrecognised/null source", m.otherCount);
    console.log("");
  }

  console.log(
    m.mode.startsWith("real_column")
      ? "Read from the real ai_conversations.lane column.\n"
      : "DERIVED from model_used — migration 0148 has not been applied to this database yet.\n" +
          "Re-run after the coordinator applies it to read the real column directly.\n"
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
