#!/usr/bin/env node
/**
 * Every hours caveat must be TRUE of every plan it can be shown for.
 *
 * ── WHY THIS IS AN EVAL AND NOT A COMMENT ───────────────────────────────────
 *
 * `hoursCaveat()` is a sentence about money-adjacent numbers, shown to people
 * who act on it. Between 16.0.8.3 and 16.0.8.5 it told the reader that a
 * balance of **zero** was "the full contracted allowance" on 1,154 real plans.
 * Nothing failed. Typecheck, lint, build and every existing eval were green the
 * whole time, because the defect was not in the code's behaviour — it was in
 * whether the sentence matched the row.
 *
 * So the assertion here is not "the function returns the state I expected". It
 * is: **for each state, the claim its sentence makes is verifiable against the
 * plan's own columns.** `ended_unlogged` says the figure IS the contracted
 * allowance, so `bal_man_hours` must equal `man_hours` and be non-zero on every
 * row that reaches it. If a future data shape breaks that, this fails.
 *
 * ── THE NEGATIVE CONTROL IS THE OLD IMPLEMENTATION ──────────────────────────
 *
 * A checker that passes proves nothing until you have seen it fail (CP8, and
 * the mention-gate lesson: a gate that refuses everything looks identical to a
 * gate that works). Rather than a hand-seeded fixture, the pre-16.0.8.5
 * function is inlined below and run over the SAME live rows through the SAME
 * truth-check. It must fail on a non-zero number of them — if it ever stops
 * failing, this eval has gone blind and says so.
 *
 * ── A STATE WITH NO ROWS IS NOT A PASS ──────────────────────────────────────
 *
 * Reported as NOT EXERCISED and excluded from the pass count. `unknown` is in
 * exactly that position today: every plan with no start date also has a zero
 * balance, so nothing currently reaches it and nothing has been proven about
 * its wording. Counting it as green is how an empty check corroborates.
 *
 * Read-only. Never writes a row.
 *
 * Usage: `node evals/hours-caveats.mjs`. There is deliberately no `npm run`
 * alias yet — `package.json` is not this change's to edit (four sessions share
 * the tree), and a comment promising a script that does not exist is the exact
 * trap `check-eval-imports.mjs` was written about. The one-line addition is in
 * the handover: `"eval:hours": "node evals/hours-caveats.mjs"`.
 */

import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { hoursTracking, hoursCaveat } from "../lib/brain/hours-tracking.ts";

const V2_REF = "jevlmkmfchxuwpuehmgy";

function loadEnvLocal() {
  const env = { ...process.env };
  try {
    for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m && !env[m[1]]) env[m[1]] = m[2].trim();
    }
  } catch {
    // No .env.local — fall back to the real environment.
  }
  return env;
}

const num = (v) => Number(v ?? 0);
const day = (v) => (v ? String(v).slice(0, 10) : null);

/**
 * What each sentence ASSERTS about the row, as a predicate over the row's own
 * columns. This is the contract; `hoursCaveat` is only its prose.
 */
function claims(today) {
  const untouchedAllowance = (r) =>
    num(r.used_man_hours) === 0 && num(r.bal_man_hours) > 0 && num(r.bal_man_hours) === num(r.man_hours);
  const ended = (r) => !!day(r.end_date) && day(r.end_date) < today;
  return {
    tracked: {
      says: "no caveat at all — hours were logged, so the balance means what it says",
      holds: (r) => num(r.used_man_hours) > 0,
      caveatIsNull: true,
    },
    ended_unlogged: {
      says: "the contract has ENDED and the figure IS the contracted allowance",
      holds: (r) => untouchedAllowance(r) && ended(r),
    },
    none_logged: {
      says: "still running, and the figure IS the full contracted allowance",
      holds: (r) => untouchedAllowance(r) && !ended(r),
    },
    too_early: {
      says: "the plan is new, and the figure IS the contracted allowance, untouched",
      holds: (r) => untouchedAllowance(r) && !ended(r),
    },
    unknown: {
      says: "no start date, and the figure IS the contracted allowance, untouched",
      holds: (r) => untouchedAllowance(r) && !ended(r) && !day(r.start_date),
    },
    no_hours_recorded: {
      says: "used AND remaining are both zero, so nothing was ever logged either way",
      holds: (r) => num(r.used_man_hours) === 0 && num(r.bal_man_hours) === 0,
    },
    no_contracted_hours: {
      says: "contracted, used and remaining are ALL zero",
      holds: (r) => num(r.used_man_hours) === 0 && num(r.bal_man_hours) === 0 && num(r.man_hours) === 0,
    },
    unverified_balance: {
      says: "nothing was logged — and makes no claim about what the figure is",
      holds: (r) => num(r.used_man_hours) === 0,
    },
  };
}

