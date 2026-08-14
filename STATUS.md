# Where things stand — plain-language status

Last updated: 2026-08-15 (early morning). This is the quick-read version.
For full technical detail see [`CLAUDE.md`](CLAUDE.md) and
[`docs/DATA_SOURCES.md`](docs/DATA_SOURCES.md). For the full checklist across
all four Brains (not just Maintenance) see [`ROADMAP.md`](ROADMAP.md).

## The one-line version

Both your Laravel client data and your Lark renewals data are in the system
now, correctly linked to each other where they overlap — and you can ask a
real "tell me everything about this client" question and get an answer that
draws on both systems at once, which is the actual point of this whole
project.

## What's actually running right now

- **A real database** holding real data from two systems: 4,096 clients,
  3,581 websites, 4,538 maintenance records (from Laravel), 6,214
  domain/hosting/SSL/CDN records (from Lark). Both synced read-only —
  nothing on either source system was touched or changed.
- **The two systems link up automatically where the same client appears in
  both** — matched by domain name. Just tested this on a real client with
  history in both systems: asked "give me everything about this client
  before I contact them," and it correctly combined 7 maintenance records
  from Laravel with 5 renewal records from Lark into one answer, and on its
  own noticed the client had actually left (several records were marked
  "moved out") — reframing the answer as "here's what a win-back
  conversation would look like" instead of just listing stale data. That's
  the client-360 view this whole project is meant to deliver.
- **A real website**, login required, working end to end.

## Worth flagging: the "test" Lark base has 6,211 real-looking records

You called it a test base that'll be replaced later, but it's not small or
obviously fake — real client emails, phone numbers, addresses. I checked
with you before importing all of it rather than assuming. You confirmed it's
fine to treat as current data for now. **Still on my to-do list**: swap to
the actual production base once you're ready to point me at it — a one-line
change on my end, not a rebuild.

## Mistakes I made and fixed along the way (being upfront, not burying this)

Both sync scripts hit real bugs before working cleanly. None of them lost or
corrupted data — everything was caught, explained to you, and fixed within
the same session, and the final numbers are confirmed correct directly in
the database, not just trusted from a log message.

- **Laravel sync**: a tool I was using silently only checked the first
  1,000 existing records when deciding what was "already synced," so a
  second run didn't recognize ~961 clients that already existed and made
  second copies. Caught before calling it done, deleted the duplicates with
  your go-ahead, fixed the actual cause, verified by running it three times
  with zero duplicates on the second and third runs.
- **Lark sync**: caught a bug in review, before running anything — a step
  that resolves "which client does this record belong to" was reading the
  wrong field in one case, which would have either failed loudly or linked
  a record to the wrong client. Fixed before the real run, not after.

**15 Laravel records and 20 Lark records** had too little information to
safely identify who they belong to (no name, no domain, or a broken
reference to a record that doesn't exist) — sitting unlinked with a note
rather than guessed at. Small numbers, not urgent.

## What is NOT running — be precise about this since it matters

- **Dify: not installed anywhere. Zero.** Later phase (knowledge search).
- **n8n: same — not installed anywhere. Zero.** Later phase (scheduled
  automation) — see below, this is also why syncing is still manual.
- **Freshdesk tickets are still not synced in** — Laravel and Lark were
  first.

## Syncing is manual right now, on purpose, for now

Re-running either sync means asking me to do it — nothing runs on a
schedule yet. You chose this deliberately while the data and the AI answers
are still being checked by hand, over paying for automation this early. Your
own words, which I've saved: "we will need the proper sync maybe using n8n
etc as it can't be manual" — noted as the real answer once n8n is actually
built, not forgotten.

## What's next, in order

1. Freshdesk ticket sync — the next concrete build item.
2. A formal, repeatable test of the nine core questions against real data
   (so far checked by hand, question by question — worth automating before
   trusting it more broadly).
3. Dify and n8n get stood up when the plan actually needs them — including
   turning the syncs above from manual into scheduled.

## Things only you can do (not a technical blocker, just needs your say-so)

- Point me at the *production* Lark base when you're ready.
- The hosting-type/project-type number mappings — if your Laravel developer
  can give me the code that defines them, that closes the last open
  data-mapping question.
- Confirm who should be able to log in (right now: anyone with a
  `@verzdesign.com` email — say if it should be narrower).
