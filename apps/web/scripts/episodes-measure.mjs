#!/usr/bin/env node
/**
 * MEASURE THE LEDGER BEFORE BUILDING `episodes` AGAINST IT — ROADMAP 16.E.13.
 *
 *   node scripts/episodes-measure.mjs         # human-readable
 *   node scripts/episodes-measure.mjs --json  # machine-readable
 *
 * READ-ONLY. It writes nothing, and it does not require migration 0140 to be
 * applied — every number here is derived from tables that already exist
 * (`ai_conversations`, `tool_calls`), the same discipline `signal-measure.mjs`
 * used before `learning_signals` existed.
 *
 * ── WHAT THIS ANSWERS, AND WHY EACH CUT ─────────────────────────────────────
 *
 * The item's own text asks for three things measured live rather than assumed:
 * how many `ai_conversations` rows exist, how many have at least one
 * `tool_calls` row, and the current rating/triage population. CLAUDE.md and
 * 0119's own header both quote 751/0/0 for those three as of 2026-08-24 — and
 * this repo has overturned five quoted numbers in three days, so none of them
 * is taken on trust here either.
 *
 * It also previews what `buildEpisodes()` (lib/brain/episodes.ts) would
 * produce over the CURRENT ledger, without writing anything — so the outcome
 * split (answered / no_match) is known before the sweep runs, not discovered
 * after.
 */
import { pathToFileURL } from "node:url";
import { loadEnvLocal, v2Client, selectAll } from "./corpus-measure.mjs";
import { buildEpisodes } from "../lib/brain/episodes.ts";

export async function measureForEpisodes(sb) {
  const conversations = await selectAll(
    sb,
    "ai_conversations",
    "id, question, answer, source, channel, channel_key, created_at, rating, triaged_at"
  );
  const toolCalls = await selectAll(
    sb,
    "tool_calls",
    "id, conversation_id, tool_name, ok, result_rows, arguments, created_at"
  );

  const tracedConvIds = new Set(toolCalls.map((t) => t.conversation_id));
  const rated = conversations.filter((c) => c.rating === 1 || c.rating === -1).length;
  const triaged = conversations.filter((c) => c.triaged_at).length;

  const bySource = {};
  for (const c of conversations) bySource[c.source ?? "(null)"] = (bySource[c.source ?? "(null)"] ?? 0) + 1;

  const preview = buildEpisodes(conversations, toolCalls);
  const byOutcome = {};
  for (const e of preview) byOutcome[e.outcome] = (byOutcome[e.outcome] ?? 0) + 1;

  const previewBySource = new Map();
  const convById = new Map(conversations.map((c) => [c.id, c]));
  for (const e of preview) {
    const src = convById.get(e.conversation_id)?.source ?? "(null)";
    const key = `${e.outcome} / ${src}`;
    previewBySource.set(key, (previewBySource.get(key) ?? 0) + 1);
  }

  return {
    measuredAt: new Date().toISOString(),
    conversations: conversations.length,
    bySource,
    tracedConversations: tracedConvIds.size,
    untracedConversations: conversations.length - tracedConvIds.size,
    toolCalls: toolCalls.length,
    rated,
    triaged,
    previewByOutcome: byOutcome,
    previewBySourceOutcome: Object.fromEntries([...previewBySource.entries()].sort()),
  };
}

async function main() {
  const sb = v2Client(loadEnvLocal());
  const m = await measureForEpisodes(sb);

  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(m, null, 2));
    return;
  }

  const line = (k, v) => console.log(`  ${String(k).padEnd(42)} ${v}`);
  console.log(`\nepisodes pre-build measurement, ${m.measuredAt}\n`);

  console.log("LEDGER (what 16.E.13 would wrap)");
  line("ai_conversations rows", m.conversations);
  for (const [k, v] of Object.entries(m.bySource)) line(`  source = ${k}`, v);
  line("with >=1 tool_calls row", m.tracedConversations);
  line("with NO tool_calls row", m.untracedConversations);
  line("tool_calls rows total", m.toolCalls);
  console.log("");

  console.log("EXISTING FEEDBACK MECHANISMS (0051 rating, 0064 triage)");
  line("ever rated (-1 or +1)", m.rated);
  line("ever triaged", m.triaged);
  console.log("");

  console.log("PREVIEW — what buildEpisodes() would produce today, nothing written");
  for (const [k, v] of Object.entries(m.previewByOutcome)) line(`  outcome = ${k}`, v);
  console.log("\n  by outcome and source:");
  for (const [k, v] of Object.entries(m.previewBySourceOutcome)) line(`    ${k}`, v);
  console.log("");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
