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
> • "How many service credits does Vulcan Shield have left?"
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

1. **The 👍/👎 buttons — CLEARED, not a blocker.** The messages tell people
   to press 👎, and the buttons deliver: MIRA 2.0 subscribes to both
   `card.action.trigger` and the legacy `card.action.trigger_v1`, and 8
   real ratings have landed from Lark, both directions. This item twice said
   the opposite; roadmap 6.15.6.11 carries why the check could not see the
   subscription. Nothing to do before sending.

2. **Who can actually reach her.** MIRA answers DMs from an allowlist —
   currently you alone — and in groups she has been approved into
   (`assistant_chats`). If this goes to all 126 people as it stands, most of
   them cannot use her, and **an announcement that reaches more people than the
   access rules allow produces a wave of refusals** — a worse first impression
   than silence.

   So either widen the DM policy first (Platform → Settings, `dm_policy`), or
   send the announcement only to the groups MIRA is already approved in. The
   second is the smaller step and makes a good first wave.

### Re-checked live, 2026-09-02 — check 2 is still open

Read straight off the `channels` row rather than the console: `mira-lark`
still carries `"dm_policy":"super_admin_only"`, which resolves to Rupash's
open_id alone. **DMs from anyone else are refused today.** The two groups MIRA
has been approved into (`assistant_chats`, both approved 2026-09-01) are
**Maintenance Team** and **[taskforce] company brain** — 5 messages between
them so far.

So the announcement has two possible shapes and they are not interchangeable:

- **Send to the Maintenance Team group as it stands.** Works today, needs no
  console change, and the message must say *@MIRA in this group* rather than
  "message her directly".
- **Set `dm_policy` to `open` first, then announce widely.** `open` is not
  "anyone on the internet": it empties the DM allowlist so the gate falls
  through to `resolveIdentity`, which is the staff whitelist — the 126 active
  people in the Lark directory, with strangers and suspended accounts still
  refused. This is the setting a company-wide launch needs.

Note `allowlist` is **not** the right middle option despite the name — it reads
the hand-maintained `MIRA_DM_ALLOWED_OPEN_IDS` env var, which is the value that
has already gone stale once when the tenant moved to MIRA 2.0.

## After sending

The Monday adoption review (`weekly-adoption-review.yml`, 09:00 SGT) reports
reach against the target — currently 10 distinct people and 50 questions a
week, both editable at Platform → Settings. It sends whether the news is good
or bad, so the Monday after the announcement will say plainly whether it
worked, without anyone having to remember to look.

---

# What the team can ask — the full question guide

Added 2026-09-02. Verified against the live system on that date, not written
from the tool list: 18 read-only tools, 19 SOPs in the knowledge base, 3,490
clients, 3,614 websites, 6,231 service lines, 4,568 maintenance contracts,
5,142 contacts and 30,904 tickets.

**Scoped down to eight categories on Rupash's instruction, same day.** Four
were cut from the launch: SSL/Cloudflare, live site checks, whole-book
questions ("what's expiring across all clients"), and the "how do we handle X"
SOP lookups. **MIRA still answers all four** — `get_ssl`, `get_cdn`,
`live_site_check`, `expiring_services`, `expiring_maintenance`,
`portfolio_summary` and `knowledge_search` are untouched. They are
simply not advertised in the first wave, so what launches is the per-client
record lookup and nothing else. The cut sections stay in git rather than being
rewritten, so a second wave is an edit and not a re-derivation.

**Why variations and not one example per topic.** The four people who have used
MIRA so far ask her the way they would query a form — one exact phrasing, and
if it misses they stop. Every category below gives several shapes of the same
question on purpose: the point being taught is *"ask it however you'd ask a
colleague"*, and one example per topic teaches the opposite.

## 1. Find the client at all

The one to lead with, because it is the failure most likely to end someone's
first attempt. Only 21% of client records are named after their own website,
and many are named after a contact person.

- "Do we have a client called Tan Wei Auto?"
- "Who owns beautylanguage.com?"
- "Is Care Corner still a client?"
- "Find the client for tanweiauto.com.sg"
- "Which clients have a contact called Michelle?"

## 2. Everything on one client, before you call them

