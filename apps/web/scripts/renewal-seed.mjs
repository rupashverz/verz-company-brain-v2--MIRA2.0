#!/usr/bin/env node
/**
 * OPEN RENEWAL CYCLES FROM REAL EXPIRING LINES, AND CLASSIFY WHAT LARK ALREADY
 * SAYS ABOUT THEM.
 *
 * ROADMAP 16.A.10, migration 0112. `renewal-measure.mjs` says what the database
 * contains; `lib/brain/renewal-vocabulary.ts` says what each word means; this
 * turns the two into rows in `renewal_queue`.
 *
 *   node scripts/renewal-seed.mjs                 # DRY RUN — writes nothing
 *   node scripts/renewal-seed.mjs --apply         # writes
 *   node scripts/renewal-seed.mjs --json          # machine-readable plan
 *   node scripts/renewal-seed.mjs --horizon 180 --lookback 365
 *
 * ── DRY RUN IS THE DEFAULT, DELIBERATELY ────────────────────────────────────
 *
 * Everything except the INSERT/UPDATE happens either way, so the per-state
 * counts a dry run prints are real measurements of live data, not a rehearsal.
 * That matters more than usual here: the classification is where every
 * judgement in 16.A.10 lives, and it should be readable before it is written.
 *
 * ── WHAT IT WILL NOT DO ─────────────────────────────────────────────────────
 *
 * * **It never writes to `service_lines`.** Rules S6 and S7. Not the note, not
 *   the status, not a flag saying "queued". A one-off fix the Lark sync undoes
 *   is not a fix, and the queue is a separate table precisely so it can hold
 *   what the Base cannot.
 * * **It never overwrites a `console` outcome.** A person who recorded what
 *   happened outranks a word read off a synced column. The seeder can open,
 *   re-classify and reopen `lark_note` rows all day; it stops at a human one.
 * * **It never infers an outcome from a moved expiry.** If a line's
 *   `expires_at` has moved past the cycle this row was opened for, that is
 *   strong evidence somebody renewed — and it is reported as a prompt for a
 *   person, never harvested. Inferring the outcome from the value that moved
 *   because of the outcome is the circular reasoning 0112 exists to replace.
 * * **It refuses a project that is not v2**, via `v2Client()` — imported from
 *   `corpus-measure.mjs` rather than copied, so there is one implementation of
 *   "am I pointed at the right database".
 *
 * ── THE TOMBSTONE SWEEP ─────────────────────────────────────────────────────
 *
 * Cycles are opened only from LIVE lines — the same filter `v_service_expiry`
 * applies (0067). Separately, every existing queue row is checked against its
 * line's `source_deleted_at` and `renewal_queue.source_removed_at` is set or
 * CLEARED to match. Status and outcome are never touched by that sweep: a
 * record vanishing from a Base is not an observation about a renewal, and 0067
 * clears the tombstone if the record reappears, so this must be reversible.
 */
import { pathToFileURL } from "node:url";
import { loadEnvLocal, v2Client, selectAll } from "./corpus-measure.mjs";
import { sgToday, shiftDays, SERVICE_LINE_COLUMNS } from "./renewal-measure.mjs";
import { classifyNote, STATE_ORDER, OUTCOME_ORDER } from "../lib/brain/renewal-vocabulary.ts";

export const QUEUE_COLUMNS =
  "id, service_line_id, due_on, client_id, client_name_at_open, domain_at_open, line_type, " +
  "status, outcome, outcome_at, outcome_recorded_at, outcome_source, kept, source_note, " +
  "source_note_key, owner_employee_id, note, source_removed_at, opened_at, closed_at, last_seen_at";

/**
 * "The table is not there yet."
 *
 * PostgREST does NOT return Postgres's `42P01` for an unknown table: it never
 * reaches the database, because the relation is missing from its schema cache,
 * and answers `PGRST205 — Could not find the table 'public.x' in the schema
 * cache`. Both are matched, plus the message, because a checker that only knew
 * about 42P01 would have re-raised a missing migration as a crash — which is
 * exactly what it did on the first run of this script.
 */
