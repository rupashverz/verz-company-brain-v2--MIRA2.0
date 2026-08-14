# Where things stand — plain-language status

Last updated: 2026-08-15 (afternoon). This is the quick-read version.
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

## You were right to doubt the linking (fixed 2026-08-15)

You asked me to check whether Laravel (who has active maintenance) and Lark
(domain/hosting/SSL renewals) were actually being cross-referenced properly,
since they serve different purposes. Good call — they weren't, and the scale
of it was bad: **98.7% of domains that exist in both systems (304 of 308)
had been split into two separate client records instead of one.** Only 22
clients out of ~2,000 Laravel maintenance clients were correctly linked to
their Lark data before this fix.

Root cause: the Lark sync only ever checked a domain match on the top-level
"company header" record. The actual domain almost always lives on a *child*
record underneath it (the real hosting/SSL/domain line), and children were
just blindly inheriting whatever client the parent had already resolved to
— never getting their own chance to match. Concrete example: Laravel had a
client called "Suryadi" (a contact person's name) with website
`beautylanguage.com`. Lark's own top-level record for the same company had
no domain on it at all, so it created a brand-new client called "Beauty
Language" — and the child record that *did* carry the domain
(`www.beautylanguage.com`, on the hosting line) never got to correct that,
because children didn't check domains at all.

Fixed by having every record — parent or child — check its own domain
against what already exists before falling back to name-matching or
creating anything new. Re-ran the sync: correctly-linked clients went from
22 to 1,061. Then cleaned up 1,046 now-empty duplicate client records left
over from the old bug (verified each one was a pure duplicate of data that
now exists correctly elsewhere before deleting anything — 209 more were
left alone because they had contact or website info not found anywhere
else, flagged for manual review rather than guessed at).

Also broadened how the AI searches for a client, since real staff search by
company name, a contact's name, a website URL in any format
(`https://www.x.com/`, `x.com`, `www.x.com` — all now treated the same),
project name, or an email — including searching by a colleague's email to
find everyone else at the same company domain. Tested live against the
Beauty Language/Suryadi case above and it now correctly surfaces everything
for that client no matter which of those you search by.

A separate, smaller version of this same underlying problem still exists on
15 domains, where Laravel's own `client_name` field holds one contact
person's name across genuinely different real companies (the same issue as
the Ace/Vic case flagged earlier, which is still on hold pending your
decision on how to handle it).

## You pushed back again, and again it was justified (2026-08-15)

You asked why the plan type still looked like text, why so many clients had
an empty Laravel ID, and told me to deep dive the whole database rather than
just the one thing I'd fixed. Checking each properly:

- **Plan type was already an ID** — it has a real ID column with a proper
  database link to the type list, on all 4,538 records, and nothing
  disagrees with it. What you were seeing is the readable text sitting next
  to it. I've now made the ID authoritative when the AI reads a record too,
  so a rename on the Laravel side can't leave a stale label behind.
- **The empty Laravel client ID was worse than it looked, and is gone.** It
  could never have been filled in: Laravel has no client table and no client
  ID anywhere — client details are copied onto each maintenance record. The
  column was 0% filled while our own docs called it "the join key to
  Laravel", and two pieces of code were relying on it, including a leftover
  data-receiving endpoint that also silently ignored its own write errors.
  Removed all of it. The real link to Laravel (the maintenance record ID) is
  filled in on 4,537 of 4,538 rows and was never affected.
- **Website addresses were stored in every format at once** — with and
  without `https://`, with and without `www.`, with and without a trailing
  slash, 230 with broken link formatting from the Lark export, some holding
  several addresses in one field, and some holding text that isn't an
  address at all ("Mobile App", "Released Live app in App Store"). That's
  the exact list you described people searching by. The database now works
  out the clean domain itself for every record, so no piece of code can
  forget to. It also correctly refuses to treat "Released Live app in App
  Store" as a web address, which had been making two unrelated clients look
  like they shared one.

**Your point about the fixes sticking is now built in.** There's an
automatic integrity check that runs at the end of every sync and fails
loudly if any of these problems reappear — ten checks, one for each bug
that actually happened. It looks at totals, not one hand-picked example,
because that's precisely how the earlier problem hid from me.

It earned its keep immediately: it caught three more real faults, including
one where a single record was being silently recreated on **every single
sync run**, forever. I also ran each sync twice and compared, which is the
only honest way to prove "re-running is safe" — the second run now changes
nothing at all, which was not true before today.

