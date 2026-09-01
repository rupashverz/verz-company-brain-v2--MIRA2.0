# Announcing MIRA — draft for Rupash to send

**Roadmap §11.4. Draft only: I do not send messages to colleagues.**

The gate on this item was whitelist mode going live. **That happened on
2026-08-15.** Measured on 2026-09-01, sixteen days later: 4 distinct people
have ever asked MIRA anything, 128 questions in total, against 126 whitelisted
staff. Everything downstream — the learning loop, the quality signal, knowing
whether the SOP coverage is right — assumes a stream of real questions that
does not exist yet.

---

## The message

Short on purpose. A long announcement gets skimmed, and the only thing that
needs to survive is *what to type and where*.

> **MIRA is live — ask her about any client.**
>
> MIRA is our maintenance assistant in Lark. She can already answer, from real
> records, in a few seconds:
>
> • "When does verzdesign.com's hosting expire?"
> • "How many service credits does Terumo have left?"
> • "Is Care Corner still a client?"
> • "Show me everything on file for beautylanguage.com"
> • "What's our process for a site that's been hacked?"
>
> **How to reach her:** message MIRA directly, or @MIRA in a group she's in.
>
> **A few things worth knowing:**
> • She reads real client records — Laravel, the renewals Base and Freshdesk —
>   so treat her answers as you would the systems themselves.
> • She can't change anything. Everything she does is read-only.
> • If she gets something wrong, say so in the chat. That is how she improves —
>   there is no other way for us to find out.
> • If she can't find a client, it isn't on file under that name. Spelling and
>   spacing don't matter; she handles those.
>
> Anything odd, tell me.

---

## Two things to check before sending

Both cheap, and the second decides whether this lands at all.

1. **The 👍/👎 buttons.** Roadmap 6.15.6.11 — one Lark console step is
   outstanding, and until it is taken the buttons render and do nothing.
   Announcing a feedback route that silently discards feedback is worse than
   not mentioning one, so the draft above says "say so in the chat", which
   works today. Add the buttons to the message once that step is done.

2. **Who can actually reach her.** MIRA answers DMs from an allowlist —
   currently you alone — and in groups she has been approved into
   (`assistant_chats`). If this goes to all 126 people as it stands, most of
   them cannot use her, and **an announcement that reaches more people than the
   access rules allow produces a wave of refusals** — a worse first impression
   than silence.

   So either widen the DM policy first (Platform → Settings, `dm_policy`), or
   send the announcement only to the groups MIRA is already approved in. The
   second is the smaller step and makes a good first wave.

## After sending

The Monday adoption review (`weekly-adoption-review.yml`, 09:00 SGT) reports
reach against the target — currently 10 distinct people and 50 questions a
week, both editable at Platform → Settings. It sends whether the news is good
or bad, so the Monday after the announcement will say plainly whether it
worked, without anyone having to remember to look.
