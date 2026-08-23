#!/usr/bin/env node
/**
 * THE QUEUE, PER STATE, FROM THE CLI. §13 — the table ships with its reader.
 *
 * ROADMAP 16.A.10, migration 0112. `/admin/renewals` is the screen; this is the
 * same figures without a browser, which is how the queue gets checked by
 * anything that cannot open one — a session verifying its own work, a cron, a
 * person on a phone.
 *
 *   node scripts/renewal-report.mjs             # the queue
 *   node scripts/renewal-report.mjs --json
 *   node scripts/renewal-report.mjs --state open --limit 40
 *   node scripts/renewal-report.mjs --vocabulary   # the translation table
 *
 * ── IT READS THE VIEW, NOT THE TABLE ────────────────────────────────────────
 *
 * `v_renewal_queue` owns the fold from (`status`, `source_removed_at`) to one
 * `queue_state`, so this and the admin screen cannot end up disagreeing about
 * which renewals are outstanding. That is 0067's lesson stated as a rule: the
 * READ PATHS are the dangerous half of a soft delete, not the column.
 *
 * ── AN EMPTY QUEUE IS `NOT EXERCISED`, NEVER A PASS ─────────────────────────
 *
 * Zero rows proves nothing about a queue. It is reported as NOT EXERCISED with
 * a non-zero exit, the same verdict `corpus_runs.verdict` carries and for the
 * same reason: an empty row cannot corroborate.
 */
import { pathToFileURL } from "node:url";
import { loadEnvLocal, v2Client, selectAll } from "./corpus-measure.mjs";
import {
  STATE_ORDER,
  STATE_LABEL,
  OUTCOME_ORDER,
  OUTCOME_LABEL,
  OUTCOME_MEANING,
  NOTE_RULES,
} from "../lib/brain/renewal-vocabulary.ts";

const VIEW_COLUMNS =
  "id, service_line_id, due_on, days_until_due, client_id, client_name, domain, line_type, " +
  "description, plan_name, provider, price, currency, line_expires_at, line_renew_note, " +
  "line_source_deleted_at, status, outcome, outcome_at, outcome_recorded_at, outcome_source, " +
  "kept, source_note, source_removed_at, owner_name, note, opened_at, closed_at, last_seen_at, " +
  "queue_state";

const isMissingRelation = (error) =>
  ["42P01", "PGRST205", "PGRST202"].includes(error?.code) ||
  /does not exist|could not find the (table|relation)/i.test(error?.message ?? "");

/** Pure: everything the report prints, from a set of view rows. */
export function summariseQueue(rows) {
  const byState = new Map(STATE_ORDER.map((s) => [s, 0]));
  const byOutcome = new Map(OUTCOME_ORDER.map((o) => [o, 0]));
  let kept = 0;
  let lost = 0;
  let outcomeDated = 0;
  const bySource = new Map();

  for (const r of rows) {
    byState.set(r.queue_state, (byState.get(r.queue_state) ?? 0) + 1);
    if (r.outcome) {
      byOutcome.set(r.outcome, (byOutcome.get(r.outcome) ?? 0) + 1);
      if (r.kept === true) kept += 1;
      if (r.kept === false) lost += 1;
      if (r.outcome_at) outcomeDated += 1;
      bySource.set(r.outcome_source, (bySource.get(r.outcome_source) ?? 0) + 1);
    }
  }

  const decided = kept + lost;
  const working = rows.filter((r) => r.queue_state !== "closed" && r.queue_state !== "source_removed");
  const overdue = working.filter((r) => (r.days_until_due ?? 0) < 0);

  /* Evidence that a renewal happened and nobody wrote it down: the line's
     expiry has moved past the cycle this row was opened for. Counted and shown;
     NEVER turned into an outcome, because inferring the outcome from the value
     that moved because of the outcome is the circular reasoning 0112 replaces. */
  const movedOn = working.filter(
    (r) => r.line_expires_at && r.due_on && r.line_expires_at > r.due_on
  );

  return {
    total: rows.length,
    byState,
    byOutcome,
    kept,
    lost,
    decided,
    keptRate: decided ? kept / decided : null,
    outcomeDated,
    bySource,
    working: working.length,
    overdue: overdue.length,
    movedOn: movedOn.length,
    verdict: rows.length === 0 ? "NOT_EXERCISED" : "OK",
  };
}

function printVocabulary() {
  console.log(`\nTHE TRANSLATION TABLE — ${Object.keys(NOTE_RULES).length} renew_note values`);
  console.log(`  ${"note".padEnd(22)} ${"seen".padStart(5)}  ${"maps to".padEnd(22)} kind`);
  const rows = Object.entries(NOTE_RULES).sort((a, b) => b[1].seen - a[1].seen);
  for (const [key, rule] of rows) {
    const target = rule.outcome ?? rule.status;
    const kind = rule.outcome ? "outcome (closes a due cycle)" : "status (where the work stands)";
    console.log(`  ${key.padEnd(22)} ${String(rule.seen).padStart(5)}  ${String(target).padEnd(22)} ${kind}`);
  }
  console.log(`\nWHY, one line each — argue with these rather than the code`);
  for (const [key, rule] of rows) console.log(`  ${key}\n      ${rule.why}`);
  console.log("");
}

