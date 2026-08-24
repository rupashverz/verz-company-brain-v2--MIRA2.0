#!/usr/bin/env node
/**
 * 16.C.3 — the cross-source conflict detector, and the two ways it must NOT
 * fire: a client with no Laravel claim to contradict, and a Lark note that
 * describes something other than the client leaving (declined/lapsed/
 * cancelled are decisions about ONE line, not the whole relationship).
 *
 * Pure function, no network, no database — findCrossSourceConflict() and
 * isDepartureNote() take plain data and return plain data, so this runs in
 * milliseconds and there is no excuse for not running it. The live rate
 * (5 real clients out of 505 with a live Laravel contract, measured
 * 2026-08-24) is `node scripts/cross-source-verify.mjs`'s job, not this
 * file's — this only proves the RULE is the one intended, on data built to
 * exercise it, the same split feedback-detector.mjs draws between "is the
 * detector correct" and "what does it find live".
 *
 *   node evals/cross-source.mjs
 */
import { findCrossSourceConflict, isDepartureNote } from "../lib/brain/cross-source.ts";

const TODAY = "2026-08-24";
const line = (over) => ({ id: "line-1", line_type: "hosting", renew_note: null, source_deleted_at: null, ...over });
const plan = (over) => ({ end_date: null, project_name: "Acme", status_raw: 1, ...over });

const CASES = [
  {
    name: "no Laravel plan at all — nothing to disagree with",
    plans: [],
    lines: [line({ renew_note: "moved out from verz" })],
    expect: { hasConflict: false, allLiveLinesDepart: false },
  },
  {
    name: "live Laravel plan, Lark line carries no note",
    plans: [plan({ end_date: "2027-01-01" })],
    lines: [line({ renew_note: null })],
    expect: { hasConflict: false, allLiveLinesDepart: false },
  },
  {
    name: "live Laravel plan, Laravel plan already ended — not live, no conflict",
    plans: [plan({ end_date: "2020-01-01" })],
    lines: [line({ renew_note: "moved out from verz" })],
    expect: { hasConflict: false, allLiveLinesDepart: false },
  },
  {
    name: "live Laravel plan + Lark 'declined' on the only line — a decision about ONE renewal, not the client",
    plans: [plan({ end_date: "2027-01-01" })],
    lines: [line({ renew_note: "reply no renew" })],
    expect: { hasConflict: false, allLiveLinesDepart: false },
  },
  {
    name: "live Laravel plan + Lark 'lapsed' on the only line — a process failure, not an asserted departure",
    plans: [plan({ end_date: "2027-01-01" })],
    lines: [line({ renew_note: "let expire" })],
    expect: { hasConflict: false, allLiveLinesDepart: false },
  },
  {
    name: "live Laravel plan + Lark 'migrating out' on the ONLY line — real conflict, strict (all lines depart)",
    plans: [plan({ end_date: "2027-01-01" })],
    lines: [line({ renew_note: "migrating out" })],
    expect: { hasConflict: true, allLiveLinesDepart: true },
  },
  {
    name: "live Laravel plan + Lark 'closed down' on the ONLY line — ceased trading, strict",
    plans: [plan({ end_date: "2027-01-01" })],
    lines: [line({ renew_note: "closed down" })],
    expect: { hasConflict: true, allLiveLinesDepart: true },
  },
  {
    name: "live Laravel plan + ONE of three lines says 'moved out from verz' — loose only, not every line agrees",
    plans: [plan({ end_date: "2027-01-01" })],
    lines: [
      line({ id: "a", renew_note: "renewed" }),
      line({ id: "b", renew_note: null }),
      line({ id: "c", renew_note: "moved out from verz" }),
    ],
    expect: { hasConflict: true, allLiveLinesDepart: false },
  },
  {
    name: "departure note sits on a line since REMOVED from the Base, and it is the only line — evidence kept, but not counted as 'every live line' since none remain",
    plans: [plan({ end_date: "2027-01-01" })],
    lines: [line({ renew_note: "not under us", source_deleted_at: "2026-08-01" })],
    expect: { hasConflict: true, allLiveLinesDepart: false },
  },
  {
    name: "unrecognised renew_note text — must not be guessed at as a departure",
    plans: [plan({ end_date: "2027-01-01" })],
    lines: [line({ renew_note: "some new Lark dropdown option nobody has mapped yet" })],
    expect: { hasConflict: false, allLiveLinesDepart: false },
  },
];

let failures = 0;
for (const c of CASES) {
  const got = findCrossSourceConflict(c.plans, c.lines, TODAY);
  const ok = got.hasConflict === c.expect.hasConflict && got.allLiveLinesDepart === c.expect.allLiveLinesDepart;
  if (!ok) failures++;
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${c.name}` +
      (ok ? "" : `  expected ${JSON.stringify(c.expect)}, got {hasConflict:${got.hasConflict},allLiveLinesDepart:${got.allLiveLinesDepart}}`)
  );
}

// isDepartureNote() directly — case, spacing and the eighteen-value vocabulary
// boundary, independent of any plan/line wiring above.
const NOTE_CASES = [
  ["Migrating Out", true],
  ["  moved out from verz  ", true],
  ["NOT UNDER US", true],
  ["migrate out done", true],
  ["closed down", true],
  ["renewed", false],
  ["reply no renew", false],
  ["let expire", false],
  ["cancelled", false],
  ["no reply", false],
  [null, false],
  [undefined, false],
  ["", false],
  ["   ", false],
  ["a value nobody has typed before", false],
];
for (const [note, expected] of NOTE_CASES) {
  const got = isDepartureNote(note);
  const ok = got === expected;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  isDepartureNote(${JSON.stringify(note)}) === ${expected}` + (ok ? "" : `, got ${got}`));
}

const total = CASES.length + NOTE_CASES.length;
console.log(`\n${total - failures}/${total} passed`);
process.exitCode = failures ? 1 : 0;