const MISSING_TABLE_CODES = new Set(["42P01", "PGRST205", "PGRST202"]);
const isMissingTable = (error) =>
  MISSING_TABLE_CODES.has(error?.code) ||
  /does not exist|could not find the table/i.test(error?.message ?? "");

/**
 * Build the plan. PURE — takes rows, returns what would be written.
 *
 * Exported so `evals/renewal-queue.mjs` can exercise the classification against
 * fixtures with no database at all, the way `corpus-run.mjs` reuses
 * `buildCorpus`. A judgement that can only be tested by writing to a table is a
 * judgement nobody tests.
 */
export function buildPlan(
  lines,
  existingRows,
  { today, lookback = 90, horizon = 90, clientNames = new Map() } = {}
) {
  const from = shiftDays(today, -lookback);
  const to = shiftDays(today, horizon);

  const byKey = new Map();
  for (const r of existingRows ?? []) byKey.set(`${r.service_line_id}|${r.due_on}`, r);

  const inWindow = (r) => r.expires_at && r.expires_at >= from && r.expires_at <= to;
  const live = lines.filter((r) => r.source_deleted_at === null);

  const inserts = [];
  const updates = [];
  const skippedHuman = [];
  const unknownNotes = new Map();
  const deferred = [];

  for (const line of live.filter(inWindow)) {
    const dueOn = line.expires_at;
    const isDue = dueOn <= today;
    const c = classifyNote(line.renew_note, isDue);

    if (!c.known) unknownNotes.set(c.key, (unknownNotes.get(c.key) ?? 0) + 1);
    if (c.deferredToEarlierCycle) deferred.push({ line, classification: c });

    const closed = c.status === "closed";
    const desired = {
      service_line_id: line.id,
      due_on: dueOn,
      client_id: line.client_id,
      // The client's name AS IT IS NOW, frozen onto the row. The view still
      // coalesces the live name first, so a rename shows through on open work;
      // this is what keeps a closed row readable after a merge or a rename.
      client_name_at_open: clientNames.get(line.client_id) ?? line.parent_company_name ?? null,
      domain_at_open: line.domain_linked ?? line.domain_from_description ?? null,
      line_type: line.line_type,
      status: c.status,
      outcome: closed ? c.outcome : null,
      // NEVER a date we do not have. Nothing in the source carries one:
      // `last_purchased_at` is empty on all 6,219 rows, and `renew_note` is a
      // bare word. `outcome_recorded_at` says when we wrote it down instead.
      outcome_at: null,
      outcome_source: closed ? "lark_note" : null,
      source_note: line.renew_note ?? null,
      source_note_key: c.key || null,
    };

    const existing = byKey.get(`${line.id}|${dueOn}`);
    if (!existing) {
      inserts.push({ desired, classification: c, line });
      continue;
    }

    // A PERSON OUTRANKS A SYNCED COLUMN. Nothing below this line touches a row
    // somebody filled in through the console.
    if (existing.outcome_source === "console") {
      skippedHuman.push({ existing, desired });
      continue;
    }

    const changed =
      existing.status !== desired.status ||
      (existing.outcome ?? null) !== desired.outcome ||
      (existing.source_note ?? null) !== desired.source_note;

    updates.push({ id: existing.id, desired, changed, existing, classification: c });
  }

  // ---- the tombstone sweep, both directions (0067's rule, applied here) ----
  const lineById = new Map(lines.map((l) => [l.id, l]));
  const toMarkRemoved = [];
  const toRestore = [];
  const orphaned = [];
  for (const row of existingRows ?? []) {
    const line = lineById.get(row.service_line_id);
    if (!line) {
      // The line is not merely tombstoned, it is gone from the table entirely.
      // 0067 says that should not happen; reported rather than acted on.
      orphaned.push(row);
      continue;
    }
    const gone = line.source_deleted_at !== null;
    if (gone && !row.source_removed_at) toMarkRemoved.push(row);
    if (!gone && row.source_removed_at) toRestore.push(row);
  }

  // How many cycles the sweep WOULD have to mark if these rows existed — the
  // honest way to size a path that has nothing to act on at first seed.
  const tombstonedInWindow = lines.filter((r) => r.source_deleted_at !== null && inWindow(r)).length;

  /* Open cycles whose line has since moved past its due date. Evidence that
     somebody renewed and did not record it. REPORTED, never harvested.

     COMPUTED OVER EVERY EXISTING ROW, NOT OVER `updates`, and the first version
     was wrong in exactly the way that mattered: a renewal pushes the expiry a
     year out, which takes the line OUT of the ±90-day window, so it never
     reaches the classification loop and the signal was empty by construction —
     precisely for the renewals it exists to catch. Found by the fixture in
     `evals/renewal-queue.mjs`, which is the whole reason that fixture is there. */
  const movedOn = (existingRows ?? []).filter((row) => {
    if (row.status === "closed" || row.source_removed_at) return false;
    const line = lineById.get(row.service_line_id);
    return Boolean(line?.expires_at && line.expires_at > row.due_on);
  });

  return {
    today,
    window: { from, to, lookback, horizon },
    inserts,
    updates,
    skippedHuman,
    toMarkRemoved,
    toRestore,
    orphaned,
    deferred,
    movedOn,
    unknownNotes: [...unknownNotes.entries()].sort((a, b) => b[1] - a[1]),
    tombstonedInWindow,
    counts: {
      serviceLines: lines.length,
      live: live.length,
      liveInWindow: live.filter(inWindow).length,
      existingRows: (existingRows ?? []).length,
    },
  };
}