- "Everything on file for beautylanguage.com"
- "Give me the full picture on Vulcan Shield before I call them"
- "What does Tan Wei Auto have with us, with every expiry and note?"
- "Summarise Ucommune — domain, hosting, maintenance, contacts, open tickets"

## 3. Domains

- "When does verzdesign.com's domain expire?"
- "Who is the registrar for Tan Wei Auto's domain?"
- "Which domains expire in the next 30 days?"
- "Any domains already expired that we haven't renewed?"
- "Is there a renewal note on Ucommune's domain?"

## 4. Hosting

- "What hosting plan is Tan Wei Auto on?"
- "When does their hosting expire?"
- "Which hosting lines expire in the next 60 days?"
- "Who provides the hosting for beautylanguage.com?"

## 5. Maintenance contracts

- "Is Tan Wei Auto's maintenance still active?"
- "What plan are they on?"
- "When does their maintenance end?"
- "Which maintenance contracts end in the next 30 days?"
- "Have they renewed before, or is this their first term?"

## 6. Service credits (hours)

- "How many hours does Vulcan Shield have left?"
- "Are those hours paid for, or included in the plan?"
- "Which contracts end in 60 days with hours still unused?"
- "Which 5 clients have the most unused paid credits expiring soonest?"
- "Who is about to run out of hours?"

"Paid or free" is the distinction that matters commercially and MIRA always
states it — a balance of bought hours and a balance of bundled hours are not
the same thing.

## 7. Contacts

- "Who is our contact at Tan Wei Auto?"
- "What's the email for their primary contact?"
- "Is there more than one contact on file for them?"

## 8. Tickets

- "What did Tan Wei Auto last raise with us?"
- "Any open tickets for them?"
- "How many tickets have they raised this year?"
- "Show me their domain-related tickets"

**Metadata only.** Subject, status, priority, dates. We do not hold the
conversation bodies, so MIRA can say a ticket existed and never quote what was
said in it. Worth saying in the announcement so nobody reads a gap as a bug.

## 9. How to ask — the four tips worth including

1. **Spelling and spacing don't matter.** "CareCorner" finds Care Corner.
2. **Ask by domain when you're unsure of the client name.** The domain is the
   only identifier that is reliably right.
3. **Follow-ups work in the same thread.** "And their hosting?" after a domain
   answer resolves to the same client.
4. **Wrong answer? Press 👎, then say what the right answer is.** The
   thumbs-down flags it; the correction is what teaches her. **Both halves
   matter and neither is automatic** — see §11.

## 10. What she can't do — say it up front

- **She cannot change anything.** All 18 tools are read-only, and Laravel's
  database user is SELECT-only at the grant level, so it is enforced outside
  our code as well as inside it.
- **No invoices or payments.** Xero is not connected; she says she doesn't know
  rather than inferring "paid" from a live maintenance record.
- **No ticket conversation text**, per §8.
- **If she can't find a client, it isn't on file under that name** — not a
  search failure to work around.
- **Prices and contract values depend on your role.**

## 11. What the 👎 actually does, and what it does not

Added 2026-09-02 on Rupash's instruction to tell people to use the thumbs-down.
Written out because the sentence he asked for, *"hit 👎 and MIRA will self
learn slowly"*, overclaims one half of what happens.

**The buttons work. Retracting an earlier claim in this file that they do
not.** This section first said `card.action.trigger` was unsubscribed and made
the console step a blocker on sending. Both halves were wrong:

- **The subscription was already there**, along with the legacy
  `card.action.trigger_v1`, and the version had been released. Rupash
  disproved it with a screenshot. See roadmap 6.15.6.11, which carries the
  full correction: **Lark lists card callbacks separately from events**, and
  `lark:doctor` reads the `events` array off the published version, so the
  check could never have seen them. Its silence was read as absence.
- **The rating data said so too, and it was misread the same way.** The claim
  "`rating` is null on all 751 conversations" was lifted from a COMMENT in
  `signal-detect.ts`, written before any rating existed, and quoted as
  though it were a measurement. Queried live instead: **8 rated conversations,
  every one from `mira-lark`** — a 👎 on 2026-08-31 and a 👍 on 2026-09-02
  at 06:50. Both directions have reached the database from a real press.

