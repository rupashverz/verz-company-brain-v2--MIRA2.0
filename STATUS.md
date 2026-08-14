# Where things stand — plain-language status

Last updated: 2026-08-14 (night). This is the quick-read version. For full
technical detail see [`CLAUDE.md`](CLAUDE.md) and [`docs/DATA_SOURCES.md`](docs/DATA_SOURCES.md).

## The one-line version

The foundation is live, has a login screen now, and you can actually ask it
questions and get correct answers back — tested for real, not just deployed.
Real client data still isn't synced in yet (that's next); what's live right
now answers against a small test client only.

## What's actually running right now

- **A real database** (Supabase, Singapore region) — live, correct schema,
  currently holds one test client's data, not yet your real client data.
- **A real website** — https://verz-company-brain.vercel.app — deployed,
  auto-updates on every GitHub push, confirmed working end to end.
- **A login screen.** Only `@verzdesign.com` emails can sign in (magic link,
  no password). Tried to access the app or its data without signing in?
  Confirmed blocked — tested with real requests, not just reading the code.
- **You can ask it questions and get correct answers.** Tested just now with
  real questions against the test client:
  - *"How many man-hours does ABC Pte Ltd have left, and when does their
    domain expire?"* → correctly answered 6 of 10 hours remaining, domain
    expiry date, and it noticed on its own that their SSL cert expires even
    sooner and flagged it — nobody asked about SSL.
  - *"How do we handle Cloudflare cache issues?"* → correctly pulled your
    actual internal troubleshooting steps.
  - Asked about a client that doesn't exist → said so honestly instead of
    making something up.
  This is against test data only right now, but the machinery — asking a
  question, looking up the real record, answering from what it actually
  finds — works.

## What is NOT running — be precise about this since it matters

- **Dify: not installed anywhere. Zero.** Planned for a later phase
  (document/knowledge search), not started.
- **n8n: same — not installed anywhere. Zero.** Planned for automation later
  (scheduled expiry-check emails, syncing data on a schedule), not started.
- **No real client data synced in yet.** The login screen was the blocker for
  this and it's done now — this is the next real piece of work.

## One thing I couldn't safely finish myself

Sign-in emails work, but the link inside them needs two web addresses typed
into your Supabase account's settings (Authentication → URL Configuration) so
it knows where to send people back to after they click. I could only do this
safely through a broader tool that also touches other unrelated project
settings I can't fully verify first, so I'm not doing that blind. It's a
2-minute manual step:
  1. Open your Supabase project → Authentication → URL Configuration
  2. Site URL: `https://verz-company-brain.vercel.app`
  3. Add to Redirect URLs: `https://verz-company-brain.vercel.app/auth/callback`
     and `http://localhost:3000/auth/callback`
Tell me once it's done, or paste a screenshot if anything looks unfamiliar.

## What I just finished

- **Full database export analysis** (from your 42MB Laravel backup) — read
  safely, structure only, no client data exposed. Confirmed everything
  already built matches your real system. Found that your existing renewal
  emails also handle a PDF quote + client e-signature acceptance, more than
  a plain reminder — noted so nothing new collides with it later.
- **Login/security layer** — built and verified live.
- **Wired the AI to actually answer questions**, using your Moonshot key —
  built and verified live with real questions against real (test) data.
- **Found and fixed a real bug along the way**: right after wiring the AI up,
  I noticed the API was quietly serving out-of-date data — a leftover from
  how the website framework caches things by default. Not a data-loss risk,
  but it would have made the AI's answers stale without any error to notice.
  Fixed and confirmed the fix with a live test.

## What's next, in order

1. You do the 2-minute Supabase step above (only genuinely manual item left).
2. **First real data sync**, read-only, from Laravel.
3. Then Lark renewals sync, then Freshdesk tickets.
4. Dify and n8n get stood up when the plan actually needs them — not before.

## Things only you can do (not a technical blocker, just needs your say-so)

- The Supabase URL step above.
- Confirm who should be able to log in (right now: anyone with a
  `@verzdesign.com` email — say if it should be narrower).
- When you're ready to point this at the *production* Lark base instead of
  the test one you gave me — one-line config change on my end, just needs
  you to say go.
- The hosting-type/project-type number mappings — if your Laravel developer
  can give me the code that defines them, that closes the last open
  data-mapping question.
