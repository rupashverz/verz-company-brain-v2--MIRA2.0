#!/usr/bin/env node
/**
 * ONE message a morning saying whether every overnight sync ran.
 *
 *   node scripts/send-sync-report.mjs [--dry-run]
 *
 * Rupash, 2026-09-03: *"when the sync is done for all these then will MIRA
 * inform me in just one message (not multiple messages) that the sync has
 * successfully happened, or if any sync not done then also inform?"*
 *
 * ── WHY THE EXISTING ALERTS DO NOT ALREADY DO THIS ────────────────────────
 *
 * Five workflows each carry an `if: failure()` step (§3.2.5). Between them
 * they cover the failures — separately, one message per workflow, and
 * **nothing at all when everything worked**. So the two states Rupash asked
 * about are exactly the two that are not reported: "all fine" is silence, and
 * "three failed" is three messages at three different times of night.
 *
 * ── IT READS STATE, NOT WORKFLOW OUTCOMES, AND THAT IS THE POINT ──────────
 *
 * The obvious build is to have each workflow report into a shared place. It
 * would inherit the defect it is meant to fix: **a step inside a workflow
 * cannot report that the workflow never ran.** GitHub's cron is best-effort
 * and skips runs under load; a job disabled, renamed, or with a malformed
 * file simply stops, and an `if: failure()` step in a job that never started
 * is not a failed alert, it is no alert. That silence is indistinguishable
 * from success — the same shape as §2.12.11's dropped feedback and CP8's
 * vacuous pass.
 *
 * So this reads `connections.last_run_at` / `last_run_status`, which every
 * sync writes through `recordRun()` when it finishes. A sync that did not run
 * leaves yesterday's timestamp, and STALE is reported as its own state,
 * distinct from FAILED — they need different responses. "It ran and broke"
 * and "it never started" are different mornings.
 *
 * ── NOT FOLDED INTO THE 08:30 DIGEST, DELIBERATELY ────────────────────────
 *
 * `send-digest.mjs` is silent when nothing is wrong, and its header argues
 * why: a daily all-clear trains the reader to archive it unread, and then the
 * one that matters is archived unread too. Adding an always-send block would
 * break that rule for the faults it covers. This is the same distinction
 * `send-adoption-review.mjs` already draws — **a fault announces itself, a
 * state does not** — so the state report is its own message and the fault
 * digest keeps its silence.
 *
 * Timed for 06:30 SGT: after the last overnight sync (live site checks,
 * 05:30) and before the working day, so the answer is waiting rather than
 * arriving mid-morning.
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { notifyLark } from "./notify-lark.mjs";

const DRY = process.argv.includes("--dry-run");

const env = { ...process.env };
try {
  for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !env[m[1]]) env[m[1]] = m[2].trim();
  }
} catch {
  /* CI supplies them directly */
}

if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
  console.error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
  process.exit(1);
}

const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
  global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
});

/**
 * How long after its own schedule a sync is called STALE.
 *
 * Every scheduled sync here runs daily, so 26 hours is one cycle plus two —
 * wide enough that a job starting late or running long is not reported as
 * missing, narrow enough that a whole skipped night always is. A tighter
 * bound would cry wolf on the 45-minute Freshdesk pull; a looser one would
 * let a sync be dead for a day and a half in silence.
 */
const STALE_AFTER_HOURS = Number(
  process.argv.find((a) => a.startsWith("--stale-after-hours="))?.split("=")[1] ?? 26
);

// The override exists so the ALARM can be proven to fire, not for operational
// use. This repository has shipped a gate that refused everything and looked
// correct, and a feedback path that silently dropped every rating — both
// passed every check that only ever exercised the quiet outcome. A report that
// has only ever said OK is indistinguishable from one that cannot say anything
// else, so `--stale-after-hours=0.01` forces the unhappy path against real
// rows. The workflow never passes it.

/** Connections that have no schedule are not late — they are on demand. */
function isScheduled(schedule) {
  return Boolean(schedule) && !/^manual\b/i.test(schedule);
}

const { data: connections, error } = await supabase
  .from("connections")
  .select("key, name, schedule, status, last_run_at, last_run_status, last_run_summary")
  .order("key");

// PostgREST answers a bad column with null data and no throw, which would read
// here as "no connections at all" — and this script would then cheerfully
// report that nothing is wrong. Refuse instead.
if (error) {
  console.error(`connections query failed: ${error.message}`);
  process.exit(1);
}
if (!connections?.length) {
  console.error("connections table returned no rows — refusing to report an all-clear");
  process.exit(1);
}

