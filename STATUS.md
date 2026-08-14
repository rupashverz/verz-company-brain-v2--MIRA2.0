# Where things stand — plain-language status

Last updated: 2026-08-15 (evening).

Quick-read version. Technical detail is in [`CLAUDE.md`](CLAUDE.md), the
milestone checklist in [`ROADMAP.md`](ROADMAP.md), and the rules the sync
follows in [`apps/web/scripts/merge-rules.mjs`](apps/web/scripts/merge-rules.mjs).

---

## The one-line version

Your three systems — the maintenance portal (Laravel), the renewals sheet
(Lark), and Freshdesk — are all in the Brain, correctly linked, and now
**verified field-by-field against the original sources**. Ask "tell me
everything about this client before I call them" and you get maintenance
history, renewals and support tickets in one answer.

---

## What's in the system right now

| | Count |
|---|---|
| Clients | 2,949 |
| Websites | 3,593 |
| Maintenance records (Laravel) | 4,538 |
| Domain / hosting / SSL lines (Lark) | 6,214 |
| Support tickets (Freshdesk) | ~30,000 |
| Contacts | 4,000+ |

**15 automatic integrity checks** run at the end of every sync. All passing.

---

## How we know the data is right

This is the part that changed most recently, and it's the part worth
trusting. Rather than reviewing my own code, I now read each source system
and the Brain **independently** and compare them record by record.

| Check | Laravel | Lark |
|---|---|---|
| Records missing | 0 | 0 |
| Extra records | 0 | 0 |
| Fields that disagree | **0 of 4,538** | **0 of 6,211** |
| Source fields not captured | none | none |

Run any time with `reconcile-laravel.mjs` and `reconcile-lark.mjs`.

---

## Real problems found and fixed

Each of these was live in your data. Most were found because you pushed
back on something rather than because a test caught it.

**Every date was one day early.** 4,464 start dates and 4,450 end dates.
Laravel said 20 Feb, the Brain said 19 Feb. Cause: converting a plain date
through a timezone, and Singapore is UTC+8. **Every expiry date was wrong**,
so renewal reminders would have fired a day early.

**We were syncing a stale copy of your renewals sheet.** The copy shared
every record ID and every field with your production Base, so it looked
identical — but two live renewals still showed 2026 expiry where production
says 2027, and one showed "No Reply" where production says "Renewed". Now
switched to your production Base.

**One person's name was being treated as one client.** "Michelle" is
**ten different email addresses at nine different companies**. Across your
portal, 294 client names cover more than one email — "David" spans 14
people. The sync kept only the *first* email per client, so nine of the ten
Michelles were never recorded. Recovering that added **629 contacts**.

**A client record was a person, not a company.** Laravel's Client Name is
often the contact; the company is in Project Name. 425 client records had
absorbed 1,295 companies between them — "Michelle" alone held 15.

**Thirteen fields from your Lark sheet were being dropped**, including the
entire renewal-reminder trail (R1/R2/R3 Done, 1st/2nd/3rd Remind) and Owner
— the person who chases each renewal. That's exactly what an automatic
expiry sweep must read before chasing something already chased.

**Client records were split in two.** 98.7% of domains present in both
Laravel and Lark had become two separate clients. Fixed, then 161 duplicate
records safely merged.

**Laravel had a field we never read** (`project_manager`, filled on 4,514
rows) and a column pair that could never be filled, which our own docs
described as the key join to Laravel.

---

## Renewal history is safe

You flagged this as the thing that must not break. Verified:

- **4,537 Laravel maintenance rows → 4,537 records, one-for-one.** Nothing
  collapsed.
- **948 client+domain combinations** have multiple years on record.
- Expired and active rows for the same company always stay separate,
  because records are keyed on the portal's own row ID.

Two permanent checks now enforce this, so no future change can quietly
merge years together.

---

## The rules the sync follows

Written down in one place so they can't drift. Every rule exists because
that exact mistake was made here.

**Before merging two client records:**

- **A name alone is never enough.** This is what created a fictional "Ace"
  client out of three unrelated businesses.
- **Different company names mean different clients** — even sharing a
  contact or a domain.
- **A shared domain is the only primary evidence.**
- **No chaining.** Merging A-B, then B-C, then C-D quietly fuses four
  companies.
- **Never fuse two records that both hold data on different domains.**
- **Company vs company needs a second signal**; company vs a person's first
  name is unambiguous.

**When syncing:**

- Never put a calendar date through a timezone conversion.
- Capture unknown source fields rather than dropping them.
- Verify against the source, never against our own mapping.
- A one-to-many relationship never gets "first one wins".

Result: **zero automatic merges remain.** Everything left needs a human.

---

## Waiting on you

**1. The bundle split — the "Michelle" fix.** 292 records holding 885
companies would become 593 separate client records, each with its own
contact taken from its own records. Built and dry-run; **not applied**. This
is the biggest remaining improvement to search accuracy.

**2. Four sister-company cases.** Should these be one client or several?

- `kumonasiaoceania.com` + `id.` + `au.` (Indonesia, Australia)
- `benelux.solis.com` + `swiss.solis.com`
- 10 × `nus.edu.sg` departments
- `hcli.org` + `sgln.hcli.org`

**3. Two possible merges I stopped on.** Is "Dr. Mortgage" the same business
as "OneStop Professional Consultancy"? Is "Emporio Team" the same as
"MultiNine Corporation Pte Ltd"? They share a domain but are both companies.

**4. 36 merge groups + ~127 leftover records** flagged for review, each with
the reason recorded.

**5. Lark real-time push.** Endpoint built, deployed and tested; you
couldn't find Automations in the Lark UI. Possibly a plan limitation — not
a blocker, since scheduled sync covers it.

---

## What I'd do next

**Scheduled syncing.** Everything runs manually today. Renewal dates are
the whole point of this system and they go stale silently. This is the
single highest-value next step, and it doesn't need anything from you.

Then, in order: apply the bundle split once you approve it; stand up the
knowledge base so the AI can answer "how do we handle X"; then Xero for the
"are they paid up" half of a client picture.
