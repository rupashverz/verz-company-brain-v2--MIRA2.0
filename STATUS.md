# Where things stand — plain-language status

Last updated: 2026-08-14 (evening). This is the quick-read version. For full
technical detail see [`CLAUDE.md`](CLAUDE.md) and [`docs/DATA_SOURCES.md`](docs/DATA_SOURCES.md).

## The one-line version

The foundation (Company Brain) is live in the cloud and working end to end.
The Maintenance Brain — the actual Q&A tool your team will use — is not built
yet. Nothing is talking to your real Laravel/Freshdesk/Lark data yet, on
purpose: the login/security layer has to go in first.

## What's actually running right now

- **A real database** (Supabase, Singapore region) — live, holding the
  corrected schema, currently empty of real client data.
- **A real website** — https://verz-company-brain.vercel.app — deployed,
  working, and it auto-updates itself every time code is pushed to GitHub
  (tested with a real commit, confirmed live, not just "should work").
- **A real AI connection** — your Moonshot/Kimi API key is wired in and
  working, but it's not yet connected to the part of the app that would let
  someone ask it a question. That's the next piece of actual feature work.
- **Read access to your Lark renewals base** — confirmed working, using your
  personal login. The app's own "robot" identity (what it'll use once
  deployed for real) hasn't been proven yet — different thing, not done.

## What is NOT running — be precise about this since it matters

- **Dify: not installed anywhere. Zero.** No server, no account set up for
  this project, nothing. It's planned for a later phase (knowledge base /
  document search), not started.
- **n8n: same — not installed anywhere. Zero.** Planned for automation later
  (the morning expiry-check emails, syncing data on a schedule), not started.
- **No login screen on the app yet.** Right now, if this were pointed at real
  client data, anyone with the link could see it. This is why real data
  hasn't been connected yet — it's the next thing being built, deliberately
  before any data sync.
- **Nobody can ask the Brain a question yet.** The "ask" feature exists as a
  page but isn't wired to the AI yet.

## What I just finished: reading your full database export

You gave me the complete backup of your Laravel maintenance portal
(42MB SQL file). I read through all 33 tables in it — safely, meaning I only
looked at the structure (table/column names), not the actual client data,
because that file has real client passwords sitting in plain text in one of
the log tables. That file stays on your machine only; it's not going into
GitHub or anywhere else.

What that confirmed:

- Everything already built matches your real system. No surprises, no schema
  rewrites needed.
- **You have two separate systems already emailing clients about renewals** —
  one inside Laravel (which turns out to also handle a PDF quote + client
  e-signature acceptance, more than I'd realized), one inside the Lark
  sheet/base. Before any AI automation touches renewals, both of these need
  to be understood so a new system doesn't start double-emailing clients or
  stepping on an acceptance flow that already works.
- A couple of dropdown fields (hosting type, project type, and two similar
  ones on the email template rules) store plain numbers with no label
  anywhere in the database — only your Laravel developer's code has the
  mapping. Not a blocker, just noted so nobody guesses at what "3" means.

## What's next, in order

1. **Login/security layer on the app** — the current blocker. Nothing with
   real client data should sync in before this exists.
2. **Wire the AI to the "ask" page** — the API key already works, this is
   plumbing, not research.
3. **First real data sync**, read-only, from Laravel — once #1 is done.
4. Then Lark renewals sync, then Freshdesk tickets.
5. Dify and n8n get stood up when the plan actually needs them (knowledge
   search and scheduled automation) — not before, so nothing sits idle
   costing money or attention before it's used.

## Things only you can do (not a technical blocker, just needs your say-so)

- Confirm who should be able to log in once the login screen exists (all
  staff? specific roles?).
- When you're ready to point this at the *production* Lark base instead of
  the test one you gave me — it's a one-line config change on my end, just
  needs you to say go.
- The hosting-type/project-type number mappings — if your Laravel developer
  can give me the code that defines them, that closes the last open
  data-mapping question.