/** Per-state and per-outcome tallies over the rows the plan would leave behind. */
export function tally(plan) {
  const byState = new Map(STATE_ORDER.map((s) => [s, 0]));
  const byOutcome = new Map(OUTCOME_ORDER.map((o) => [o, 0]));
  const rows = [
    ...plan.inserts.map((i) => i.desired),
    ...plan.updates.map((u) => u.desired),
  ];
  for (const r of rows) {
    byState.set(r.status, (byState.get(r.status) ?? 0) + 1);
    if (r.outcome) byOutcome.set(r.outcome, (byOutcome.get(r.outcome) ?? 0) + 1);
  }
  // source_removed is a fold in the view, not a status; counted from the sweep.
  byState.set("source_removed", plan.toMarkRemoved.length);
  return { byState, byOutcome, total: rows.length };
}

async function readExisting(sb) {
  const { data, error } = await sb.from("renewal_queue").select(QUEUE_COLUMNS).limit(1);
  if (error) {
    if (isMissingTable(error)) return null;
    throw new Error(`renewal_queue read failed: ${error.message} (${error.code ?? "no code"})`);
  }
  // The table is there; now read all of it past the 1000-row cap.
  void data;
  return await selectAll(sb, "renewal_queue", QUEUE_COLUMNS, "due_on");
}

async function writePlan(sb, plan) {
  const now = new Date().toISOString();
  let inserted = 0;
  let updated = 0;

  const rows = plan.inserts.map(({ desired }) => ({
    ...desired,
    outcome_recorded_at: desired.outcome ? now : null,
    closed_at: desired.outcome ? now : null,
    last_seen_at: now,
  }));
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    // `.select("id")` so the count is what LANDED, not what was offered. With
    // ignoreDuplicates a concurrent run's rows come back silently skipped, and
    // reporting the chunk length would call that a successful insert — the same
    // shape as counting a swallowed PostgREST error as "no rows".
    const { data, error } = await sb
      .from("renewal_queue")
      .upsert(chunk, { onConflict: "service_line_id,due_on", ignoreDuplicates: true })
      .select("id");
    if (error) throw new Error(`insert failed at ${i}: ${error.message}`);
    inserted += (data ?? []).length;
  }

  for (const u of plan.updates) {
    const patch = u.changed
      ? {
          ...u.desired,
          outcome_recorded_at: u.desired.outcome ? (u.existing.outcome_recorded_at ?? now) : null,
          closed_at: u.desired.outcome ? (u.existing.closed_at ?? now) : null,
          last_seen_at: now,
        }
      : { last_seen_at: now };
    const { error } = await sb.from("renewal_queue").update(patch).eq("id", u.id);
    if (error) throw new Error(`update ${u.id} failed: ${error.message}`);
    if (u.changed) updated += 1;
  }

  // The sweep. Status and outcome are untouched in BOTH directions — that is
  // the whole reason source_removed_at is its own column and not a status.
  for (const r of plan.toMarkRemoved) {
    const { error } = await sb
      .from("renewal_queue")
      .update({ source_removed_at: now })
      .eq("id", r.id);
    if (error) throw new Error(`tombstone ${r.id} failed: ${error.message}`);
  }
  for (const r of plan.toRestore) {
    const { error } = await sb
      .from("renewal_queue")
      .update({ source_removed_at: null })
      .eq("id", r.id);
    if (error) throw new Error(`restore ${r.id} failed: ${error.message}`);
  }

  return { inserted, updated, removed: plan.toMarkRemoved.length, restored: plan.toRestore.length };
}

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1 || !process.argv[i + 1]) return fallback;
  const n = Number(process.argv[i + 1]);
  return Number.isFinite(n) ? n : fallback;
}