**A 👎 alone still does not teach her, and that part stands.** It is a RATING,
not a correction: it records that an answer was wrong and nothing about what
right looks like. The correction path is deliberately human-gated —
`proposeCorrection()` captures a chat correction as a proposal at
`status: 'queued'` and nothing is applied until a person applies it.
`teaching.ts` states the reason in its own header:

> An automatic write from chat into the corpus MIRA answers from is how one
> annoyed message becomes a permanent false fact.

`persistent_memory` is injected into later answers, so a wrong entry does not
sit inertly in a table, it argues with the records in every answer after it.
The gate is the design, not caution bolted on.

**So the wording sent to staff asks for both halves and claims neither is
automatic:** press 👎 *and* say what the right answer is; corrections are
reviewed and folded back in. Both routes are live today.

---

# Paste-ready, two messages

Lark formatting rules apply (`channels.mira-lark.config.formatting_rules`):
**bold renders, tables and headings do not.** Both messages below are written
inside that constraint, so they can be pasted without editing.

Two messages rather than one, because they do different jobs. The first is the
announcement and must survive being skimmed. The second is the reference and is
meant to be **pinned**, not read once.

## Message 1 — the announcement

Cut to roughly a third of the first draft on Rupash's instruction, 2026-09-02,
then reopened with a who-she-is line in his own words. Two rules it follows:
what has to survive a skim is **what to type, where, and that she is
read-only**; and **no em dashes**, which is Rupash's standing writing
preference and applies to anything going out under his name.

> Hi Team,
>
> **MIRA (Maintenance Intelligence & Records Assistant) is now available.**
>
> MIRA is our maintenance assistant. She reads our real client records (the
> maintenance portal, the renewals Base and Freshdesk) and answers in seconds:
>
> • "When does beautylanguage.com's hosting expire?"
> • "How many hours does Vulcan Shield have left, paid or free?"
> • "Is Care Corner still a client?"
> • "What did they last raise with us?"
>
> **@MIRA in this group** to ask her.
>
> She is read-only, so she cannot change anything anywhere. Not sure of the
> client name? Ask by the domain. Follow-up questions work.
>
> Wrong answer? Press 👎 and tell her the right one in the chat. That is how
> she improves.
>
> Fuller list pinned above.

## Message 2 — pin this one

Rupash's own revision, 2026-09-02: an icon per category, and questions written
as whole sentences. Kept from the previous draft, because cutting them costs
more than the lines they take: **what she can't do** (without it, a refusal
reads as a fault) and the **👎 line** (the only feedback route there is).

> **What you can ask MIRA**
>
> Ask questions naturally in your own words. These are just examples, not fixed
> commands.
>
> **🔎 Find a client**
> • "Who owns beautylanguage.com?"
> • "Is Care Corner still a client?"
>
> **📋 The full picture**
> • "Give me the full picture on Vulcan Shield before I call them"
> • "What does Tan Wei Auto have with us, with every expiry and note?"
>
> **🌐 Domains**
> • "When does their domain expire?"
> • "Which domains are expiring in the next 30 days?"
>
> **🖥️ Hosting**
> • "What hosting plan are they on and when does it expire?"
> • "Who provides their hosting?"
>
> **🛠️ Maintenance**
> • "Is their maintenance still active?"
> • "Which contracts are ending in the next 30 days?"
>
> **⏱️ Service hours**
> • "How many hours do they have left, paid or free?"
> • "Who is about to run out of hours?"
>
> **👤 Contacts**
> • "Who is our contact there?"
> • "What is their email address?"
>
> **🎫 Freshdesk tickets**
> • "What did they last raise with us?"
> • "Are there any open tickets?"
>
> **What she can't do**
> • Change anything. She is read-only in every system.
> • Invoices and payments. Not connected yet, so she will say she does not know.
> • Quote what was said inside a ticket. She has the subject and status, not the conversation.
> • Show contract values unless your role allows it. She will tell you who to ask.
>
> **Tips**
> • Spelling and spacing do not matter. "CareCorner" finds Care Corner.
> • Not sure of the client name? Ask by the domain.
> • Follow-ups work. "And their hosting?" and she knows who you mean.
> • Wrong answer? Press 👎 and say what the right one is. That is how she improves.
