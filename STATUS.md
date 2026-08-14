# Where things stand — plain-language status

Last updated: 2026-08-15 (midday). This is the quick-read version.
For full technical detail see [`CLAUDE.md`](CLAUDE.md) and
[`docs/DATA_SOURCES.md`](docs/DATA_SOURCES.md). For the full checklist across
all four Brains (not just Maintenance) see [`ROADMAP.md`](ROADMAP.md).

## The one-line version

All three of your data sources — Laravel, Lark, and Freshdesk — are in the
system now, correctly linked to each other where they overlap. You can ask
"tell me everything about this client before I contact them" and get an
answer that draws on maintenance history, renewals, and support tickets all
at once. That's the actual product this whole project is meant to deliver,
and it's working.

## What's actually running right now

- **A real database** holding real data from three systems: 4,096 clients,
  3,581 websites, 4,538 maintenance records (Laravel), 6,214 domain/
  hosting/SSL/CDN records (Lark), **~30,000 support tickets (Freshdesk,
  full history back to Aug 2022)**. All synced read-only — nothing on any
  source system was touched.
- **The nine core questions now have an automated, repeatable test** —
  9/9 passing, checked against real answer content (not just "did it
  respond"). This is what "the AI actually works" now rests on, not manual
  spot-checks.
- **All three link up automatically where the same client appears** —
  matched by domain. Just tested this on a real client: asked for the full
  picture before contacting them, and it correctly combined 5 maintenance
  plans, 2 renewal records, and 5 support tickets into one answer — and on
  its own flagged a recurring login-access issue across several tickets and
  a missing SSL/domain record worth checking before the call. That's not a
  scripted demo, that's the AI actually reading and connecting real records.
- **A real website**, login required, working end to end.

## What was genuinely hard about the Freshdesk piece

The original plan assumed Freshdesk tickets would carry a field linking
straight to a Laravel client ID. Checked against your real account: that
field doesn't exist. What actually works, confirmed against real tickets:
most of your support tickets are automated notifications whose subject line
already contains the client's domain (e.g. "[garibaldi.com.sg] Site Lockout
Notification"), with the person's email as a fallback when it doesn't. Had
to teach the matching logic to also ignore your own tooling — a monitoring
service and your hosting panel both show up as the "sender" on notification
tickets, and treating those as if they were client domains would have
mislinked things. 76% of the last 12 months' tickets matched to a client
this way; the rest are things like internal tickets or one-off inquiries
from people not yet in the system, which is expected, not an error.

## Mistakes I made and fixed along the way (being upfront, not burying this)

All three sync scripts hit real bugs before working cleanly. None of them
lost or corrupted data — everything was caught, explained to you, and fixed
within the same session, confirmed correct directly in the database, not
just trusted from a log message.

- **Laravel sync**: a tool I was using silently only checked the first
  1,000 existing records when deciding what was "already synced," so a
  second run didn't recognize ~961 clients that already existed and made
  second copies. Caught before calling it done, deleted the duplicates with
  your go-ahead, fixed the cause, verified with zero duplicates afterward.
- **Lark sync**: caught a bug in review, before running anything — a step
  resolving "which client does this belong to" was reading the wrong field,
  which would have linked a record to the wrong client. Fixed before the
  real run.
- **Freshdesk sync**: hit Freshdesk's own rate limit on the first attempt
  (was moving faster than their API allows) — fixed to pace itself properly
  and wait when asked to. Also caught that alert emails from your monitoring
  tool were being mistaken for client domains — fixed before the real run.

A small number of records in each system had too little information to
safely identify who they belong to — sitting unlinked with a note rather
than guessed at (15 Laravel, 20 Lark, ~3,600 of the 14,991 Freshdesk
tickets, mostly internal or one-off tickets with no client match to find).

## Syncing: Freshdesk is live and real-time now, Laravel and Lark stay manual

**Freshdesk is done and verified — genuinely real-time, not just built.**
Two Automation Rules are active in your Freshdesk account (Ticket Updates +
Ticket Creation), both pointing at the Brain's webhook. Tested with a real
ticket created and then updated through the actual Freshdesk API (not just
me calling the webhook directly) — confirmed Freshdesk itself triggered
both rules, the ticket landed in the Brain correctly linked to the right
client within seconds of creation, and the status change landed just as
fast. Test ticket deleted afterward, nothing left behind.

One thing checked and ruled out: Freshdesk's automatic ticket auto-close
(after N days of inactivity) can't be caught by a webhook rule on this
account — the "System" event category only covers mail-delivery failures,
nothing else. Not a real gap: a ticket only auto-closes after a human
already resolved it, which the Updates rule already caught. The final
Resolved → Closed flip is a formality, not new information, and if it ever
matters the Freshdesk backfill script can be re-run to pick it up.

Laravel and Lark stay manual until n8n exists — your own words, saved: "we
will need the proper sync maybe using n8n etc as it can't be manual."
Freshdesk didn't need to wait for that, since it was always meant to push
rather than be polled.

## What's next, in order

1. Dify and n8n get stood up when the plan actually needs them — including
   turning Laravel/Lark from manual into scheduled.
2. Real knowledge base — currently KIV on your call (Google Drive doesn't
   have much yet). Lark Docs is a separate, still-open question.
3. If it ever matters: the ~2,000+ Freshdesk tickets older than Aug 2022
   that a single sync pass couldn't reach (Freshdesk's own API caps a list
   at 30,000) — would need a small follow-up (date-chunked fetching), not
   started since it's unlikely to matter for day-to-day support context.

## Things only you can do (not a technical blocker, just needs your say-so)

- Point me at the *production* Lark base when you're ready (still on the
  test one — real client data, just not the designated production base).
- The hosting-type/project-type number mappings — if your Laravel developer
  can give me the code that defines them, that closes the last open
  data-mapping question.
- Confirm who should be able to log in (right now: anyone with a
  `@verzdesign.com` email — say if it should be narrower).