## The Lark parent/child concept you explained (Ucommune) — now built in

You described the case where a family has a parent company row, a **Domain**
sub-row for one domain, and a **Hosting** sub-row whose associated domain is
a *different* one. I checked your exact Ucommune records, and the system
already reads them the way you described:

- Client: **Ucommune** (one client, from the parent row)
- Domain `uclub.asia` — held with us, **no hosting attached**
- Hosting "Business 40" — attached to `ucommune.com.sg`, a different domain

Both domains are stored as separate websites under that one client, so
searching **either** one finds Ucommune. It also correctly ignored
"Will not renew anymore" sitting in the Domain Linked column and took the
domain from the row's description instead — that free-text value is exactly
what had been creating a junk record on every sync run before today.

I've written this rule into the sync code and the data-source docs rather
than leaving it as something I happened to get right, so a future change
can't quietly break it.

## Duplicate clients: 63 merged, 38 left for you

You asked me to verify properly and merge where I'm sure. Here's what I did
and, more importantly, where I stopped.

The only thing I matched on is a **shared domain** — never a name. That
distinction matters: matching on names is exactly what created the fictional
"Ace" client that bundled three unrelated businesses together. A domain
belongs to one company, so two records holding the same domain are the same
company.

I also checked each one a second way. For **55 of the 63**, both records
share a contact email domain as well — for example `aileen.ong@halcyonagri.com`
appears under both "Halcyon Agri Corporation Limited" and "Aileen Ong and
Vince Tan". Two independent signals, no doubt. The remaining 8 are the
obvious ones where a company sits opposite a person's first name ("Lexikon
Pte Ltd" vs "Ann", "Ubac Pte Ltd" vs "Heidi").

**What I deliberately did NOT merge — the 38 you should look at:**

- **Groups of 3+ records that chain together.** Merging A-B, then B-C, then
  C-D quietly collapses four companies into one; that's precisely how the
  "Ace" mess formed. Example held back: "Irene Chiang / Singapore National
  Employers Federation / Mr Heng / Singapore National Stroke Association /
  Yen Nee" — five records covering two genuinely different associations.
- **Records spanning several different companies in Lark**, where merging
  would drag unrelated businesses along.
- **Two cases where both sides are companies** with no shared email and no
  word in common: "Dr. Mortgage" vs "OneStop Professional Consultancy", and
  "MultiNine Corporation Pte Ltd" vs "Emporio Team". A shared domain here
  could equally mean one is the other's agency or parent rather than the
  same firm. **These two are worth 30 seconds of your time.**

Nothing was lost. The discarded name survives as a contact *and* as a
recorded alias, so searching "Lee Min Jia" still returns Yamato Transport —
I tested exactly that against the live system.

**One thing I got wrong and had to fix.** Merging alone doesn't stick. Your
Laravel records still carry the old name, so the very next sync recreated a
client I'd just merged away — "Agnes" came straight back. I've added a table
that remembers "Agnes now means Hong Seh Marine Pte Ltd", wired both syncs
to consult it, and re-ran them to confirm nothing gets recreated. Without
that, every merge would have quietly undone itself on the next sync.

Result: cross-linked records that disagreed about who the client is dropped
from 203 to 99, and Laravel/Lark records for the same domain now land on one
client 98.3% of the time (was 95.8%).

## Project type is now solved — and checking your SQL dump is what did it

You said the full SQL dump was already in the project folder. Checking it
properly paid off, though not the way either of us expected: there's no
hosting/project-type lookup table in there (I went through all 31 tables).

What actually cracked it was noticing that your **maintenance type names
already say the platform** — "Shopify Maintenance (Turquoise)", "WP
Maintenance (Basic)". That's completely independent of the project-type
number, so lining the two up is real evidence rather than a guess:

- WordPress-named plans → project type **1** on 710 of 718 records (98.9%)
- Shopify-named plans → project type **3** on 170 of 171 records (99.4%)

Those are exactly positions 1 and 3 in your Type of Project dropdown, across
880 records — versus the 8 overlapping records I had to work with last time.
The numbers also run 1–7 with no gaps against a 7-item dropdown, and the
resulting split matches what you'd expect from the business:

| # | Type | Records |
|---|---|---|
| 1 | Wordpress | 2,418 |
| 2 | Magento | 299 |
| 3 | Shopify | 411 |
| 4 | Custom | 153 |
| 5 | Enterprise | 2 |
| 6 | Mobile | 1 |
| 7 | Others | 45 |

