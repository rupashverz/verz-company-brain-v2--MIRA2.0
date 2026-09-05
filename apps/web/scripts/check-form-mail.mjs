#!/usr/bin/env node
/**
 * R40 — did the test enquiry ACTUALLY arrive, and did it land in spam?
 *
 *   node scripts/check-form-mail.mjs [--dry-run] [--since-hours=48]
 *
 * ── WHAT THE FORM CHECK ALREADY PROVES, AND WHERE IT STOPS ────────────────
 *
 * A pass today means the site's own plugin observed the real `wp_mail` /
 * PHPMailer call — the site saying "I handed this to my mail layer". That is
 * much stronger than an HTTP 200 and it is most of what R40 asked for.
 *
 * It is not delivery. Between that call and a person reading the enquiry sit
 * an SMTP relay that may be down, SPF/DKIM alignment that may fail, a spam
 * folder, and a mailbox nobody opens. **A site can pass every check this
 * system runs and have been dropping its enquiries into spam for a month**,
 * and nothing here would have said so.
 *
 * ── THREE OUTCOMES, NOT TWO ───────────────────────────────────────────────
 *
 * Inbox, spam, and never arrived are three different problems with three
 * different fixes. The middle one is both the most likely to be quietly true
 * and the only one nobody can discover by looking at the website, so it gets
 * its own verdict rather than being folded into either neighbour.
 *
 * ── AND WHY THIS RUNS THE NEXT NIGHT ──────────────────────────────────────
 *
 * Mail is asynchronous; ten minutes is an ordinary delay. Waiting inside the
 * site check would multiply its wall-clock by the number of forms to learn
 * something that reads exactly as well a day later. So this looks at runs from
 * the LAST 48 HOURS that have not been looked at yet, and `mail_checked_at`
 * keeps "not looked at" distinct from "looked at, not there" — the same rule
 * the rest of the checker follows.
 *
 * ── CREDENTIALS ───────────────────────────────────────────────────────────
 *
 * FORM_MAIL_USER, FORM_MAIL_PASS (a Gmail APP PASSWORD, not the account
 * password), optionally FORM_MAIL_HOST and FORM_MAIL_FOLDERS. Absent, this
 * SKIPS and says so — a monitoring job that fails loudly for want of an
 * optional feature is a job people learn to ignore.
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { findRefs, probeMailbox, inspectOurMessage } from "../lib/site-health/imap-search.mjs";

const DRY = process.argv.includes("--dry-run");
const SINCE_HOURS = Number(
  process.argv.find((a) => a.startsWith("--since-hours="))?.split("=")[1] ?? 48
);
// A FLOOR ON HOW YOUNG A RUN CAN BE. The workflow puts this step BEFORE the
// site checks so everything it examines is a day old -- but a step order is
// not a guarantee, and reversing it would mark tonight's submissions "never
// arrived" seconds after they were sent, which is both wrong and the most
// alarming thing this script can say. The guard belongs in the script.
const MIN_AGE_MINUTES = Number(
  process.argv.find((a) => a.startsWith("--min-age-minutes="))?.split("=")[1] ?? 120
);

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

// THE PROJECT IS ASSERTED, NOT ASSUMED. This writes to a live table and the
// same laptop holds credentials for a different, older project.
const ref = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split(".")[0];
if (ref !== "jevlmkmfchxuwpuehmgy") {
  console.error(`Refusing to write: expected the v2 project, got "${ref}".`);
  process.exit(1);
}

if (!env.FORM_MAIL_USER || !env.FORM_MAIL_PASS) {
  console.log("MAIL ARRIVAL — skipped: no monitoring mailbox configured.");
  console.log("  Set FORM_MAIL_USER and FORM_MAIL_PASS (a Gmail app password) to enable it.");
  console.log("  Until then a form check proves the site SENT the enquiry, not that it arrived.");
  process.exit(0);
}

const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
  global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
});

const since = new Date(Date.now() - SINCE_HOURS * 3_600_000).toISOString();
const until = new Date(Date.now() - MIN_AGE_MINUTES * 60_000).toISOString();

// Only runs that actually SUBMITTED something. A render-only check sent no
// mail, so looking for its reference and reporting it missing would invent a
// failure out of a check that never claimed to send anything.
const { data: pending, error } = await supabase
  .from("form_check_runs")
  .select("id, domain, form_url, form_label, form_ref, check_ref, checked_at, submit_accepted")
  .not("check_ref", "is", null)
  .is("mail_checked_at", null)
  .eq("submit_attempted", true)
  .gte("checked_at", since)
  .lte("checked_at", until)
  .order("checked_at", { ascending: false })
  .limit(200);

// PostgREST answers a bad column with null data and no throw, which would read
// here as "nothing to check" — and this script would report all clear against
// a query that never ran.
if (error) {
  console.error(`Could not read form_check_runs: ${error.message}`);
  if (/mail_checked_at|check_ref/.test(error.message)) {
    console.error("Migration 0202/0203 has not been applied: npx supabase db push --linked");
  }
  process.exit(1);
}

console.log("MAIL ARRIVAL — R40");
console.log("=".repeat(78));
console.log(
  `  ${pending.length} submitted run(s) between ${SINCE_HOURS}h and ${MIN_AGE_MINUTES}min ago, with a reference and no mailbox check yet.`
);

if (!pending.length) {
  console.log("  Nothing to look for.");
  process.exit(0);
}

const refs = [...new Set(pending.map((r) => r.check_ref))];
let found;
try {
  found = await findRefs(
    {
      host: env.FORM_MAIL_HOST || "imap.gmail.com",
      user: env.FORM_MAIL_USER,
      pass: env.FORM_MAIL_PASS,
      folders: env.FORM_MAIL_FOLDERS ? env.FORM_MAIL_FOLDERS.split(",").map((s) => s.trim()) : undefined,
    },
    refs
  );
} catch (err) {
  // A mailbox that cannot be reached is NOT evidence that mail did not
  // arrive, so nothing is marked checked. The rows stay pending and tomorrow
  // night looks again — the alternative writes "never arrived" against a
  // hundred healthy forms because a password expired.
  console.error(`  Mailbox unreachable, nothing marked: ${err.message}`);
  process.exit(1);
}

const now = new Date().toISOString();
const counts = { inbox: 0, spam: 0, missing: 0 };
const updates = pending.map((row) => {
  const hit = found[row.check_ref];
  if (hit) counts[hit.folder]++;
  else counts.missing++;
  return {
    id: row.id,
    mail_checked_at: now,
    mail_folder: hit ? hit.folder : null,
    mail_arrived_at: hit ? hit.date : null,
    mail_uid: hit ? hit.uid : null,
    row,
  };
});

for (const u of updates) {
  const where = u.mail_folder ?? "NOT FOUND";
  const what = u.row.form_label || u.row.form_ref || u.row.form_url;
  console.log(`  ${where.padEnd(9)} ${u.row.domain}  ${what}  ref ${u.row.check_ref}`);
}

console.log("");
console.log(`  inbox ${counts.inbox} · spam ${counts.spam} · not found ${counts.missing}`);
if (counts.spam > 0) {
  console.log("  SPAM IS A REAL FAILURE: those enquiries reach nobody, and the site looks healthy.");
}

// ── NOTHING FOUND IS TWO DIFFERENT ANSWERS ───────────────────────────────
//
// The first live run reported five NOT FOUND and there was no way to tell
// whether three client forms had silently stopped delivering or this script
// was searching wrongly -- opposite problems, one urgent, and the report read
// the same either way. That is the vacuous pass, and a monitoring script is
// the worst place to ship one.
//
// So when NOTHING matched, say what the mailbox actually holds. Recognisably
// ours but no reference matched means the SEARCH is wrong. Nothing of ours at
// all means the MAIL is not arriving, which is the finding worth waking
// somebody for.
if (counts.inbox === 0 && counts.spam === 0) {
  try {
    const probe = await probeMailbox({
      host: env.FORM_MAIL_HOST || "imap.gmail.com",
      user: env.FORM_MAIL_USER,
      pass: env.FORM_MAIL_PASS,
      folders: env.FORM_MAIL_FOLDERS ? env.FORM_MAIL_FOLDERS.split(",").map((s) => s.trim()) : undefined,
    });
    console.log("");
    console.log("  Nothing matched, so: what is actually in the mailbox?");
    let ours = 0;
    for (const f of probe) {
      if (f.error) {
        console.log(`    ${f.folder}: could not be opened - ${f.error}`);
        continue;
      }
      ours += f.ours || 0;
      console.log(
        `    ${f.folder}: ${f.exists} message(s), ${f.recent24h} in the last 24h, ${f.ours} matching \"Automated health check\"`
      );
    }
    console.log("");
    if (ours > 0) {
      console.log("  THE MAIL IS ARRIVING AND THE SEARCH IS NOT FINDING IT. This is a bug here, not a site fault.");
      // And WHICH of the two search faults it is. The reference is either not
      // in the delivered message, or it is there and the server will not match
      // it -- opposite fixes, so the message itself is read rather than
      // reasoned about. Narrow output by design: the reference, the transfer
      // encoding, and nothing else.
      try {
        const seen = await inspectOurMessage({
          host: env.FORM_MAIL_HOST || "imap.gmail.com",
          user: env.FORM_MAIL_USER,
          pass: env.FORM_MAIL_PASS,
          folders: env.FORM_MAIL_FOLDERS ? env.FORM_MAIL_FOLDERS.split(",").map((s) => s.trim()) : undefined,
        });
        if (!seen.found) {
          console.log("    (could not re-open one of our messages to read it)");
        } else {
          console.log(
            `    read one: encoding=${seen.encoding}, ${seen.bytes} bytes, carries the words 'Check ref'=${seen.hasCheckRefWords}`
          );
          console.log(`    the reference IN the delivered message: ${seen.ref ?? "(none present)"}`);
          console.log(`    body carries our own sentence: ${seen.carriesOurSentence}`);
          if (seen.afterOurSentence) console.log(`    what follows it: ${seen.afterOurSentence}`);
          if (!seen.ref) {
            console.log("    So the site's mail template is not carrying the message body through. Matching on it cannot work.");
          } else {
            console.log("    So the reference IS delivered and the server's search is not matching it.");
          }
        }
      } catch (err) {
        console.warn(`    could not read one of our messages: ${err.message}`);
      }
    } else {
      console.log("  NO HEALTH-CHECK MAIL IN THE MAILBOX AT ALL. The sites report sending it; nothing is landing.");
      console.log("  That is the deliverability failure this check exists to catch - or the mailbox is not the recipient.");
    }
  } catch (err) {
    console.warn(`  could not probe the mailbox: ${err.message}`);
  }
}

if (DRY) {
  console.log("  --dry-run: nothing written.");
  process.exit(0);
}

let written = 0;
for (const u of updates) {
  const { error: upErr } = await supabase
    .from("form_check_runs")
    .update({
      mail_checked_at: u.mail_checked_at,
      mail_folder: u.mail_folder,
      mail_arrived_at: u.mail_arrived_at,
      mail_uid: u.mail_uid,
    })
    .eq("id", u.id);
  if (upErr) console.error(`  could not record ${u.row.check_ref}: ${upErr.message}`);
  else written++;
}
console.log(`  ${written}/${updates.length} recorded.`);
