/**
 * Re-measure roadmap 16.A.10's two quoted figures, and read the renew_note
 * vocabulary that the queue's states have to follow.
 *
 * WHY THIS IS A SCRIPT AND NOT A ONE-OFF QUERY. The item quotes "70 lines
 * lapsed in the last 90 days with no renewal note" and "143 renew_notes say
 * 'no reply'". Both are windowed on TODAY, so both move every night — a figure
 * anyone re-checks a week later will disagree with the roadmap unless the
 * definition that produced it is written down and runnable. 16.A.9's quoted
 * figure did not reproduce for exactly this reason.
 *
 * Read-only. Reuses `corpus-measure.mjs`'s v2 assertion and paginated select
 * rather than copying them: one implementation of "am I pointed at v2", and
 * one of "read past the 1000-row cap with the error checked".
 *
 *   node scripts/renewal-measure.mjs            # the figures + the vocabulary
 *   node scripts/renewal-measure.mjs --json     # same, machine-readable
 */
import { pathToFileURL } from "node:url";
import { loadEnvLocal, v2Client, selectAll } from "./corpus-measure.mjs";
import { normaliseNote } from "../lib/brain/renewal-vocabulary.ts";

/**
 * "Today" is Singapore's calendar day, not the machine's and not UTC's.
 * Same rule `v_service_expiry` pins (0025) — a date window that means one thing
 * in the view and another in a script is how one question gets two answers.
 */