The AI now says "Shopify" instead of "3". I've recorded, per row, which
entries are backed by that evidence (1 and 3) and which follow dropdown
order without independent confirmation — so nobody later mistakes one for
the other.

## We only ever read from your systems — nothing is written back

I checked this in the code rather than going from memory:

- **Laravel (maintenance portal)** — the sync only ever runs `SELECT`, and
  the database user itself is read-only, so even a bug couldn't write. The
  old leftover endpoint that could have received pushes has been deleted.
- **Lark sheet** — only the "list records" command is used. There is no
  create, update or delete call anywhere in the code.
- **Freshdesk** — we read tickets, and Freshdesk pushes new ones to us. We
  never write to a ticket.

**About "and we never will":** two things in the later plan would write
something *additional* — the Lark bot replying in chat when someone asks it
a question, and an AI-drafted **private internal note** on a Freshdesk
ticket for your team to review (never visible to a client, never sent
without a human). Neither one edits your actual records: not a row in the
Lark sheet, not a maintenance record, not a ticket's fields.

If you want a firm rule of "never write anything at all, anywhere", that's
completely doable — it just means dropping those two features later. Worth
deciding now rather than discovering it at that point. Tell me which you
prefer and I'll write it down as a rule.

## What's actually running right now

- **A real database** holding real data from three systems: 3,053 clients
  (deduplicated — see below), 3,583 websites, 4,538 maintenance records
  (Laravel), 6,214 domain/hosting/SSL/CDN records (Lark), **~30,000 support
  tickets (Freshdesk, full history back to Aug 2022)**. All synced
  read-only — nothing on any source system was touched.
- **The nine core questions now have an automated, repeatable test** —
  9/9 passing, checked against real answer content (not just "did it
  respond"). This is what "the AI actually works" now rests on, not manual
  spot-checks.
- **All three link up automatically where the same client appears** —
  matched by domain. This is genuinely true now, but it wasn't when I first
  said so — see "You were right to doubt the linking" below, you caught a
  real gap here. Just re-tested on the exact client I originally found
  broken: asked for their maintenance, hosting and support history all at
  once, and it correctly combined the Laravel maintenance plan, the Lark
  hosting/SSL records, and both systems' separate contacts into one answer.
  That's not a scripted demo, that's the AI actually reading and connecting
  real records.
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

## Open items, waiting on a decision from you

These are the things I've deliberately stopped on rather than guessed. None
are technical blockers.

1. **The 38 client groups I held back from merging** (161 were merged in
   total — see above). They're in `apps/web/merge-clients-report.json`
   under `needsReview`, each with the reason. The two quickest wins are the
   org-vs-org pairs: is "Dr. Mortgage" the same business as "OneStop
   Professional Consultancy", and is "Emporio Team" the same as "MultiNine
   Corporation Pte Ltd"? Tell me yes/no and I'll merge them.

   Related, and worth knowing: some of your Laravel records file a **person's
   name against several unrelated companies** — "Michelle" holds websites and
   maintenance for Sands Global, Seiko, Acez, Ampersand and others. I did
   *not* rename those, because calling that record "Sands Global" would
   mislabel everyone else under it. Searching any of those company names
   still works. Splitting them into proper per-company records is a bigger
   piece of work and I'd want your steer before starting it.
2. **Hosting type numbers** — I need one small thing from you (project
   type is now solved, see below). Paste the options in the **"Type of
   Hosting Plan"** dropdown as text, in order. Even better and completely
   definitive: right-click that dropdown → Inspect, and copy what you see —
   the HTML shows `value="4"` next to each label, which settles it outright
   rather than me inferring from position.

   You were right that the SQL dump was worth checking. I went through all
   31 tables in it: there is genuinely no hosting-type lookup table
   anywhere. I also tried decoding it from your own records — hosting names
   *do* appear in the remarks and history fields on 108 maintenance
   records — but those turned out to be narrative ("migrated from Business
   40 to…"), so "Business 40" shows up against four different numbers. It
   describes history, not that record's own plan. I'd rather tell you that
   than write a mapping I can't stand behind.
3. **Production Lark base.** Still pointed at the test base (which holds
   real client data). One-line change once you give me the real one.
4. **The 209 flagged client records** the cleanup deliberately did not
   delete, because each had a contact or website not found anywhere else.
   They're listed in `cleanup-needs-review.json` if you want to work
   through them.
5. **Login access** — right now anyone with a `@verzdesign.com` email. Say
   if that should be narrower.
