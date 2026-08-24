#!/usr/bin/env node
/**
 * WRITE THE SIGNAL THAT IS ALREADY IN THE DATA — ROADMAP 16.E.1, migration 0119.
 *
 *   npm run signal:sweep -- --dry-run     # detect and report, write nothing
 *   npm run signal:backfill               # the FIRST pass, stamps origin=backfill
 *   npm run signal:sweep                  # every pass after it
 *   node scripts/signal-sweep.mjs --json  # machine-readable, for the eval
 *
 * ── WHY A SWEEP AND NOT A WRITE IN THE REQUEST PATH ─────────────────────────
 *
 * The item's own argument is that these signals *"already sit in the data
 * unused"*, and that is literally true: every one of them is derivable from
 * `ai_conversations`, `tool_calls` and `access_refusals`, which are already
 * written. A re-ask in particular CANNOT be captured in the request path at
 * all — it is a statement about a question that has not been asked yet at the
 * moment the first one is answered.
 *
 * So the detector is a sweep over the ledger, and `dedupe_key` is what makes
 * that safe: re-running it inserts nothing new. That also means it is correct
 * to run from a laptop, from a cron, or twice by mistake.
 *
 * ── IT REFUSES A WRONG TARGET, AND IT ONLY WRITES ITS OWN TABLE ─────────────
 *
 * `v2Client()` is imported from `corpus-measure.mjs` rather than copied, so the
 * project-ref assertion CLAUDE.md requires is the same one every other script
 * in this tree makes. Everything else it touches, it reads.
 */
import { pathToFileURL } from "node:url";
import { loadEnvLocal, v2Client, selectAll } from "./corpus-measure.mjs";
import {
  detectAll,
  normaliseQuestion,
  SIGNAL_TYPES,
  REASK_WINDOW_MINUTES,
  REASK_MIN_SIMILARITY,
} from "../lib/brain/signal-detect.ts";

/**
 * How close in time a `lark_events` row has to be to a conversation before its
 * `sender_id` is accepted as that conversation's asker.
 *
 * The webhook writes the event, answers, then writes the conversation, so the
 * gap is one reasoner round-trip. Measured p90 latency is 38s; two minutes
 * leaves headroom without reaching the next question. Only an UNAMBIGUOUS
 * match counts — several senders inside the window means the identity is not
 * recovered, and the row keeps a null asker rather than a plausible one.
 */
const LARK_MATCH_WINDOW_MS = 120_000;

/**
 * Recover the asker for conversations the ask route never resolved to an
 * employee: 26 of the 64 human rows, all of them Lark.
 *
 * THIS IS AN INFERENCE AND IS LABELLED AS ONE. It matches on the normalised
 * question plus a two-minute window, which is a second thing standing in for a
 * first — the shape CLAUDE.md warns about, where a detector silently stops
 * working when the second thing is tidied away. Two things keep it honest:
 * the result lands in `asker_hint`, a different column from a resolved
 * `asked_by_employee_id`, so no reader has to guess; and the sweep reports the
 * recovery rate every run, so the day it stops working is the day it prints a
 * smaller number rather than the day a signal quietly disappears.
 *
 * **The real fix is upstream** and is not in this lane: `/api/brain/ask` writes
 * `requested_by_employee_id: employee?.id ?? null` and the Lark webhook does
 * not always resolve one. See the final note in this file.
 */
function buildLarkHintResolver(larkEvents) {
  const byKey = new Map();
  for (const e of larkEvents) {
    const k = normaliseQuestion(e.question);
    if (!k || !e.sender_id) continue;
    const list = byKey.get(k) ?? [];
    list.push(e);
    byKey.set(k, list);
  }
  return (c) => {
    if (c.requested_by_employee_id) return null;
    const cands = (byKey.get(normaliseQuestion(c.question)) ?? []).filter(
      (e) => Math.abs(Date.parse(e.created_at) - Date.parse(c.created_at)) <= LARK_MATCH_WINDOW_MS
    );
    const senders = [...new Set(cands.map((e) => e.sender_id))];
    return senders.length === 1 ? senders[0] : null;
  };
}

export async function loadLedger(sb) {
  const conversations = await selectAll(
    sb,
    "ai_conversations",
    "id, question, answer, source, channel, channel_key, requested_by_employee_id, created_at"
  );
  const toolCalls = await selectAll(
    sb,
    "tool_calls",
    "id, conversation_id, tool_name, ok, result_rows, arguments, created_at"
  );
  const refusals = await selectAll(
    sb,
    "access_refusals",
    "id, created_at, channel, reason, employee_id, identity_hint"
  );
  const larkEvents = await selectAll(sb, "lark_events", "event_id, created_at, sender_id, question", "created_at");
  return { conversations, toolCalls, refusals, larkEvents };
}

/** Counts, split the way the summary view splits them, for the console and the eval. */
export function tally(signals) {
  const byType = Object.fromEntries(SIGNAL_TYPES.map((t) => [t, 0]));
  const bySourceType = new Map();
  for (const s of signals) {
    byType[s.signal_type] = (byType[s.signal_type] ?? 0) + 1;
    const k = `${s.signal_type} / ${s.asked_by_source ?? "unknown"}`;
    bySourceType.set(k, (bySourceType.get(k) ?? 0) + 1);
  }
  return { total: signals.length, byType, bySourceType: Object.fromEntries([...bySourceType].sort()) };
}

