#!/usr/bin/env node
/**
 * WRITE ONE EPISODE PER CONVERSATION — ROADMAP 16.E.13, migration 0140.
 *
 *   npm run episodes:sweep -- --dry-run     # detect and report, write nothing
 *   npm run episodes:backfill               # the FIRST pass, stamps origin=backfill
 *   npm run episodes:sweep                  # every pass after it
 *   node scripts/episodes-sweep.mjs --json  # machine-readable, for the eval
 *
 * ── WHY A SWEEP, THE SAME ARGUMENT signal-sweep.mjs MAKES ───────────────────
 *
 * An episode is entirely derivable from tables that already exist —
 * `ai_conversations` and `tool_calls` — so there is nothing to capture in the
 * request path. `conversation_id unique` is what makes re-running this safe:
 * upserting on it means a row already written keeps its original `origin` and
 * `detected_at` forever, so a second run cannot relabel history as live
 * capture.
 *
 * ── IT REFUSES A WRONG TARGET, AND IT ONLY WRITES ITS OWN TABLE ─────────────
 *
 * `v2Client()` is imported from `corpus-measure.mjs` rather than copied, so
 * the project-ref assertion CLAUDE.md requires is the one every script in
 * this tree already makes. Everything else it touches, it reads.
 *
 * ── IT MUST NOT CRASH WHEN 0140 IS NOT YET APPLIED ──────────────────────────
 *
 * `supabase db push` is a separate, manual step run at a wave boundary
 * (CLAUDE.md: "apply migrations only at a wave boundary, once every lane has
 * finished") — this lane's own instructions were explicit that this script
 * must not run it. So this file, like `signal-sweep.mjs` before it, treats
 * "the table does not exist yet" as an expected state with its own message,
 * never as an unhandled exception that reads like a bug in the detector.
 */
import { pathToFileURL } from "node:url";
import { loadEnvLocal, v2Client, selectAll } from "./corpus-measure.mjs";
import { buildEpisodes, EPISODE_OUTCOMES } from "../lib/brain/episodes.ts";

export async function loadLedger(sb) {
  const conversations = await selectAll(sb, "ai_conversations", "id, answer, source, created_at");
  const toolCalls = await selectAll(
    sb,
    "tool_calls",
    "id, conversation_id, tool_name, ok, result_rows, arguments, created_at"
  );
  return { conversations, toolCalls };
}

/** Counts, split by outcome and by who asked — same shape as signal-sweep.mjs's tally(). */
export function tally(episodes, conversations) {
  const srcById = new Map(conversations.map((c) => [c.id, c.source]));
  const byOutcome = Object.fromEntries(EPISODE_OUTCOMES.map((o) => [o, 0]));
  const bySourceOutcome = new Map();
  for (const e of episodes) {
    byOutcome[e.outcome] = (byOutcome[e.outcome] ?? 0) + 1;
    const k = `${e.outcome} / ${srcById.get(e.conversation_id) ?? "unknown"}`;
    bySourceOutcome.set(k, (bySourceOutcome.get(k) ?? 0) + 1);
  }
  return { total: episodes.length, byOutcome, bySourceOutcome: Object.fromEntries([...bySourceOutcome].sort()) };
}

async function main() {
  const argv = process.argv.slice(2);
  const dryRun = argv.includes("--dry-run");
  const backfill = argv.includes("--backfill");
  const asJson = argv.includes("--json");
  const env = loadEnvLocal();
  const sb = v2Client(env);

  const ledger = await loadLedger(sb);
  const episodes = buildEpisodes(ledger.conversations, ledger.toolCalls);
  const t = tally(episodes, ledger.conversations);

  // Does the table exist yet? Same probe shape as signal-sweep.mjs: a missing
  // relation must read as "not applied", not as a bug in this script.
  const probe = await sb.from("episodes").select("id, origin", { count: "exact" }).limit(1);
  const tableMissing = !!probe.error && /does not exist|could not find the (table|relation)/i.test(probe.error.message);
  if (probe.error && !tableMissing) throw new Error(`episodes: ${probe.error.message}`);
  const existing = tableMissing ? null : (probe.count ?? 0);

  if (asJson) {
    console.log(JSON.stringify({ ...t, existingRows: existing, tableMissing, episodes }, null, 2));
    return;
  }

  console.log(`\nepisodes sweep — ${new Date().toISOString()}`);
  console.log(`  ledger: ${ledger.conversations.length} conversations, ${ledger.toolCalls.length} tool calls`);
  console.log(`  would produce ${t.total} episode(s)\n`);

  console.log("BY OUTCOME");
  for (const o of EPISODE_OUTCOMES) console.log(`  ${o.padEnd(10)} ${String(t.byOutcome[o] ?? 0).padStart(4)}`);
  console.log("\n  by outcome and source");
  for (const [k, v] of Object.entries(t.bySourceOutcome)) console.log(`    ${k.padEnd(22)} ${v}`);

  if (tableMissing) {
    console.log("\n  episodes does not exist — migration 0140 is not applied. Nothing written.");
    console.log("  This lane was explicitly told not to run `supabase db push`; apply 0140 at");
    console.log("  the wave boundary, then re-run this script without --dry-run.");
    return;
  }
  if (dryRun) {
    console.log(`\n  --dry-run: nothing written. The table holds ${existing} row(s).`);
    return;
  }

  // A backfill can only ever be the FIRST pass — same guard as signal-sweep.mjs,
  // and for the identical reason: allowing a second one would let rows
  // detected live be re-stamped as archaeology.
  if (backfill && existing > 0) {
    console.error(`REFUSING: --backfill on a table that already holds ${existing} row(s). Run without the flag.`);
    process.exitCode = 2;
    return;
  }

  const origin = backfill ? "backfill" : "sweep";
  const rows = episodes.map((e) => ({ ...e, origin }));

  // Upsert on conversation_id, ignoring duplicates: a row already recorded
  // keeps its original origin and detected_at. Re-running must not restamp
  // history.
  let written = 0;
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    const { data, error } = await sb
      .from("episodes")
      .upsert(chunk, { onConflict: "conversation_id", ignoreDuplicates: true })
      .select("id");
    if (error) throw new Error(`insert episodes: ${error.message}`);
    written += data?.length ?? 0;
  }

  const after = await sb.from("episodes").select("id", { count: "exact", head: true });
  if (after.error) throw new Error(`count episodes: ${after.error.message}`);
  console.log(`\n  origin=${origin}: ${written} new row(s) written, ${rows.length - written} already present.`);
  console.log(`  episodes now holds ${after.count} row(s).`);

  const summary = await sb.from("v_episode_summary").select("*");
  if (summary.error) throw new Error(`v_episode_summary: ${summary.error.message}`);
  console.log("\nv_episode_summary");
  for (const r of summary.data ?? []) {
    console.log(
      `  ${String(r.asked_by_source).padEnd(9)} ${r.outcome.padEnd(10)} ${r.origin.padEnd(9)} corrected=${r.corrected}  ${String(r.episodes).padStart(4)}`
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