/**
 * THE PRE-16.0.8.5 IMPLEMENTATION, inlined verbatim as the negative control.
 * Do not "fix" it. Its job is to be wrong in the way that shipped, so that the
 * truth-check above can be seen rejecting something.
 */
function hoursTrackingV1(plan, todayIso) {
  const today = todayIso ?? new Date().toISOString().slice(0, 10);
  const used = Number(plan.used_man_hours ?? 0);
  if (used > 0) return "tracked";
  const start = plan.start_date ? String(plan.start_date).slice(0, 10) : null;
  const end = plan.end_date ? String(plan.end_date).slice(0, 10) : null;
  if (end && end < today) return "ended_unlogged";
  if (!start) return "unknown";
  if (start > today) return "too_early";
  return (Date.parse(today) - Date.parse(start)) / 86_400_000 < 90 ? "too_early" : "none_logged";
}

const V1_CAVEATS = {
  tracked: null,
  ended_unlogged:
    "This contract has ended and no hours were ever logged against it, so this is the contracted allowance, not a balance available to use.",
  none_logged:
    "No hours have been logged against this plan since it started, so this figure is the full contracted allowance rather than a measured balance. Confirm before quoting it to a client.",
  too_early: "The plan is new, so no hours logged yet is expected.",
  unknown:
    "This plan has no start date, so whether zero logged hours is expected cannot be judged from our records.",
};

/**
 * The old sentences judged on THEIR OWN terms, not the new ones'.
 *
 * The first version of this eval ran V1's states through V2's claims and
 * reported 2,477 false sentences. That number is inflated: only two of the old
 * five strings — `ended_unlogged` and `none_logged` — actually said "the
 * contracted allowance". The old `too_early` and `unknown` made no claim about
 * the figure at all, so they were not false, merely unhelpful. **Charging a
 * predecessor with a claim it never made is the same defect as the caveat
 * itself**, pointed the other way, so the negative control is held to what V1
 * literally said.
 */
function v1ClaimHolds(row, state) {
  const used = num(row.used_man_hours);
  const bal = num(row.bal_man_hours);
  const man = num(row.man_hours);
  if (state === "tracked") return used > 0;
  if (state === "too_early" || state === "unknown") return used === 0;
  return used === 0 && bal > 0 && bal === man;
}

let passed = 0;
let failed = 0;
function check(name, ok, detail) {
  if (ok) {
    passed++;
    console.log("  PASS  " + name);
  } else {
    failed++;
    console.log("  FAIL  " + name + (detail ? " — " + detail : ""));
  }
}

async function fetchAll(supabase, table, cols) {
  const out = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    // `.select()` caps at 1000 silently, and a bad column name returns an
    // error with a null body that reads exactly like "no rows".
    const { data, error } = await supabase.from(table).select(cols).range(from, from + PAGE - 1);
    if (error) throw new Error(table + " read failed: " + error.message);
    out.push(...data);
    if (data.length < PAGE) break;
  }
  return out;
}

