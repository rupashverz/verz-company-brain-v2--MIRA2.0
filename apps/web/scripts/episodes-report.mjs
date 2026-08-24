#!/usr/bin/env node
/**
 * THE "NOT DECORATIVE" PROOF FOR `episodes` — ROADMAP 16.E.13, migration 0140.
 *
 *   node scripts/episodes-report.mjs         # human-readable
 *   node scripts/episodes-report.mjs --json  # machine-readable
 *
 * READ-ONLY. What this repo requires of every new table (CLAUDE.md, on
 * `client.money` sitting decorative for two days and `model_providers.status`
 * changing nothing): a real query that produces something a real reader would
 * act on, not just a row count. This is that query for `episodes` — the
 * report a supervisor would actually want: how much work happened, how much
 * of it ended without an answer, and — honestly, since nothing produces one
 * yet — how much of THAT has since been corrected.
 *
 * ── WHY "THIS WEEK" AND "HUMAN ONLY" GET THEIR OWN LINES ────────────────────
 *
 * `episodes-measure.mjs` already showed eval traffic outweighs human traffic
 * roughly 5 to 1 (307 of 921). A report that did not split by source would be
 * reporting fixture runs as staff behaviour — 0098's and 0119's own argument,
 * applied here rather than re-learned.
 */
import { pathToFileURL } from "node:url";
import { loadEnvLocal, v2Client, selectAll } from "./corpus-measure.mjs";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export async function buildReport(sb) {
  const probe = await sb.from("episodes").select("id", { count: "exact" }).limit(1);
  const tableMissing = !!probe.error && /does not exist|could not find the (table|relation)/i.test(probe.error.message);
  if (probe.error && !tableMissing) throw new Error(`episodes: ${probe.error.message}`);
  if (tableMissing) return { tableMissing: true, tableEmpty: false };

  const episodes = await selectAll(
    sb,
    "episodes",
    "id, conversation_id, occurred_at, origin, outcome, outcome_detail, correction_source, corrected_at",
    "occurred_at"
  );
  if (episodes.length === 0) return { tableMissing: false, tableEmpty: true };

  const convIds = episodes.map((e) => e.conversation_id);
  const conversations = [];
  for (let i = 0; i < convIds.length; i += 200) {
    const chunk = convIds.slice(i, i + 200);
    const { data, error } = await sb.from("ai_conversations").select("id, source, question").in("id", chunk);
    if (error) throw new Error(`ai_conversations: ${error.message}`);
    conversations.push(...(data ?? []));
  }
  const convById = new Map(conversations.map((c) => [c.id, c]));

  const now = Date.now();
  const isThisWeek = (e) => now - Date.parse(e.occurred_at) <= WEEK_MS;

  const withSource = episodes.map((e) => ({ ...e, source: convById.get(e.conversation_id)?.source ?? "unknown" }));

  const bySource = {};
  for (const e of withSource) bySource[e.source] = (bySource[e.source] ?? 0) + 1;

  const byOutcome = {};
  for (const e of withSource) byOutcome[e.outcome] = (byOutcome[e.outcome] ?? 0) + 1;

  const humanEpisodes = withSource.filter((e) => e.source === "human");
  const humanThisWeek = humanEpisodes.filter(isThisWeek);
  const humanNoMatch = humanEpisodes.filter((e) => e.outcome === "no_match");
  const humanNoMatchThisWeek = humanThisWeek.filter((e) => e.outcome === "no_match");

  const corrected = withSource.filter((e) => e.corrected_at);
  const noMatchCorrected = withSource.filter((e) => e.outcome === "no_match" && e.corrected_at);

  return {
    tableMissing: false,
    tableEmpty: false,
    total: episodes.length,
    byOrigin: withSource.reduce((m, e) => ({ ...m, [e.origin]: (m[e.origin] ?? 0) + 1 }), {}),
    bySource,
    byOutcome,
    human: {
      total: humanEpisodes.length,
      thisWeek: humanThisWeek.length,
      noMatch: humanNoMatch.length,
      noMatchThisWeek: humanNoMatchThisWeek.length,
      noMatchExamples: humanNoMatch.slice(-10).map((e) => ({
        occurredAt: e.occurred_at,
        question: convById.get(e.conversation_id)?.question ?? "(no conversation row)",
        detail: e.outcome_detail,
      })),
    },
    corrected: {
      total: corrected.length,
      noMatchCorrected: noMatchCorrected.length,
      // Honest, not a proxy: 16.E.9 does not exist yet, so 0 here is a fact
      // about adoption, not evidence that nothing needs fixing — the same
      // distinction 0051 draws between "never rated" and "rated neutral".
      note:
        corrected.length === 0
          ? "0 corrections recorded. No mechanism writes correction_source yet (16.E.9, in progress) — this is NOT evidence every episode was fine."
          : null,
    },
  };
}

async function main() {
  const sb = v2Client(loadEnvLocal());
  const r = await buildReport(sb);

  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(r, null, 2));
    return;
  }

  console.log(`\nepisodes report — ${new Date().toISOString()}\n`);

  if (r.tableMissing) {
    console.log("  episodes does not exist — migration 0140 is not applied yet.");
    console.log("  Nothing to report. Apply the migration, run `npm run episodes:backfill`, then re-run this.");
    return;
  }
  if (r.tableEmpty) {
    console.log("  episodes exists and holds 0 rows. An empty table cannot corroborate anything.");
    console.log("  Run `npm run episodes:backfill` first.");
    return;
  }

  const line = (k, v) => console.log(`  ${String(k).padEnd(38)} ${v}`);

  console.log("POPULATION");
  line("total episodes", r.total);
  for (const [k, v] of Object.entries(r.byOrigin)) line(`  origin = ${k}`, v);
  for (const [k, v] of Object.entries(r.bySource)) line(`  source = ${k}`, v);
  for (const [k, v] of Object.entries(r.byOutcome)) line(`  outcome = ${k}`, v);
  console.log("");

  console.log("HUMAN WORK — the population a supervisor actually cares about");
  line("human episodes, all time", r.human.total);
  line("human episodes, last 7 days", r.human.thisWeek);
  line("of all time, ended no_match", `${r.human.noMatch}  (${r.human.total ? ((r.human.noMatch / r.human.total) * 100).toFixed(1) : "0.0"}%)`);
  line("of last 7 days, ended no_match", r.human.noMatchThisWeek);
  if (r.human.noMatchExamples.length) {
    console.log("\n  most recent human no_match episodes:");
    for (const ex of r.human.noMatchExamples) {
      console.log(`    ${ex.occurredAt}  ${ex.question.slice(0, 78)}`);
    }
  }
  console.log("");

  console.log("CORRECTED SINCE — honest, not a proxy");
  line("episodes with a recorded correction", r.corrected.total);
  line("  of those, originally no_match", r.corrected.noMatchCorrected);
  if (r.corrected.note) console.log(`  NOTE: ${r.corrected.note}`);
  console.log("");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