const now = Date.now();
const scheduled = connections.filter((c) => c.status !== "disabled" && isScheduled(c.schedule));
const onDemand = connections.filter((c) => c.status !== "disabled" && !isScheduled(c.schedule));

const rows = scheduled.map((c) => {
  const ranAt = c.last_run_at ? new Date(c.last_run_at) : null;
  const hoursAgo = ranAt ? (now - ranAt.getTime()) / 3_600_000 : Infinity;
  let state;
  if (!ranAt) state = "never";
  else if (hoursAgo > STALE_AFTER_HOURS) state = "stale";
  // ── DEGRADED IS NOT FAILED, AND FLATTENING THEM COSTS THE ALARM ───────
  //
  // `check-watchlist.mjs` records 'degraded' on purpose, and says why in its
  // own comment: the run did its job, some sites have findings, and failing
  // there "would make a broken sync and a broken client site look like the
  // same event". This line then collapsed exactly that distinction, so on
  // 2026-09-11 the report opened with "Overnight sync FAILED" because one
  // watched form could not be seen.
  //
  // A red headline that is sometimes only a site finding is how a daily
  // report stops being read, which is the same argument that governs every
  // other alarm in here.
  else if (c.last_run_status === "degraded") state = "degraded";
  else if (c.last_run_status && c.last_run_status !== "ok") state = "failed";
  else state = "ok";
  return { ...c, hoursAgo, state };
});

// BAD means the sync itself is wrong: it failed, never ran, or has stopped
// running. 'degraded' is a third thing -- it ran, and it found something --
// so it is reported in its own right rather than counted as a sync problem.
const bad = rows.filter((r) => r.state !== "ok" && r.state !== "degraded");
const degraded = rows.filter((r) => r.state === "degraded");
const ok = rows.filter((r) => r.state === "ok");