async function main() {
  const apply = process.argv.includes("--apply");
  const json = process.argv.includes("--json");
  const lookback = arg("lookback", 90);
  const horizon = arg("horizon", 90);

  const sb = v2Client(loadEnvLocal());
  const today = sgToday();

  const lines = await selectAll(sb, "service_lines", SERVICE_LINE_COLUMNS, "id");
  const clientNames = new Map(
    (await selectAll(sb, "clients", "id, name", "id")).map((c) => [c.id, c.name])
  );
  const existing = await readExisting(sb);

  if (existing === null) {
    // NOT a crash and not a pass. The migration has not been applied yet, which
    // is a normal state for a lane that writes the .sql and does not push it.
    const plan = buildPlan(lines, [], { today, lookback, horizon, clientNames });
    const t = tally(plan);
    if (json) {
      console.log(JSON.stringify({ tableExists: false, plan: summarise(plan, t) }, null, 2));
      return;
    }
    report(plan, t, { apply: false, tableExists: false });
    console.log(
      "\nTABLE NOT PRESENT — `renewal_queue` does not exist in this project yet.\n" +
        "  supabase/migrations/0112_renewal_queue.sql has not been applied. The plan above\n" +
        "  is a real measurement of live service_lines; the WRITE path is NOT EXERCISED.\n" +
        "  Apply 0112, then re-run with --apply.\n"
    );
    process.exitCode = 3;
    return;
  }

  const plan = buildPlan(lines, existing, { today, lookback, horizon, clientNames });
  const t = tally(plan);

  if (apply) {
    const wrote = await writePlan(sb, plan);
    if (json) {
      console.log(JSON.stringify({ tableExists: true, wrote, plan: summarise(plan, t) }, null, 2));
      return;
    }
    report(plan, t, { apply: true, tableExists: true });
    console.log(
      `\nWROTE  inserted ${wrote.inserted}  updated ${wrote.updated}  ` +
        `tombstoned ${wrote.removed}  restored ${wrote.restored}\n`
    );
    return;
  }

  if (json) {
    console.log(JSON.stringify({ tableExists: true, plan: summarise(plan, t) }, null, 2));
    return;
  }
  report(plan, t, { apply: false, tableExists: true });
  console.log("\nDRY RUN — nothing was written. Re-run with --apply.\n");
}

function summarise(plan, t) {
  return {
    today: plan.today,
    window: plan.window,
    counts: plan.counts,
    inserts: plan.inserts.length,
    updates: plan.updates.length,
    updatesChanged: plan.updates.filter((u) => u.changed).length,
    skippedHuman: plan.skippedHuman.length,
    toMarkRemoved: plan.toMarkRemoved.length,
    toRestore: plan.toRestore.length,
    orphaned: plan.orphaned.length,
    deferred: plan.deferred.length,
    movedOn: plan.movedOn.length,
    tombstonedInWindow: plan.tombstonedInWindow,
    unknownNotes: plan.unknownNotes,
    byState: Object.fromEntries(t.byState),
    byOutcome: Object.fromEntries(t.byOutcome),
  };
}

