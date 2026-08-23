#!/usr/bin/env node
/**
 * THE RENEWAL QUEUE'S JUDGEMENTS, TESTED WHERE LIVE DATA CANNOT REACH THEM.
 *
 * ROADMAP 16.A.10, migration 0112.
 *
 *   npm run eval:renewals            # self-test, then the live queue if present
 *   node evals/renewal-queue.mjs --self-test   # no credentials, no network
 *
 * ── WHY MOST OF THIS IS FIXTURES ────────────────────────────────────────────
 *
 * Three of the queue's rules cannot be exercised by seeding from today's
 * database, and they are the three most likely to be got wrong:
 *
 *   THE TOMBSTONE SWEEP.       Measured 2026-08-24: **0 tombstoned lines fall
 *                              inside the ±90-day window**, and 303 fall inside
 *                              ±1200 days but are never queued because cycles
 *                              open only from LIVE lines. So the sweep has
 *                              nothing to act on at first seed — and a path
 *                              with nothing to act on is a path nobody has
 *                              proven, which is why it is exercised here
 *                              instead of being called "verified".
 *
 *   A PERSON OUTRANKS THE SYNC. There are no console-recorded outcomes yet,
 *                              because the console has only just been built.
 *
 *   THE EXPIRY THAT MOVED.     Requires a queue row older than a renewal, and
 *                              the queue is one run old.
 *
 * The fourth — a note describing the PREVIOUS cycle — does show up live (263 of
 * 615 cycles in the default window), and is pinned here as well so a change to
 * the rule fails a test rather than quietly re-closing 237 future renewals.
 *
 * CP8: the live half reports **NOT EXERCISED**, never a pass, when the table is
 * absent or empty. An empty row cannot corroborate.
 */
import { classifyNote, normaliseNote, isKept, NOTE_RULES, OUTCOMES, STATUSES, QUEUE_STATES, STATE_ORDER, STATE_LABEL, STATE_TONE, OUTCOME_ORDER, OUTCOME_LABEL, OUTCOME_MEANING, OUTCOME_TONE } from "../lib/brain/renewal-vocabulary.ts";
import { buildPlan, tally } from "../scripts/renewal-seed.mjs";

let checks = 0;
let failures = 0;

function check(ok, label, detail) {
  checks += 1;
  if (ok) {
    console.log(`  ok    ${label}`);
  } else {
    failures += 1;
    console.log(`  FAIL  ${label}${detail ? `\n        ${detail}` : ""}`);
  }
}