export function sgToday(now = new Date()) {
  return new Date(now.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
}

export function shiftDays(isoDate, days) {
  return new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * The comparison key for a free-text-ish select field. Lark's `renew_note` is a
 * `select`, so the values are curated, but case and spacing still vary between
 * whoever configured the options — "No Reply" and "no reply" are one fact.
 *
 * DELEGATES to `lib/brain/renewal-vocabulary.ts` since 16.A.10 rather than
 * keeping its own copy: the queue's translation table keys on this exact fold,
 * and two implementations of "is this the same note" is how the measurement and
 * the queue start disagreeing about what 143 counts.
 */
export const noteKey = (v) => normaliseNote(v);
export const hasNote = (r) => noteKey(r.renew_note) !== "";

export const SERVICE_LINE_COLUMNS =
  "id, client_id, website_id, line_type, description, plan_name, provider, " +
  "start_date, expires_at, status, renew_note, price, currency, years_purchased, " +
  "domain_linked, domain_from_description, parent_company_name, source_deleted_at, synced_at";

export async function measureRenewals(sb, now = new Date()) {
  const today = sgToday(now);
  const windowStart = shiftDays(today, -90);

  const all = await selectAll(sb, "service_lines", SERVICE_LINE_COLUMNS, "id");
  const live = all.filter((r) => r.source_deleted_at === null);

  const lapsed = (r) => r.expires_at && r.expires_at >= windowStart && r.expires_at <= today;

  const vocabulary = new Map();
  for (const r of all) {
    if (!hasNote(r)) continue;
    const k = noteKey(r.renew_note);
    const e = vocabulary.get(k) ?? { key: k, spellings: new Map(), all: 0, live: 0 };
    e.all += 1;
    if (r.source_deleted_at === null) e.live += 1;
    const spelling = String(r.renew_note).trim();
    e.spellings.set(spelling, (e.spellings.get(spelling) ?? 0) + 1);
    vocabulary.set(k, e);
  }

  const upcoming = {};
  for (const h of [30, 60, 90]) {
    const end = shiftDays(today, h);
    const rows = live.filter((r) => r.expires_at && r.expires_at >= today && r.expires_at <= end);
    upcoming[h] = { total: rows.length, withoutNote: rows.filter((r) => !hasNote(r)).length };
  }

  const lapsedLive = live.filter(lapsed);
  const lapsedByNote = new Map();
  for (const r of lapsedLive) {
    const k = hasNote(r) ? noteKey(r.renew_note) : "(no note)";
    lapsedByNote.set(k, (lapsedByNote.get(k) ?? 0) + 1);
  }

  return {
    today,
    windowStart,
    counts: {
      serviceLines: all.length,
      live: live.length,
      tombstoned: all.length - live.length,
      liveDated: live.filter((r) => r.expires_at).length,
    },
    figure1: {
      quoted: 70,
      lapsedLive: lapsedLive.length,
      lapsedLiveNoNote: lapsedLive.filter((r) => !hasNote(r)).length,
      lapsedAllNoNote: all.filter((r) => lapsed(r) && !hasNote(r)).length,
      // The roadmap says "lapsed", which could reasonably exclude a line
      // expiring today. Reported so the reader can see the definition is not
      // what moved the number.
      lapsedLiveNoNoteStrict: live.filter(
        (r) => r.expires_at && r.expires_at >= windowStart && r.expires_at < today && !hasNote(r)
      ).length,
    },
    figure2: {
      quoted: 143,
      all: all.filter((r) => noteKey(r.renew_note) === "no reply").length,
      live: live.filter((r) => noteKey(r.renew_note) === "no reply").length,
    },
    vocabulary: [...vocabulary.values()].sort((a, b) => b.all - a.all),
    lapsedByNote: [...lapsedByNote.entries()].sort((a, b) => b[1] - a[1]),
    upcoming,
    lapsedLiveRows: lapsedLive,
  };
}

async function main() {
  const env = loadEnvLocal();
  const sb = v2Client(env);
  const m = await measureRenewals(sb);

  if (process.argv.includes("--json")) {
    console.log(
      JSON.stringify(
        { ...m, lapsedLiveRows: m.lapsedLiveRows.length, vocabulary: m.vocabulary.map((v) => ({ ...v, spellings: [...v.spellings] })) },
        null,
        2
      )
    );
    return;
  }

  console.log(`\nSingapore today ${m.today}; 90-day lapsed window [${m.windowStart}, ${m.today}]`);
  console.log(
    `service_lines ${m.counts.serviceLines}  (live ${m.counts.live}, tombstoned ${m.counts.tombstoned}, live+dated ${m.counts.liveDated})`
  );

  console.log(`\nFIGURE 1 — roadmap says 70 lapsed in 90 days with no renewal note`);
  console.log(`  live lines that lapsed in the window ......... ${m.figure1.lapsedLive}`);
  console.log(`  ...of those with no renew_note .............. ${m.figure1.lapsedLiveNoNote}   <-- the figure`);
  console.log(`  same but counting tombstoned lines too ...... ${m.figure1.lapsedAllNoNote}`);
  console.log(`  same but excluding lines expiring today ..... ${m.figure1.lapsedLiveNoNoteStrict}`);

  console.log(`\nFIGURE 2 — roadmap says 143 renew_notes say "no reply"`);
  console.log(`  all rows ................................... ${m.figure2.all}`);
  console.log(`  live rows only ............................. ${m.figure2.live}   <-- the figure`);

  console.log(`\nrenew_note VOCABULARY — ${m.vocabulary.length} distinct values`);
  console.log(`  ${"value".padEnd(22)} ${"all".padStart(5)} ${"live".padStart(6)}   spellings`);
  for (const v of m.vocabulary) {
    const sp = [...v.spellings.keys()];
    console.log(
      `  ${v.key.padEnd(22)} ${String(v.all).padStart(5)} ${String(v.live).padStart(6)}   ${sp.length > 1 ? sp.join(" | ") : ""}`
    );
  }
  const noted = m.vocabulary.reduce((a, v) => a + v.all, 0);
  console.log(`  ${"".padEnd(22)} ${String(noted).padStart(5)} ${String(m.vocabulary.reduce((a, v) => a + v.live, 0)).padStart(6)}   rows carrying any note`);

  console.log(`\nLAPSED-90d live lines, by note`);
  for (const [k, n] of m.lapsedByNote) console.log(`  ${k.padEnd(24)} ${n}`);

  console.log(`\nFORWARD PIPELINE — live lines expiring within`);
  for (const h of [30, 60, 90]) {
    console.log(`  ${String(h).padStart(3)} days: ${String(m.upcoming[h].total).padStart(4)}   (no note: ${m.upcoming[h].withoutNote})`);
  }
  console.log("");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