/** "3h ago", "2 days ago" — a duration reads faster than a timestamp here. */
function ago(hours) {
  if (!Number.isFinite(hours)) return "never";
  if (hours < 1) return `${Math.round(hours * 60)}m ago`;
  if (hours < 48) return `${Math.round(hours)}h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

const lines = [];

// THE COUNT FIRST, because this is read from a notification preview. "7 of 7
// synced" is the whole message on a good morning.
if (bad.length === 0) {
  lines.push(
    degraded.length
      ? `All ${rows.length} syncs ran. ${degraded.length} found something worth a look.`
      : `All ${rows.length} syncs ran. Nothing needs you.`
  );
} else {
  lines.push(
    `${bad.length} of ${rows.length} did not: ${bad.map((b) => b.name).join(", ")}`
  );
}
lines.push("");

// The problems first and named by STATE, because failed and stale need
// different responses — one has a job log to read, the other does not.
for (const r of bad) {
  const label =
    r.state === "failed"
      ? "FAILED"
      : r.state === "never"
        ? "NEVER RUN"
        : `NO RUN in ${STALE_AFTER_HOURS}h`;
  lines.push(`🔴 ${r.name} — ${label}${r.state === "stale" ? ` (last ${ago(r.hoursAgo)})` : ""}`);
  if (r.last_run_summary) lines.push(`     ${String(r.last_run_summary).slice(0, 120)}`);
}
if (bad.length) lines.push("");

// Amber, not red, and worded as a finding rather than a failure.
for (const r of degraded) {
  lines.push(`🟠 ${r.name} — ran, with findings`);
  if (r.last_run_summary) lines.push(`     ${String(r.last_run_summary).slice(0, 160)}`);
}
if (degraded.length) lines.push("");

for (const r of ok) {
  lines.push(`✅ ${r.name} — ${ago(r.hoursAgo)}`);
}

// On-demand connections are LISTED, not silently omitted. A reader counting
// rows against the Data sources screen and finding fewer would reasonably
// wonder which one this forgot.
if (onDemand.length) {
  lines.push("");
  lines.push(`On demand, not scheduled: ${onDemand.map((c) => c.name).join(", ")}`);
}

// ── WHAT IS STILL WAITING ON RUPASH ────────────────────────────────────────
//
// Rupash, 2026-09-03: *"ensure to check or mark items done in the roadmap as
// well ... and this should be updated regularly."*
//
// TWO DIFFERENT STALENESS PROBLEMS, and only one of them was already solved.
// `roadmap:check` is a hard CI gate, so the SERVED PAGE can never be older
// than `docs/ROADMAP.md` — edit the markdown without regenerating and the
// build fails. What nothing watched is the second gap: **the markdown going
// stale against reality.** Three items were found closed-in-fact but open-on-
// paper in a single afternoon (R36's settings already set, R47 half done,
// R12's figures superseded by a decision made the day before).
//
// A count in a message he already receives is the smallest thing that makes
// "regularly" mechanical instead of a promise. It does not verify that any
// item is still true — nothing can do that automatically — but a number that
// never moves is itself the signal, and it is in front of him daily rather
// than only when he thinks to ask.
//
// FAILS OPEN. An unreadable or moved ROADMAP.md drops the line rather than
// breaking the sync report, because the report's own job is more important
// than this addition to it.
try {
  const roadmap = readFileSync(new URL("../../../docs/ROADMAP.md", import.meta.url), "utf8");
  // An OPEN request row starts `| R<n> |`; a closed one is struck, `| ~~R<n>~~`.
  // Counted from the same text the page is generated from, so this figure and
  // the page cannot disagree.
  const open = (roadmap.match(/^\| R\d+ \|/gm) ?? []).length;
  const closed = (roadmap.match(/^\| ~~R\d+~~ \|/gm) ?? []).length;
  if (open || closed) {
    lines.push("");
    lines.push(`Roadmap: ${open} item${open === 1 ? "" : "s"} still waiting on you, ${closed} closed`);
  }
} catch (err) {
  // WARNS RATHER THAN GOING SILENT. The first version of this block had the
  // path wrong by one level — scripts/ + "../.." lands in apps/, not the repo
  // root — and this catch swallowed it perfectly: the report rendered, looked
  // right, and simply had no roadmap line. Fail-open is correct here, but a
  // silent fail-open hides its own defect, so it says so.
  console.warn("[sync-report] roadmap count unavailable:", err.message);
}

// ── THE OPERATING-RULES REVIEW, WHEN IT FALLS DUE (R8, 2026-09-05) ────────
//
// Rupash owns docs/OPERATING_RULES.md and reviews it every six months or
// whenever a department is added. A review date with nothing watching it is a
// date, not a commitment.
//
// DELIBERATELY NOT A CI FAILURE. eval:operating-rules asserts the date exists
// and parses, and stops there: a build going red because a documentation
// review is due would stop deploys over a calendar, and a nightly red on a
// question nobody has answered is how a job stops being read -- the same
// argument that kept browser form checks off until R39 had a selector.
//
// So the reminder arrives HERE, in a message a person already opens every
// morning, and it says how overdue rather than merely that it is.
try {
  const rules = readFileSync(new URL("../../../docs/OPERATING_RULES.md", import.meta.url), "utf8");
  const m = rules.match(/Next review:\s*(\d{4}-\d{2}-\d{2})/);
  if (m) {
    // The same override the staleness alarm carries, for the same reason: a
    // reminder that has never fired is indistinguishable from one that
    // cannot. `--as-of=2027-04-01` proves this line appears. The workflow
    // never passes it.
    const asOf = process.argv.find((x) => x.startsWith("--as-of="))?.split("=")[1];
    const now = asOf ? new Date(asOf).getTime() : Date.now();
    const days = Math.floor((now - new Date(m[1]).getTime()) / 86_400_000);
    if (days >= 0) {
      lines.push("");
      lines.push(
        `Operating rules: review was due ${m[1]}` +
          (days === 0 ? " (today)" : ` (${days} day${days === 1 ? "" : "s"} ago)`) +
          " - docs/OPERATING_RULES.md"
      );
    }
  }
} catch (err) {
  // Same rule as the roadmap block above: fail open, but SAY SO. A silent
  // fail-open hides its own defect, and this file has already shipped one.
  console.warn("[sync-report] operating-rules review date unavailable:", err.message);
}

lines.push("");
lines.push("Detail: /admin/platform  ·  what needs you: /admin/roadmap");

// The headline is about the SYNCS. A run that completed and found something
// on a client's website is not an overnight sync failure, and saying it is
// puts a red flag on the one message that has to stay worth opening.
const report = {
  ok: bad.length === 0,
  title: "Overnight sync",
  lines,
};

if (DRY) {
  const mark = bad.length ? "🔴 FAILED" : degraded.length ? "🟠 OK, with findings" : "✅ OK";
  console.log(`${mark} — ${report.title}`);
  console.log(lines.join("\n"));
  console.log("\n(dry run — nothing sent)");
  process.exit(0);
}

const sent = await notifyLark(env, report);
if (!sent) {
  console.error("could not deliver the sync report");
  process.exit(1);
}
console.log(`sync report sent — ${bad.length} problem(s) of ${rows.length}`);