const eq = (a, b, label) => check(a === b, label, `expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);

// ---------------------------------------------------------------------------
// 1. The vocabulary is complete and internally consistent
// ---------------------------------------------------------------------------
console.log("\nThe vocabulary covers every value and contradicts itself nowhere");

eq(Object.keys(NOTE_RULES).length, 18, "all eighteen renew_note values are mapped");

for (const [key, rule] of Object.entries(NOTE_RULES)) {
  const both = rule.outcome && rule.status;
  const neither = !rule.outcome && !rule.status;
  check(
    !both && !neither,
    `"${key}" maps to exactly one of outcome / status`,
    both ? "it names both, so classifyNote's precedence would decide silently" : "it names neither"
  );
  if (rule.outcome) {
    check(OUTCOMES.includes(rule.outcome), `"${key}" -> outcome "${rule.outcome}" is in OUTCOMES`);
  }
  if (rule.status) {
    check(
      STATUSES.includes(rule.status) && rule.status !== "closed",
      `"${key}" -> status "${rule.status}" is a non-terminal status`,
      "a note may not map straight to `closed`; only an outcome closes a cycle"
    );
  }
  check(normaliseNote(key) === key, `"${key}" is already in normalised form`);
  check(typeof rule.why === "string" && rule.why.length > 20, `"${key}" says WHY it maps where it does`);
}

// Every presentation table is total over its domain. A missing label renders as
// `undefined` in a Badge, which reads as a bug in the data rather than in a map.
for (const o of OUTCOMES) {
  check(!!OUTCOME_LABEL[o] && !!OUTCOME_MEANING[o] && !!OUTCOME_TONE[o], `outcome "${o}" has a label, a meaning and a tone`);
  eq(OUTCOME_ORDER.filter((x) => x === o).length, 1, `outcome "${o}" appears exactly once in OUTCOME_ORDER`);
}
for (const s of QUEUE_STATES) {
  check(!!STATE_LABEL[s] && !!STATE_TONE[s], `state "${s}" has a label and a tone`);
  eq(STATE_ORDER.filter((x) => x === s).length, 1, `state "${s}" appears exactly once in STATE_ORDER`);
}
check(
  QUEUE_STATES.includes("source_removed") && !STATUSES.includes("source_removed"),
  "source_removed is a QUEUE STATE and not a status",
  "if it were a status the tombstone would have to overwrite the row's real state and invent a way to restore it"
);

console.log("\n`kept` means observed-and-kept, never not-yet-looked-at");
eq(isKept("renewed"), true, "renewed is kept");
eq(isKept("renewed_upgraded"), true, "renewed_upgraded is kept");
eq(isKept("renewed_downgraded"), true, "renewed_downgraded is kept — a smaller plan is still a renewal");
for (const o of ["declined", "lapsed", "left", "ceased", "cancelled"]) {
  eq(isKept(o), false, `${o} is not kept`);
}
eq(isKept(null), null, "no outcome yet -> null, NOT false");

console.log("\nNote folding");
eq(normaliseNote("  No   Reply "), "no reply", "case and runs of whitespace fold");
eq(normaliseNote("ＮＯ ＲＥＰＬＹ"), "no reply", "full-width characters fold (NFKC)");
eq(normaliseNote(null), "", "a null note folds to the empty key");

// ---------------------------------------------------------------------------
// 2. A note may only close a cycle that has come due
// ---------------------------------------------------------------------------
console.log("\nA note may only close a cycle that has already come due");

{
  const due = classifyNote("renewed", true);
  eq(due.status, "closed", "`renewed` on a DUE cycle closes it");
  eq(due.outcome, "renewed", "...with outcome renewed");

  const notDue = classifyNote("renewed", false);
  eq(notDue.status, "open", "`renewed` on a cycle NOT yet due leaves it open");
  eq(notDue.outcome, null, "...with no outcome — the word is about the PREVIOUS cycle");
  eq(notDue.deferredToEarlierCycle, true, "...and says so, so the reader can count it");
  eq(notDue.key, "renewed", "...while still recording which note it was");
}

eq(classifyNote("to renew", true).status, "open", "`to renew` is a status and never closes, even when due");
eq(classifyNote("to renew", true).outcome, null, "...with no outcome");
eq(classifyNote("no reply", true).status, "awaiting_client", "`no reply` waits on the client");
eq(classifyNote("no reply", true).outcome, null, "SILENCE IS NOT A DECISION — no outcome is recorded");
eq(classifyNote("suspended service", false).status, "blocked", "`suspended service` blocks");
eq(classifyNote("terminated", true).outcome, "cancelled", "`terminated` and `cancelled` are one act");
eq(classifyNote("migrate out done", true).outcome, "left", "the four departure spellings collapse to `left`");
eq(classifyNote("let expire", true).outcome, "lapsed", "`let expire` is a lapse, not a decision");
eq(classifyNote("reply no renew", true).outcome, "declined", "`reply no renew` is a decision, not a lapse");

{
  const unknown = classifyNote("renewed but check price", true);
  eq(unknown.known, false, "a value outside the vocabulary is flagged unknown");
  eq(unknown.status, "open", "...and carried as open");
  eq(unknown.outcome, null, "...never guessed at");
}
{
  const blank = classifyNote("", true);
  eq(blank.known, true, "a blank note is a known state, not an unknown value");
  eq(blank.status, "open", "...and opens the cycle");
}

// ---------------------------------------------------------------------------
// 3. The plan builder, including the three paths live data cannot reach
// ---------------------------------------------------------------------------
console.log("\nThe plan builder");

const TODAY = "2026-08-24";
const line = (over) => ({
  id: "l-x",
  client_id: "c-1",
  line_type: "hosting",
  description: "Business 40",
  domain_linked: "example.com",
  domain_from_description: null,
  parent_company_name: "Example Holdings",
  expires_at: "2026-09-10",
  renew_note: "to renew",
  source_deleted_at: null,
  ...over,
});

const LINES = [
  line({ id: "l-open", renew_note: "to renew", expires_at: "2026-09-10" }),
  line({ id: "l-wait", renew_note: "no reply", expires_at: "2026-07-01" }),
  line({ id: "l-lost", renew_note: "reply no renew", expires_at: "2026-07-15" }),
  line({ id: "l-future-renewed", renew_note: "renewed", expires_at: "2026-09-30" }),
  line({ id: "l-outside", renew_note: "renewed", expires_at: "2030-01-01" }),
  line({ id: "l-tombstoned", renew_note: "renewed", expires_at: "2026-09-05", source_deleted_at: "2026-08-01T00:00:00Z" }),
];

{
  const plan = buildPlan(LINES, [], { today: TODAY, lookback: 90, horizon: 90 });
  eq(plan.inserts.length, 4, "one cycle per LIVE line inside the window");
  const ids = plan.inserts.map((i) => i.desired.service_line_id).sort();
  eq(ids.join(","), "l-future-renewed,l-lost,l-open,l-wait", "the out-of-window line and the tombstoned line are not queued");
  eq(plan.tombstonedInWindow, 1, "the tombstoned line is counted, so a zero sweep is not mistaken for a clean one");

  const byId = Object.fromEntries(plan.inserts.map((i) => [i.desired.service_line_id, i.desired]));
  eq(byId["l-lost"].status, "closed", "a due cycle with `reply no renew` closes");
  eq(byId["l-lost"].outcome, "declined", "...as declined");
  eq(byId["l-lost"].outcome_source, "lark_note", "...attributed to the note it was read from");
  eq(byId["l-lost"].outcome_at, null, "...with NO date, because the source carries none");
  eq(byId["l-lost"].source_note, "reply no renew", "...keeping the verbatim text");
  eq(byId["l-wait"].status, "awaiting_client", "`no reply` waits");
  eq(byId["l-future-renewed"].status, "open", "`renewed` on a future cycle stays OPEN");
  eq(byId["l-future-renewed"].outcome, null, "...and records no outcome");
  eq(plan.deferred.length, 1, "the deferral is counted for the reader");
  eq(byId["l-open"].due_on, "2026-09-10", "due_on is the line's expiry at open");
  eq(byId["l-open"].client_name_at_open, "Example Holdings", "the client name is snapshotted");

  const t = tally(plan);
  eq(t.byState.get("open"), 2, "two open cycles");
  eq(t.byState.get("awaiting_client"), 1, "one awaiting the client");
  eq(t.byState.get("closed"), 1, "one closed");
  eq(t.byOutcome.get("declined"), 1, "one declined outcome");
}

/** Turn a planned insert into the row it would become, for the re-run tests. */
const asRow = (desired, over = {}) => ({
  id: `q-${desired.service_line_id}`,
  ...desired,
  outcome_recorded_at: desired.outcome ? "2026-08-24T00:00:00Z" : null,
  closed_at: desired.outcome ? "2026-08-24T00:00:00Z" : null,
  source_removed_at: null,
  ...over,
});

console.log("\nRe-running is idempotent");
{
  const first = buildPlan(LINES, [], { today: TODAY });
  const rows = first.inserts.map((i) => asRow(i.desired));
  const second = buildPlan(LINES, rows, { today: TODAY });
  eq(second.inserts.length, 0, "nothing is opened twice");
  eq(second.updates.length, 4, "every existing cycle is seen again");
  eq(second.updates.filter((u) => u.changed).length, 0, "and none of them changed");
}

console.log("\nA person outranks the sync");
{
  const first = buildPlan(LINES, [], { today: TODAY });
  const rows = first.inserts.map((i) =>
    i.desired.service_line_id === "l-wait"
      ? asRow(i.desired, {
          status: "closed",
          outcome: "renewed",
          outcome_source: "console",
          outcome_at: "2026-07-02",
          outcome_recorded_at: "2026-07-02T09:00:00Z",
          closed_at: "2026-07-02T09:00:00Z",
        })
      : asRow(i.desired)
  );
  const second = buildPlan(LINES, rows, { today: TODAY });
  eq(second.skippedHuman.length, 1, "the console-recorded cycle is skipped");
  eq(
    second.updates.some((u) => u.existing.service_line_id === "l-wait"),
    false,
    "and never appears in the update list — a note read off a synced column cannot overwrite what a person observed"
  );
}

console.log("\nThe note changing in Lark re-classifies the cycle");
{
  const first = buildPlan(LINES, [], { today: TODAY });
  const rows = first.inserts.map((i) => asRow(i.desired));
  const moved = LINES.map((l) => (l.id === "l-wait" ? { ...l, renew_note: "let expire" } : l));
  const second = buildPlan(moved, rows, { today: TODAY });
  const u = second.updates.find((x) => x.existing.service_line_id === "l-wait");
  check(!!u?.changed, "the changed cycle is flagged");
  eq(u.desired.status, "closed", "`let expire` on a due cycle closes it");
  eq(u.desired.outcome, "lapsed", "...as lapsed");
}

console.log("\nThe tombstone sweep — set, cleared, and never an outcome (rules S6/S7)");
{
  const first = buildPlan(LINES, [], { today: TODAY });
  const rows = first.inserts.map((i) => asRow(i.desired));

  // The line disappears from the Lark Base after its cycle was opened.
  const gone = LINES.map((l) =>
    l.id === "l-open" ? { ...l, source_deleted_at: "2026-08-24T00:00:00Z" } : l
  );
  const swept = buildPlan(gone, rows, { today: TODAY });
  eq(swept.toMarkRemoved.length, 1, "the row whose line vanished is marked");
  eq(swept.toMarkRemoved[0].service_line_id, "l-open", "...the right one");
  eq(swept.toMarkRemoved[0].status, "open", "...with its status untouched — nothing was observed");
  eq(swept.toMarkRemoved[0].outcome, null, "...and NO outcome invented for a record that merely vanished");
  eq(
    swept.updates.some((u) => u.existing.service_line_id === "l-open"),
    false,
    "a tombstoned line is not re-classified from its note either"
  );

  // ...and comes back. 0067 clears source_deleted_at when a record reappears.
  const removedRows = rows.map((r) =>
    r.service_line_id === "l-open" ? { ...r, source_removed_at: "2026-08-24T00:00:00Z" } : r
  );
  const restored = buildPlan(LINES, removedRows, { today: TODAY });
  eq(restored.toRestore.length, 1, "the row is restored when its line reappears");
  eq(restored.toRestore[0].status, "open", "...to the status it already had, because the sweep never overwrote it");
  eq(restored.toMarkRemoved.length, 0, "and nothing is marked on the way back");
}

console.log("\nAn expiry that moved is evidence, never an outcome");
{
  const first = buildPlan(LINES, [], { today: TODAY });
  const rows = first.inserts.map((i) => asRow(i.desired));
  // Somebody renewed l-open for a year: Lark now shows 2027-09-10 and says
  // `renewed`. THE RENEWAL TAKES THE LINE OUT OF THE ±90-DAY WINDOW, which is
  // what made the first implementation of this signal empty by construction.
  const renewed = LINES.map((l) =>
    l.id === "l-open" ? { ...l, expires_at: "2027-09-10", renew_note: "renewed" } : l
  );
  const after = buildPlan(renewed, rows, { today: TODAY });
  eq(after.movedOn.length, 1, "the open cycle whose line moved past due_on is REPORTED");
  eq(after.movedOn[0].service_line_id, "l-open", "...the right one");
  eq(after.movedOn[0].status, "open", "...still open");
  eq(after.movedOn[0].outcome, null, "...and NOT closed from it — the expiry moved BECAUSE of the outcome");
  eq(
    after.updates.some((x) => x.existing.service_line_id === "l-open"),
    false,
    "the line is outside the window now, so nothing re-classifies it — which is exactly why this signal cannot be computed from the classification loop"
  );
  eq(
    after.inserts.filter((i) => i.desired.service_line_id === "l-open").length,
    0,
    "the next cycle is beyond the horizon and waits until it comes into range"
  );

  // ...and the shorter case, where the new expiry is still inside the window:
  // two rows for one line, which is the whole reason a cycle is (line, due_on).
  const soon = LINES.map((l) =>
    l.id === "l-open" ? { ...l, expires_at: "2026-11-10", renew_note: "renewed" } : l
  );
  const both = buildPlan(soon, rows, { today: TODAY });
  eq(
    both.inserts.filter((i) => i.desired.service_line_id === "l-open").length,
    1,
    "the NEW cycle is opened as its own row beside the old one"
  );
  eq(both.inserts.find((i) => i.desired.service_line_id === "l-open").desired.due_on, "2026-11-10", "...keyed on the new due date");
  eq(both.movedOn.length, 1, "...while the old cycle is still flagged as evidence somebody renewed");
}

console.log("\nA queue row whose line is gone from the table entirely");
{
  const orphan = [{ id: "q-ghost", service_line_id: "l-missing", due_on: "2026-07-01", status: "open", outcome: null, source_removed_at: null }];
  const plan = buildPlan(LINES, orphan, { today: TODAY });
  eq(plan.orphaned.length, 1, "reported rather than swept — 0067 says this should never happen");
  eq(plan.toMarkRemoved.length, 0, "...and not confused with a tombstone, which is a different fact");
}

// ---------------------------------------------------------------------------
// 4. The live queue, if there is one. CP8 — never a pass on zero rows.
// ---------------------------------------------------------------------------
if (!process.argv.includes("--self-test")) {
  console.log("\nThe live queue");
  const { loadEnvLocal, v2Client, selectAll } = await import("../scripts/corpus-measure.mjs");
  const { summariseQueue } = await import("../scripts/renewal-report.mjs");
  const env = loadEnvLocal();
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    console.log("  NOT EXERCISED  no credentials in this environment (CI has none) — self-test only.");
  } else {
    const sb = v2Client(env);
    let rows = null;
    try {
      rows = await selectAll(
        sb,
        "v_renewal_queue",
        "id, due_on, days_until_due, client_name, line_type, status, outcome, outcome_at, outcome_source, kept, source_note, source_removed_at, line_expires_at, queue_state",
        "due_on"
      );
    } catch (err) {
      if (/does not exist|could not find the (table|relation)/i.test(String(err?.message ?? err))) {
        console.log("  NOT EXERCISED  v_renewal_queue does not exist — migration 0112 is not applied.");
      } else {
        throw err;
      }
    }
    if (rows) {
      const s = summariseQueue(rows);
      if (s.verdict === "NOT_EXERCISED") {
        console.log("  NOT EXERCISED  the queue exists and holds 0 rows. An empty row cannot corroborate.");
      } else {
        console.log(`  ${s.total} cycles: ` + STATE_ORDER.map((st) => `${st} ${s.byState.get(st) ?? 0}`).join(", "));
        check(s.total > 0, "the queue holds rows");
        check(
          [...s.byState.keys()].every((k) => QUEUE_STATES.includes(k)),
          "every queue_state the view returns is in the vocabulary",
          `saw ${[...s.byState.keys()].join(", ")}`
        );
        check(
          rows.every((r) => (r.outcome === null) === (r.kept === null)),
          "`kept` is null exactly when `outcome` is — the generated column agrees with the vocabulary"
        );
        check(
          rows.every((r) => r.queue_state !== "closed" || r.outcome !== null),
          "no closed cycle is missing its outcome — 0112's check constraint, verified from the read side"
        );
        check(
          rows.every((r) => r.source_removed_at === null || r.outcome === null || r.outcome_source === "console"),
          "no cycle acquired an outcome by having its line removed from the Base"
        );
      }
    }
  }
}

console.log(`\n${checks - failures}/${checks} checks passed`);

/**
 * `process.exitCode`, NOT `process.exit()`.
 *
 * Calling `process.exit()` here tore the process down while a keep-alive socket
 * from the PostgREST read was still closing, and libuv aborted on Windows —
 * `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)` — turning **177/177
 * passed into exit code 127**. A suite that fails for the wrong reason is worse
 * than one that fails for the right one. Setting the code and letting the event
 * loop drain exits with the same verdict and no abort.
 */
process.exitCode = failures ? 1 : 0;