function report(plan, t, { apply, tableExists }) {
  const w = plan.window;
  console.log(
    `\nRENEWAL QUEUE — ${apply ? "APPLY" : "DRY RUN"}   Singapore today ${plan.today}` +
      `   window [${w.from}, ${w.to}]  (-${w.lookback}d / +${w.horizon}d)`
  );
  console.log(
    `service_lines ${plan.counts.serviceLines}  live ${plan.counts.live}  ` +
      `live+dated in window ${plan.counts.liveInWindow}  existing queue rows ${plan.counts.existingRows}` +
      (tableExists ? "" : "   (table absent)")
  );

  console.log(`\nCYCLES BY STATE — what the queue would hold`);
  let sum = 0;
  for (const [state, n] of t.byState) {
    if (state === "source_removed") continue;
    sum += n;
    console.log(`  ${state.padEnd(18)} ${String(n).padStart(5)}`);
  }
  console.log(`  ${"".padEnd(18)} ${String(sum).padStart(5)}   cycles`);

  console.log(`\nOUTCOMES RECORDED — closed cycles only`);
  const closed = [...t.byOutcome.values()].reduce((a, b) => a + b, 0);
  if (!closed) {
    console.log(`  none. NOT EXERCISED — no cycle in this window has come due with an outcome-bearing note.`);
  } else {
    for (const [outcome, n] of t.byOutcome) {
      if (!n) continue;
      console.log(`  ${outcome.padEnd(20)} ${String(n).padStart(5)}`);
    }
    console.log(`  ${"".padEnd(20)} ${String(closed).padStart(5)}   closed`);
    console.log(
      `  outcome_at set on 0 of ${closed}: nothing in the source carries a renewal date\n` +
        `  (service_lines.last_purchased_at is empty on all ${plan.counts.serviceLines} rows).`
    );
  }

  console.log(`\nJUDGEMENTS THIS RUN MADE, so they can be argued with`);
  console.log(
    `  ${String(plan.deferred.length).padStart(5)} cycles carry an outcome word but are NOT due yet, so the word is\n` +
      `        about the PREVIOUS cycle. Left open, note kept in source_note.`
  );
  console.log(
    `  ${String(plan.movedOn.length).padStart(5)} open cycles whose line has since moved past due_on — evidence somebody\n` +
      `        renewed and did not record it. Shown, never harvested into outcome.`
  );
  console.log(
    `  ${String(plan.skippedHuman.length).padStart(5)} rows left alone because a person recorded the outcome in the console.`
  );
  if (plan.unknownNotes.length) {
    console.log(`  ${String(plan.unknownNotes.length).padStart(5)} note values not in the vocabulary — carried as open, never guessed:`);
    for (const [k, n] of plan.unknownNotes) console.log(`          "${k}" x${n}`);
  } else {
    console.log(`      0 unrecognised note values — all eighteen are accounted for.`);
  }

  console.log(`\nTOMBSTONE SWEEP (rule S7 — service_lines is never written to)`);
  console.log(`  ${String(plan.toMarkRemoved.length).padStart(5)} queue rows whose line is now absent from the Lark Base -> source_removed_at set`);
  console.log(`  ${String(plan.toRestore.length).padStart(5)} whose line came back -> source_removed_at cleared, status untouched`);
  console.log(`  ${String(plan.orphaned.length).padStart(5)} queue rows whose line has vanished from the table entirely (0067 says: none)`);
  console.log(
    `  ${String(plan.tombstonedInWindow).padStart(5)} tombstoned lines fall inside this window and are NOT queued at all —\n` +
      `        cycles open only from live lines, the same filter v_service_expiry uses.`
  );

  console.log(`\nWRITE PLAN`);
  console.log(`  insert ${plan.inserts.length}   update ${plan.updates.filter((u) => u.changed).length} changed of ${plan.updates.length} seen`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