async function main() {
  const env = loadEnvLocal();
  const url = env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL;
  const ref = new URL(url).hostname.split(".")[0];
  if (ref !== V2_REF) {
    console.error("REFUSING: not v2 (" + ref + ")");
    process.exit(2);
  }

  const TODAY = new Date().toISOString().slice(0, 10);
  const CLAIMS = claims(TODAY);

  console.log("\nShape cases — the five real shapes, plus the two degradations\n");

  const CASES = [
    ["used > 0 is a measured balance", { used_man_hours: 4, bal_man_hours: 6, man_hours: 10, start_date: "2026-01-01", end_date: "2026-12-31" }, "tracked"],
    ["used 0, bal = contracted, ended", { used_man_hours: 0, bal_man_hours: 13, man_hours: 13, start_date: "2022-01-13", end_date: "2023-01-13" }, "ended_unlogged"],
    ["used 0, bal = contracted, running long", { used_man_hours: 0, bal_man_hours: 13, man_hours: 13, start_date: "2020-01-13", end_date: "2099-01-13" }, "none_logged"],
    ["used 0, bal = contracted, not started", { used_man_hours: 0, bal_man_hours: 13, man_hours: 13, start_date: "2099-01-13", end_date: "2099-12-31" }, "too_early"],
    ["used 0, bal = contracted, no start date", { used_man_hours: 0, bal_man_hours: 13, man_hours: 13, start_date: null, end_date: "2099-12-31" }, "unknown"],
    ["THE 16.0.8.5 DEFECT: bal 0 against a real allowance", { used_man_hours: 0, bal_man_hours: 0, man_hours: 10, start_date: "2020-01-01", end_date: "2021-01-01" }, "no_hours_recorded"],
    ["a plan with no contracted hours at all", { used_man_hours: 0, bal_man_hours: 0, man_hours: 0, start_date: "2024-03-02", end_date: "2025-03-02" }, "no_contracted_hours"],
    ["bal > 0 that does NOT equal the allowance is not called an allowance", { used_man_hours: 0, bal_man_hours: 7, man_hours: 0, start_date: "2024-01-01", end_date: "2025-01-01" }, "unverified_balance"],
    ["a caller that does not pass bal_man_hours degrades, it does not guess", { used_man_hours: 0, start_date: "2020-01-01", end_date: "2021-01-01" }, "unverified_balance"],
    ["null bal is Laravel's zero, not an absent field", { used_man_hours: 0, bal_man_hours: null, man_hours: 10, start_date: "2020-01-01", end_date: "2021-01-01" }, "no_hours_recorded"],
  ];
  for (const [name, plan, expected] of CASES) {
    const got = hoursTracking(plan, TODAY);
    check(name + "  ->  " + expected, got === expected, "got " + got);
  }

  check(
    "every state has a caveat except tracked",
    Object.keys(CLAIMS).every((s) => (s === "tracked") === (hoursCaveat(s) === null))
  );

  console.log("\nLive database — every maintenance plan, grouped\n");

  const supabase = createClient(url, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const rows = await fetchAll(
    supabase,
    "maintenance_plans",
    "id, project_name, man_hours, used_man_hours, bal_man_hours, start_date, end_date"
  );
  check("plans were actually read — an empty table proves nothing (CP8)", rows.length > 0, rows.length + " rows");

  const groups = new Map(Object.keys(CLAIMS).map((s) => [s, []]));
  const violations = new Map(Object.keys(CLAIMS).map((s) => [s, []]));
  for (const r of rows) {
    const state = hoursTracking(r, TODAY);
    groups.get(state).push(r);
    if (!CLAIMS[state].holds(r)) violations.get(state).push(r);
  }

  for (const state of Object.keys(CLAIMS)) {
    const n = groups.get(state).length;
    const pc = ((100 * n) / rows.length).toFixed(1);
    console.log("\n  " + state + "  —  " + n + " plans (" + pc + "%)");
    console.log("    claim:  " + CLAIMS[state].says);
    console.log("    text:   " + (hoursCaveat(state) ?? "(none)"));
  }

  console.log("\nIs every sentence true of every plan that reaches it?\n");
  let exercised = 0;
  for (const state of Object.keys(CLAIMS)) {
    const n = groups.get(state).length;
    if (n === 0) {
      // Never a pass. Nothing was proven about this wording.
      console.log("  NOT EXERCISED  " + state + " — no real plan reaches it, so its wording is unverified");
      continue;
    }
    exercised++;
    const bad = violations.get(state);
    check(
      state + ": the claim holds on all " + n + " plans",
      bad.length === 0,
      bad.length + " violations, e.g. id=" + (bad[0]?.id ?? "")
    );
  }
  check("more than half the states are exercised by real data", exercised >= 5, exercised + " of " + Object.keys(CLAIMS).length);

  console.log("\nNegative control — the truth-check must reject the OLD implementation\n");

  const v1Bad = [];
  const v1ByState = new Map();
  for (const r of rows) {
    const state = hoursTrackingV1(r, TODAY);
    if (!v1ClaimHolds(r, state)) {
      v1Bad.push({ r, state });
      v1ByState.set(state, (v1ByState.get(state) ?? 0) + 1);
    }
  }
  check(
    "the pre-16.0.8.5 function FAILS this check on real rows",
    v1Bad.length > 0,
    "it passed, so this eval cannot detect the defect it exists for"
  );
  console.log("    the old code said something FALSE on " + v1Bad.length + " of " + rows.length + " plans (" +
    ((100 * v1Bad.length) / rows.length).toFixed(1) + "%): " +
    [...v1ByState].map(([s, n]) => s + " " + n).join(", "));

  // The same rows under the current function, so the pair is comparable.
  const v2Bad = rows.filter((r) => !CLAIMS[hoursTracking(r, TODAY)].holds(r));
  check("the current function says nothing false on any plan", v2Bad.length === 0, v2Bad.length + " plans");

  console.log("\nBefore / after, one real plan per shape\n");

  const SHAPES = [
    ["a genuinely measured balance", (r) => num(r.used_man_hours) > 0],
    ["a full untouched allowance", (r) => num(r.used_man_hours) === 0 && num(r.bal_man_hours) > 0 && num(r.bal_man_hours) === num(r.man_hours)],
    ["zero balance, zero used, real allowance", (r) => num(r.used_man_hours) === 0 && num(r.bal_man_hours) === 0 && num(r.man_hours) > 0],
    ["no contracted hours at all", (r) => num(r.used_man_hours) === 0 && num(r.bal_man_hours) === 0 && num(r.man_hours) === 0],
    ["a balance that is not the allowance", (r) => num(r.used_man_hours) === 0 && num(r.bal_man_hours) > 0 && num(r.bal_man_hours) !== num(r.man_hours)],
  ];
  for (const [label, match] of SHAPES) {
    const hits = rows.filter(match);
    console.log("\n  " + label + "  (" + hits.length + " plans)");
    if (!hits.length) {
      console.log("    NOT EXERCISED — no plan has this shape");
      continue;
    }
    // Prefer a row where the OLD sentence was actually false, since that is
    // what the shape is here to show; fall back to the first, and say so.
    const harmed = hits.filter((h) => !v1ClaimHolds(h, hoursTrackingV1(h, TODAY)));
    const r = harmed[0] ?? hits[0];
    if (!harmed.length) console.log("    (the old code said nothing FALSE on any plan of this shape)");
    else console.log("    (the old code said something FALSE on " + harmed.length + " of these " + hits.length + ")");
    const v1 = hoursTrackingV1(r, TODAY);
    const v2 = hoursTracking(r, TODAY);
    console.log("    " + (r.project_name || "(no name)").slice(0, 44) +
      "  contracted=" + num(r.man_hours) + " used=" + num(r.used_man_hours) + " remaining=" + num(r.bal_man_hours));
    console.log("    BEFORE [" + v1 + "] " + (V1_CAVEATS[v1] ?? "(no caveat)"));
    console.log("    AFTER  [" + v2 + "] " + (hoursCaveat(v2) ?? "(no caveat)"));
    console.log("    the old sentence was " + (v1ClaimHolds(r, v1) ? "TRUE" : "FALSE") +
      " of this plan; the new one is " + (CLAIMS[v2].holds(r) ? "TRUE" : "FALSE"));
  }

  console.log("\n" + passed + " passed, " + failed + " failed\n");
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