async function main() {
  const argv = process.argv.slice(2);
  const dryRun = argv.includes("--dry-run");
  const backfill = argv.includes("--backfill");
  const asJson = argv.includes("--json");
  const env = loadEnvLocal();
  const sb = v2Client(env);

  const ledger = await loadLedger(sb);
  const hintOf = buildLarkHintResolver(ledger.larkEvents);
  const signals = detectAll({
    conversations: ledger.conversations,
    toolCalls: ledger.toolCalls,
    refusals: ledger.refusals,
    askerHintOf: hintOf,
  });
  const t = tally(signals);

  const recovered = ledger.conversations.filter((c) => !c.requested_by_employee_id && hintOf(c)).length;
  const unresolved = ledger.conversations.filter((c) => !c.requested_by_employee_id).length;

  // Does the table exist yet? `supabase db push` is a separate, manual step, so
  // this script must say "not applied" rather than throw something that reads
  // like a bug in the detector.
  const probe = await sb.from("learning_signals").select("id, origin", { count: "exact" }).limit(1);
  const tableMissing = !!probe.error && /does not exist|could not find the (table|relation)/i.test(probe.error.message);
  if (probe.error && !tableMissing) throw new Error(`learning_signals: ${probe.error.message}`);
  const existing = tableMissing ? null : (probe.count ?? 0);

  if (asJson) {
    console.log(JSON.stringify({ ...t, existingRows: existing, tableMissing, signals }, null, 2));
    return;
  }

  console.log(`\nlearning_signals sweep — ${new Date().toISOString()}`);
  console.log(`  ledger: ${ledger.conversations.length} conversations, ${ledger.toolCalls.length} tool calls, ${ledger.refusals.length} refusals`);
  console.log(`  re-ask window ${REASK_WINDOW_MINUTES}m, similarity floor ${REASK_MIN_SIMILARITY}`);
  console.log(`  asker recovered from lark_events for ${recovered} of ${unresolved} conversations with no employee id\n`);

  console.log("DETECTED");
  for (const type of SIGNAL_TYPES) {
    const n = t.byType[type] ?? 0;
    console.log(`  ${type.padEnd(10)} ${String(n).padStart(4)}${n === 0 ? "   NOT EXERCISED — no rows, which is not a pass" : ""}`);
  }
  console.log("\n  by type and who asked");
  for (const [k, v] of Object.entries(t.bySourceType)) console.log(`    ${k.padEnd(28)} ${v}`);

  if (tableMissing) {
    console.log("\n  learning_signals does not exist — migration 0119 is not applied. Nothing written.");
    console.log("  Re-run without --dry-run once it is.");
    return;
  }
  if (dryRun) {
    console.log(`\n  --dry-run: nothing written. The table holds ${existing} row(s).`);
    return;
  }

  // A backfill can only ever be the FIRST pass. Allowing a second one would let
  // rows detected live be re-stamped as archaeology, which is the exact
  // distinction `origin` exists to keep.
  if (backfill && existing > 0) {
    console.error(`REFUSING: --backfill on a table that already holds ${existing} row(s). Run without the flag.`);
    process.exitCode = 2;
    return;
  }

  const origin = backfill ? "backfill" : "sweep";
  const rows = signals.map((s) => ({ ...s, origin }));

  // Upsert on the unique key, ignoring duplicates: a row already recorded keeps
  // its original `origin` and `detected_at`. Re-running must not restamp
  // history — that is the same failure as a backfill masquerading as live
  // capture, one run later.
  let written = 0;
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    const { data, error } = await sb
      .from("learning_signals")
      .upsert(chunk, { onConflict: "dedupe_key", ignoreDuplicates: true })
      .select("id");
    if (error) throw new Error(`insert learning_signals: ${error.message}`);
    written += data?.length ?? 0;
  }

  const after = await sb.from("learning_signals").select("id", { count: "exact", head: true });
  if (after.error) throw new Error(`count learning_signals: ${after.error.message}`);
  console.log(`\n  origin=${origin}: ${written} new row(s) written, ${rows.length - written} already present.`);
  console.log(`  learning_signals now holds ${after.count} row(s).`);

  const summary = await sb.from("v_learning_signal_summary").select("*");
  if (summary.error) throw new Error(`v_learning_signal_summary: ${summary.error.message}`);
  console.log("\nv_learning_signal_summary");
  for (const r of summary.data ?? []) {
    console.log(`  ${r.signal_type.padEnd(10)} ${r.origin.padEnd(9)} ${String(r.asked_by_source).padEnd(9)} ${String(r.signals).padStart(4)} signals`);
  }
}

/**
 * NOT AN EDIT THIS LANE OWNS, RECORDED SO IT IS NOT LOST.
 *
 * `/api/brain/ask/route.ts:664` writes `requested_by_employee_id: employee?.id
 * ?? null`, and it lands null on 26 of the 64 human Lark conversations. The
 * identity IS known at that point — the Lark webhook passes the asker's
 * `open_id` and the whitelist check has already resolved it — so this is a
 * value being dropped rather than one that does not exist. Fixing it there
 * deletes `buildLarkHintResolver` and the `asker_hint` column's only producer.
 */

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
