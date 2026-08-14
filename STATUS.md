# Where things stand — plain-language status

Last updated: 2026-08-14 (late night). This is the quick-read version. For
full technical detail see [`CLAUDE.md`](CLAUDE.md) and
[`docs/DATA_SOURCES.md`](docs/DATA_SOURCES.md). For the full checklist across
all four Brains (not just Maintenance) see [`ROADMAP.md`](ROADMAP.md).

## The one-line version

Your real Laravel client data is in the system now — 1,961 clients synced
from the live database — and you can ask real questions about real clients
and get correct answers back. Tested end to end, not just deployed.

## What's actually running right now

- **A real database** holding your real data: 1,961 clients, 2,548 websites,
  4,537 maintenance records, synced directly from Laravel's live database
  (read-only — nothing on the Laravel side was touched or changed).
- **A real website** — https://verz-company-brain.vercel.app — deployed,
  auto-updates on every push, login required.
- **A login screen**, `@verzdesign.com` only, fully working end to end
  including the sign-in email redirect (the step you completed).
- **You can ask it real questions about real clients.** Just tested with a
  client picked at random from the sync (not a test fixture): asked about
  their maintenance plan and expiry, and it correctly reported the man-hours,
  dates, and even caught an inconsistency in their own records worth a
  second look (the plan is labelled "WP Maintenance" but the notes say the
  site isn't WordPress) — the kind of thing a person skimming the record
  might miss.

## How the sync works, and two mistakes I made and fixed along the way

You gave me a read-only database login (cPanel) rather than needing your
Laravel developer to build and deploy anything — I connect directly, read,
and write into Supabase. Laravel is never written to.

Being upfront about what went wrong before it worked cleanly, since you'd
rather know than not:

1. The first real run wrote your data correctly, then failed partway through
   on an unexpected rule in the database (a field that couldn't be left
   blank). Small fix, but I re-ran the whole thing to pick up where it left
   off — except the "check what's already there" step silently only checked
   the first 1,000 records (a default limit in the tool I was using I hadn't
   accounted for), so it didn't recognize ~961 clients that already existed
   and created second copies of them.
2. I caught this before calling it done, explained it to you, deleted the
   duplicates with your go-ahead, fixed the actual cause, and verified it
   properly this time — ran the whole sync three times in a row and
   confirmed the second and third runs created zero duplicates.

Nothing was lost or corrupted; this was caught and corrected within the same
session before any real use, and the final numbers are confirmed correct in
the database, not just in a log message.

**15 records out of 4,537** had neither a client name nor a website address
to identify who they belong to — too little information to safely guess, so
those are sitting unlinked with a note rather than attached to the wrong
client. Not urgent, just flagging that a tiny number exist.

## What is NOT running — be precise about this since it matters

- **Dify: not installed anywhere. Zero.** Later phase (knowledge search).
- **n8n: same — not installed anywhere. Zero.** Later phase (scheduled
  automation).
- **Lark and Freshdesk data are still not synced in** — Laravel was first.

## What's next, in order

1. **Lark renewals sync** (domain/hosting/SSL expiry data) — the next
   concrete build item.
2. Freshdesk ticket sync.
3. A formal, repeatable test of the nine core questions against real data
   (so far checked by hand, question by question — worth automating before
   trusting it more broadly).
4. Dify and n8n get stood up when the plan actually needs them — not before.

## Things only you can do (not a technical blocker, just needs your say-so)

- When you're ready to point this at the *production* Lark base instead of
  the test one you gave me — one-line config change on my end, just needs
  you to say go.
- The hosting-type/project-type number mappings — if your Laravel developer
  can give me the code that defines them, that closes the last open
  data-mapping question.
- Confirm who should be able to log in (right now: anyone with a
  `@verzdesign.com` email — say if it should be narrower).
