# Case study draft: MIRA at Verz Design

*Draft of 10 December 2026. Every figure in sections 2 and 3 was measured from the
live database on that date (aggregates only, no question text). Section 4 is a
model with stated assumptions, and section 5 lists what cannot be claimed yet.*

## 1. The problem

A Verz support person answering "when does this client's hosting expire, and how
many service hours are left?" had to look in up to four places: the Laravel
maintenance records, the Lark renewals Base, Freshdesk tickets and the SOPs in
the Lark wiki. The same client appears under different names in each. Answers
depended on who happened to remember where to look.

## 2. What was built

MIRA is an assistant inside Lark (and a web page) that staff ask in plain
language. Behind it sits one database that joins the four sources:

| Joined together | Size on 10 Dec 2026 |
|---|---|
| Clients | 3,527 |
| Websites and domains | 3,654 |
| Renewal lines (domain, hosting, SSL) | 6,301 |
| Freshdesk tickets | 35,108 |
| Staff directory (synced nightly from Lark) | 126 people |

Syncs run every night without anyone starting them. Access is checked per person,
so commercial values are hidden from roles that should not see them.

## 3. Measured results

### Answer speed (staff asking MIRA)

| Month | Questions from staff | Median wait | Slowest 1 in 10 |
|---|---|---|---|
| Aug 2026 (first weeks) | 128 | 24.1 s | 58.4 s |
| Sep 2026 | 104 | 8.6 s | 28.9 s |
| Oct 2026 | 29 | 6.5 s | 15.4 s |
| Nov 2026 | 41 | 7.8 s | 12.6 s |

**The median wait fell from 24 seconds to about 8 seconds (3x faster), and the
slow tail from 58 seconds to 13 seconds.** Over this period the system gained routing of simple
questions to a faster model, caching, and failover when a model is busy. The
speed-up has not been tested against question difficulty, so it is the timing
that is measured and the reason is the likely one.

### Adoption and quality

- 311 questions from staff since 14 Aug 2026, asked by **30 different people**.
- Recent use is steady at roughly 9 questions a week.
- Of 42 answers that someone rated, **31 were thumbs-up (74%)**, 11 thumbs-down.
  Only 42 of 311 were rated, so treat 74% as indicative.

### Cost

- **$0.034 per answer** on average ($10.71 across all 311 staff questions).
- Total AI spend since August is about $98, of which $53 is automated jobs and
  $34 is test runs. Staff questions are the smallest part.

### Speed to clients (Freshdesk tickets handled by people)

Tickets raised by people, not automated notifications. Share of tickets resolved
within 7 days:

| Period | Tickets / month | Resolved within 7 days | Median time to resolve |
|---|---|---|---|
| Mar to Jul 2025 | 316 | 70.7% | 53 h |
| Mar to Jul 2026 (before staff used MIRA) | 499 | 69.4% | 56 h |
| Sep to Nov 2026 (after) | 538 | **80.0%** | **33 h** |

Ticket volume rose 8% and the share closed within a week rose about 10 points.
The share closed within 24 or 48 hours barely moved (48% to 51% within 48 hours).

**Read this carefully.** MIRA helps staff find answers, and it did not close these
tickets. Only about 30 people have used it, at a few questions a week, so it
cannot honestly take credit for the whole change. Use it as "resolution got
faster over the period MIRA was introduced", not "MIRA made it faster".

## 4. Time saved: a model, not a measurement

Nobody timed manual lookups before MIRA, so there is no measured "before". The
table shows hours saved at the current pace (about 470 questions a year) for
three assumed times saved per question. **Replace the assumption with a measured
one (section 5, item 1) before publishing.**

| Minutes saved per question | Hours saved so far (311) | Hours per year (470) |
|---|---|---|
| 5 | 26 | 39 |
| 10 | 52 | 78 |
| 15 | 78 | 118 |

At today's usage the saving is real but modest: between one and three working
weeks of one person a year, depending on the minutes saved. It grows with
adoption, and saying so is more credible than quoting a large number.

## 5. What cannot be claimed yet, and how to get it

1. **Before and after time per lookup.** Have five staff each answer the same
   nine standard questions manually, with a stopwatch, then through MIRA. One
   afternoon gives a measured before and after.
2. **Time to first reply to a client.** This is what clients feel, and the sync
   does not store Freshdesk's first-response time. Adding it is a small change,
   and it would give a true before and after from Freshdesk's own history.
3. **Revenue.** There is no measurement that links MIRA to revenue. The one
   plausible route is renewals: domain, hosting and SSL renewals missed or
   recovered because the expiry list is now surfaced each morning. That needs
   renewal outcomes from the Lark Base compared before and after, which has not
   been done.
4. **Staff time on automation.** The nightly syncs and morning checks replaced
   manual work, but nobody recorded how long that work took.

## 6. Suggested wording for a published version

> Verz Design connected its maintenance records, renewals, support tickets and
> SOPs into one assistant its team asks in Lark. Median answer time fell from 24
> to 8 seconds in three months, 30 staff now use it, and each answer costs about
> 3 cents. Over the same period, support tickets resolved within a week rose from
> 69% to 80%.

Use the last sentence only with the caveat in section 3.

## Notes on the data

- Source: the v2 database (MIRA 2.0). Its history includes questions from 14 Aug
  2026, before the fork. The v1 deployment is untouched here, so any use of the
  first MIRA after 20 Aug is not counted.
- "Questions from staff" excludes automated and test traffic (labelled `human` in
  the ledger).
- Ticket comparison uses all tickets created in the window as the denominator, so
  tickets still open are not hidden. Sep to Nov 2026 is 97.6% resolved.