function pad(s, n) {
  const v = String(s ?? "");
  return v.length > n ? v.slice(0, n - 1) + "…" : v.padEnd(n);
}

async function main() {
  if (process.argv.includes("--vocabulary")) {
    printVocabulary();
    return;
  }

  const json = process.argv.includes("--json");
  const stateIdx = process.argv.indexOf("--state");
  const wanted = stateIdx !== -1 ? process.argv[stateIdx + 1] : null;
  const limitIdx = process.argv.indexOf("--limit");
  const limit = limitIdx !== -1 ? Number(process.argv[limitIdx + 1]) || 25 : 25;

  const sb = v2Client(loadEnvLocal());

  let rows;
  try {
    rows = await selectAll(sb, "v_renewal_queue", VIEW_COLUMNS, "due_on");
  } catch (err) {
    const message = String(err?.message ?? err);
    if (isMissingRelation({ message })) {
      console.log(
        "\nNOT EXERCISED — `v_renewal_queue` does not exist in this project.\n" +
          "  supabase/migrations/0112_renewal_queue.sql has not been applied yet.\n" +
          "  `node scripts/renewal-seed.mjs` still measures the classification against\n" +
          "  live service_lines; only the stored queue is missing.\n"
      );
      process.exitCode = 3;
      return;
    }
    throw err;
  }

  const s = summariseQueue(rows);

  if (json) {
    console.log(
      JSON.stringify(
        {
          ...s,
          byState: Object.fromEntries(s.byState),
          byOutcome: Object.fromEntries(s.byOutcome),
          bySource: Object.fromEntries(s.bySource),
        },
        null,
        2
      )
    );
    if (s.verdict === "NOT_EXERCISED") process.exitCode = 3;
    return;
  }

  console.log(`\nRENEWAL QUEUE — ${s.total} cycles`);
  if (s.verdict === "NOT_EXERCISED") {
    console.log(
      "\nNOT EXERCISED — the table exists and holds nothing. A queue with zero rows\n" +
        "  proves nothing, so this is not a pass. Run `node scripts/renewal-seed.mjs --apply`.\n"
    );
    process.exitCode = 3;
    return;
  }

  console.log(`\nBY STATE`);
  for (const state of STATE_ORDER) {
    const n = s.byState.get(state) ?? 0;
    console.log(`  ${STATE_LABEL[state].padEnd(20)} ${String(n).padStart(5)}`);
  }
  console.log(`  ${"".padEnd(20)} ${String(s.total).padStart(5)}   cycles`);
  console.log(`  ${s.overdue} of the ${s.working} still-open cycles are already past their due date.`);

  console.log(`\nOUTCOMES — ground truth for 16.E.10`);
  if (!s.decided) {
    console.log(`  none recorded. NOT EXERCISED for outcome learning.`);
  } else {
    for (const outcome of OUTCOME_ORDER) {
      const n = s.byOutcome.get(outcome) ?? 0;
      if (!n) continue;
      console.log(`  ${OUTCOME_LABEL[outcome].padEnd(24)} ${String(n).padStart(5)}   ${OUTCOME_MEANING[outcome]}`);
    }
    console.log(
      `\n  kept ${s.kept} of ${s.decided} decided cycles` +
        ` (${((s.keptRate ?? 0) * 100).toFixed(1)}%). ` +
        `The denominator is DECIDED cycles, not all ${s.total} —\n` +
        `  a retention rate over rows nobody has looked at yet is the defect 16.A.9 is about.`
    );
    console.log(
      `  outcome_at is set on ${s.outcomeDated} of ${s.decided}. The rest were read off a Lark note,\n` +
        `  which carries no date, and say so rather than borrowing one from an expiry that moved.`
    );
    console.log(`  by source: ${[...s.bySource].map(([k, v]) => `${k} ${v}`).join(", ")}`);
  }

  if (s.movedOn) {
    console.log(
      `\n${s.movedOn} OPEN cycles whose line has since been given a later expiry — somebody almost\n` +
        `  certainly renewed and did not record it. Shown, never harvested: an expiry that moved\n` +
        `  is the circular evidence this table exists to replace.`
    );
  }

  const listed = rows
    .filter((r) => (wanted ? r.queue_state === wanted : r.queue_state !== "closed"))
    .sort((a, b) => String(a.due_on).localeCompare(String(b.due_on)))
    .slice(0, limit);

  console.log(
    `\n${wanted ? STATE_LABEL[wanted] ?? wanted : "OUTSTANDING"} — first ${listed.length}` +
      ` (--state <${STATE_ORDER.join("|")}> --limit N)`
  );
  console.log(
    `  ${pad("due", 11)} ${"days".padStart(5)}  ${pad("client", 26)} ${pad("domain", 26)} ` +
      `${pad("type", 9)} ${pad("state", 16)} lark note`
  );
  for (const r of listed) {
    console.log(
      `  ${pad(r.due_on, 11)} ${String(r.days_until_due ?? "").padStart(5)}  ${pad(r.client_name, 26)} ` +
        `${pad(r.domain, 26)} ${pad(r.line_type, 9)} ${pad(STATE_LABEL[r.queue_state] ?? r.queue_state, 16)} ` +
        `${r.source_note ?? "—"}`
    );
  }
  console.log("");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
