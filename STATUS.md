# Where things stand — plain-language status

Last updated: 2026-08-17.

Quick-read version. Technical detail is in [`CLAUDE.md`](CLAUDE.md), the
milestone checklist in [`docs/ROADMAP.md`](docs/ROADMAP.md) *(the root `ROADMAP.md` is superseded and its ticks are stale)*, and the rules the sync
follows in [`apps/web/scripts/merge-rules.mjs`](apps/web/scripts/merge-rules.mjs).

---

## Where 17 August ended

**Live today:** MIRA only answers when tagged in a group · she says "🔎 MIRA is on
it..." while working · 1,050 recovered contacts · 179 service lines on the right
client · four client merges applied · "CareCorner" finds Care Corner · one lookup
instead of two · and the test suite now reads real dates instead of guessing.

**Three things I got wrong and corrected**, since you should hear them from me
rather than find them:

- I recommended turning model routing off to save time. Measured: **slower and
  nearly four times dearer.** Reverted within the minute.
- I said merging two lookups would save seven seconds. It saved **none** — 13% of
  the cost, but no time. The step I removed was the cheap one.
- The test suite had been reporting a false failure **for days** while I quoted
  "9 out of 9" as proof it was healthy.

The common thread: I was estimating where I could have measured. Everything above
is now measured, and the tools to measure it are in the repo rather than in my
head.

**What you found, versus what I found.** Every defect fixed today came from you
using MIRA and checking her answers against Lark. None came from my code review.
That is worth knowing about how to spend your time on this — ten minutes of real
questions is finding more than an afternoon of my reading does.

**Waiting on you, four:** R8 (the six questions — still the one thing gating
everything autonomous) · R12 roles · R16 client data in GitHub · R5 droplet
Monday.

**Tomorrow starts with** the fast path: answering "when does X expire" without
involving the AI at all, which is the only route to sub-two-second answers.

---

## Where things stand, 16 August

**Access control is on.** Only people in your Lark directory can use MIRA.
Verified five ways: you, a staff member, a suspended contractor, a stranger, and
a machine caller — each got the right answer. Everyone in Lark syncs in
automatically as Staff, so it is opt-out rather than opt-in.

**Roles now actually restrict something.** I had told you Staff could not see
contract values. That was false — the Money permission existed in the console
and enforced nothing. It does now, and per your instruction service-credit
hours are *not* restricted (operational, everyone needs them) while contract
values and prices are. Project Manager and Digital Marketing roles added, both
with Money.

**MIRA picks its own model.** Simple lookups go to the cheap one, complex
questions to the strong one, automatically. And if a model is busy because
several people are asking at once, it switches to another rather than queueing
or failing.

**What it actually costs**, measured rather than estimated:

| | |
|---|---|
| Simple question | about **half a cent** |
| Complex question | about **4 cents** |

Both are lower than what I told you earlier today, and the reason is worth
knowing: caching was already working and I was not counting it, so every figure
I quoted was roughly a third too high. Corrected.

**Seven admin screens**, all live: Overview, Assistants, People, Roles,
Knowledge, Models, Platform — plus a searchable audit log.

**We can now see how MIRA reached an answer, test a prompt before it goes out,
and find out whether the answers are any good.** These three are what you asked
for when you said *"I don't know what is harnessing but I need you to think and
do."* Here is what each one changes in practice.

*Seeing the path.* Until today, if someone said "MIRA gave me a rubbish answer",
we had the question and the answer and nothing in between — so every diagnosis
meant trying to make it happen again, and a model does not repeat itself
reliably. Now every lookup MIRA makes is recorded: which one, what it searched
for, how many records came back. It found its own first bug within a minute of
going live.

*Testing a prompt before 126 people judge it.* The prompt is the single thing
that changes every answer, it has been editable from the console since
yesterday, and until now a bad edit went straight out with nothing checking it —
nothing crashes when a prompt gets worse, the answers just quietly stop being
useful. There is now a **Test** button on the assistant page that runs the nine
standard questions against a saved version and shows you each result. If the
live prompt is failing or was never tested, the page says so, and puts the last
version that passed back in one click. **It is not a lock** — you can still save
anything you like, on purpose: you are the only administrator, and a system that
refuses to ship until a test passes would lock you out on exactly the day you
most need in.

*Knowing whether the answers are good.* Two ways, and the second needs nobody to
do anything:

- **Ratings.** 👍/👎 under every answer in the web chat. In Lark, just reply
  "wrong" or "thanks" — MIRA reads a one-word reply as feedback on what it just
  told you, and says so, so a misread is visible rather than silent. It is
  careful about this: "wrong" is feedback, "the hosting record is wrong" is a
  question, and it will never mistake the second for the first.
- **Dead ends.** Every question where MIRA searched for a client and found
  nothing is now listed at **Platform → Answer quality**, whether or not anyone
  complained. That is either a client we do not hold, or a search too narrow to
  find one we do — and reading the question usually tells you which.

That page also shows how each lookup is behaving. A lookup that *errors* and a
lookup that *finds nothing* look identical from the answer, and they are
completely different problems.

**What I deliberately did not build:** the approval and rollback machinery for
letting MIRA take actions. Building that before there is any measurement of
whether its *answers* are good would be automating something nobody has checked.
It waits for real ratings, and for your rules (R8).

**A runaway loop cannot run up a bill.** Sixty questions an hour per person, and
a daily spend cap that logs loudly by default rather than switching MIRA off —
whether it should stop instead is your call, and it is one dropdown.

---

## What changed on 16 August

**MIRA can now answer from your actual SOPs.** They already existed — 14
documents in a Lark Wiki nobody had connected, plus the Domain & Hosting price
table. All ingested and ranking correctly, so "how do we handle a renewal
invoice" now returns the Renewal / Invoice SOP rather than a shrug. Re-runnable
any time; a rename in Lark updates the record rather than creating a rival.

**MIRA names the right person when it cannot help.** Every refusal used to end
"ask Rupash". It now routes: maintenance questions to Maria, Poonam or
Akashdeep; maintenance-plan renewals to Jen; domain, hosting, SSL and email
renewals to Janice; Elly for anything high-risk or that the agents cannot
answer. It splits correctly by *what* is renewing — asked about a client
renewing both, it sent hosting to Janice and the plan to Jen in the same answer.

**A dead client site now interrupts the answer.** Asked about a client's
maintenance expiry, MIRA volunteered "the site itself is down". 400 domains are
currently unhealthy and roughly 190 clients are affected.

**Nightly backup, 01:00, straight into GitHub**, with a Lark message to you
either way. 58,605 rows across 41 tables. Tested by running it — it failed the
first time and the fix is in.

**The admin Overview is a dashboard now**, not six row counts. It answers four
questions: is anyone using it, are the answers good, what is it costing, what
needs attention. Same for MIRA's own page.

**Two safety fixes on People.** Nobody can change a super admin any more — they
could before. And Activate/Deactivate works without the nightly sync quietly
undoing it at 2am.

### Later on 16 August — the admin console, and two problems I created and fixed

**Your whole admin list is done.** All seven items. Two of them I did
differently from how you asked, and both are worth a sentence:

- **Models, Roles and Assistants have no pagination.** They hold 2, 9 and 1
  rows. A pager on a two-row table is a control that can never do anything, and
  every one of those is a small tax on reading the screen. Each gets one when it
  grows.
- **There is no CSV import.** Export is there — ten tables, CSV or JSON, and
  every download is recorded so "who took a copy of the client list" has an
  answer. But every table here has rules the database enforces: a website's
  domain is computed from its URL, a super admin's role is refused outright,
  renewal history has to stay one row per contract period. A spreadsheet upload
  either ignores all that and breaks things quietly, or copies the rules and
  drifts from them within a month. What you actually need is already there and
  safer: bulk role assignment, add-a-document, and the sync scripts.

**The dashboards.** `/admin` answers four questions instead of counting rows: is
anyone using it, are the answers any good, what is it costing, what needs
attention. MIRA has her own version. The "needs attention" list should usually
be empty — right now it has one thing on it, the live-site sweep sitting at
"degraded".

**Nobody can change the super admin any more.** They could before, and that is
worth being blunt about: with two super admins, either could quietly move the
other onto a lesser role. Now refused by the database itself, not just the
screen.

**Activate / Deactivate works properly.** The catch was that the nightly Lark
sync owns that field, so switching someone off at 10am would have seen them back
at 2am. A change you make by hand now sticks, and "hand back to sync" undoes it.

### Two problems I created with the split, and fixed

Both were the same mistake in two places: the split moved *some* of a company's
things and left the rest behind.

- **2,968 contacts belonged to the wrong company.** Splitting "ken" into six
  companies copied all of Ken's addresses onto all six, so Toppan Forms held his
  addresses at RECA, Wayward Tours, Dessert Guru and three more. Toyota Tsusho
  held contacts at Vulcan Shield and Eindec. Cleaned up; the split no longer
  does it.
- **77 service lines sat on the wrong client** — Toppan Forms was holding two
  that pointed at Chi Hong Tong's websites.

**Fixing those dissolved most of the merge question — but I read the result too
generously, and found out later the same day.** I had brought you 21 client
pairs to judge. Once the bad data was gone, the merge tool found **8 obvious
merges and nothing left to review**, every one a stray record holding no data at
all, like a client literally named `https://www.2mprecision.com/`. Applied.

"Nothing left to review" was not true. See *The merge tool had gone blind*
below — I had removed the thing it was looking at.

The lesson still stands, and I have written it into the notes: when a judgement
call keeps being hard, check whether the data is lying first. With a second half
now: **when it suddenly gets easy, check whether you deleted the evidence.**

### One thing that was quietly wasting effort every night

The Freshdesk sync was rewriting **15,000 tickets a night without changing
anything in them.** A timestamp was being overwritten by the database on every
write, so every row looked new. Two consequences: nobody could ask when a ticket
last actually changed, and every backup looked like the whole table had been
rewritten.

Fixed and proven by running it twice — first run 14,990 changed, second run
**0 changed, 14,990 skipped.**

### Evening — 179 more service lines, and the merge tool had gone blind

**179 service lines moved to the company they name.** These are the Lark rows
whose "Domain Linked" never matched anything, so they carry a bare company name
and nothing to attach to. I had left them alone because matching a description
to a client name is a judgement call. Then I measured it, and the data answered:
**941 of them already sat on exactly the client their description names.** That
is the rule proving itself before being used. Against that, 179 named one
company and sat on another. Moved. Toppan Forms is now down from nine service
lines to three.

I did **not** touch the other two groups: 92 whose name matches two different
client records, and 1,209 with no exact match. Guessing there is name-based
matching, which is what invented a client called "Ace" out of three unrelated
businesses.

**The merge tool had gone blind, and I did not notice because it went quiet.**
The roadmap said "18 domains held by more than one client". The merge tool said
"0 to review". One of them had to be wrong.

The tool was finding duplicates *indirectly* — by spotting a service line filed
under one client whose website belonged to another. When I fixed those service
lines this morning (correctly — a line and its website disagreeing means one of
your screens is lying), that signal vanished. The tool then reported a clean run
while **fourteen domains sat in your database under two client records each** —
including two rows both called "Almarc Engineering Pte Ltd" and three separate
"Music Alchemist" records.

It now checks the thing itself: same domain, two clients. Plainly what it should
always have done.

**And with it working again, 3 of the 8 it was newly confident about were
wrong.** Each for a different reason, so each got its own rule:

- **PSC Corporation and Hanwell** share a domain *and* a staff email domain —
  which looks conclusive until you know Hanwell Holdings is PSC's parent
  company. A group shares a mail system precisely because it is related but
  separate.
- **Tai Sin and The Maia Concept.** The check that compares company names reads
  them off the records — and Tai Sin's record has no plans, no service lines and
  no tickets, so it had nothing to disagree with and passed by default. An empty
  row is a question, not a confirmation.
- **Terumo Philippines and Terumo Indonesia.** They share the word "Terumo",
  which is exactly what the "do these look like the same company" check looks
  for. Different national entities — the same shape you already ruled on for the
  NUS departments.

All three are now held for you rather than merged. **The four that remained were
applied on 17 August** (R17), every one either an identical name or a person's
name filed where the company should be.

### Why MIRA takes 20-30 seconds, and what would actually fix it

You asked, and it turned out to be measurable rather than a matter of opinion.

**The database is 4% of the wait.** Looking up a client takes half a second;
loading their full record takes one. The other 96% is the AI model thinking, and
it thinks several times per question — once to decide what to look up, again
after seeing the result, again to write the answer.

**I recommended a change and then proved myself wrong, which is the useful
part.** I thought one of those steps (deciding which model to use) was costing
seven seconds for almost no benefit, and suggested switching it off. Ten minutes
of measuring showed the opposite: with it off, answers were **slower and nearly
four times more expensive**. Switched back on within the minute. The estimate had
been arithmetic rather than a measurement, and I had said so at the time — which
is exactly why it was the thing to test first.

**What is genuinely worth doing**, now recorded in the roadmap:

- Combining two lookups into one, so the model asks once instead of twice —
  agreed, and the next thing I will build
- A shortcut for the obvious questions. "When does abc.com expire?" does not
  need an AI to plan anything; it needs a date. Answering those directly would
  take them from 30 seconds to under two
- Looking up the client before the model even starts, when the question plainly
  names one

**And your benchmarking idea is now specified in the roadmap (§2.9).** Every new
model gets timed on the same set of real questions, several times over, and the
console shows speed, cost and *whether it answered correctly* side by side — so
the fallback order is set from evidence. Today is the argument for it: my wrong
speed claim came from comparing two models on different questions, which is not
a comparison at all.

### "CareCorner" now finds Care Corner

You searched the company name without a space and MIRA said it had nothing. It
did — the record is filed under project name "Care Corner" against the contact
Gabriel Yue.

**Spacing, capitals and punctuation no longer decide whether a client exists.**
"CareCorner", "Care Corner", "carecorner" and "Care-Corner" all find the same
client now, and the same applies to every company, contact and former name in
the system.

What made this one slip through is worth a line: half of it was already fixed.
A search typed WITH a space was already being squashed down to match a domain —
so the problem looked handled. It only ever worked in that one direction. Typed
without the space, nothing squashed it, and the search went looking for a
literal "CareCorner" that is stored nowhere. **A fix that works one way round
reads as finished until somebody types it the other way round**, which is why
there are now four tests for this rather than one.

### MIRA now stays out of group conversations she wasn't asked into

You spotted her reacting to Maria's message to Poonam. **There was no check at
all** — MIRA treated every message in an approved group as a question to her,
reacted to it, sent it to the model and paid for it. Maria's list of five ticket
numbers became "the question", partly because MIRA strips out the @-names before
reading the text, so "@Poonam Gaba" had already vanished.

Now she answers in a group only when the tag is actually hers. Matched on her
account id rather than her name, so renaming the app cannot break it and nobody
else called MIRA can trigger her. **Your direct messages are unchanged** — those
are you only, and need no tag.

It also quietly fixed a second one you would have hit soon: the "I'm not set up
to work in this group yet" reply was sitting behind the same missing check, so
adding MIRA to any unapproved group would have had her answer *every* message
with that refusal.

**She now says "🔎 MIRA is on it..." while she works**, instead of the emoji
reaction you saw. Your wording. The reaction was meant to be the quieter option
— it sticks to the message rather than adding a line — but Lark only allows
emoji from its own fixed list, so it came out as a symbol that said nothing
about who reacted or why. In a busy group that is not quieter, just vaguer.

**On your cost question: tokens cannot be reached without three gates.** The
model only runs when MIRA was tagged, *and* the group is approved, *and* the
person asking is on the staff list and inside the rate limit and daily cap.
Every refusal is a fixed sentence — no model writes them, so a stranger cannot
run up a bill by provoking them. And someone without admin who adds MIRA to a
group gets one line before she **leaves the chat**; she does not stay and repeat
herself.

The one thing that is possible: a person in an approved group who is not on the
staff list can tag MIRA repeatedly and collect a refusal each time. No cost, but
noise, and it needs a deliberate tag every time. Say the word and I will make it
answer once per person per hour.

**And I nearly shipped it broken.** My first version refused everything —
including MIRA herself — because of a mismatch in how one Lark response is
shaped. It would have made her silent in every group while looking like a
working fix. I caught it by testing the case the check is meant to *allow*,
after the two "correctly ignored" cases already passed. Those passing is exactly
what made it look finished.

### You found a real one: 1,050 missing contacts

You asked MIRA for the contact at pactrims.org, got one email, and checked it
against Lark. There were two. **You were right, and it was much bigger than one
record.**

The sync read every email address in the cell correctly and then kept only the
first. On top of that, only the first row of each Lark family contributed a
contact at all. **818 renewal rows across 682 clients hold more than one contact
email** — and they are not one person with two addresses. Real examples from your
data: `dickson.teo@` and `albert.wong@aprentalshk.com`; `leowcailing@gmail.com`
and their PA at `pa.engleeho@proinvest.com.sg`. One person of each pair was
invisible — not just in that answer, but to search entirely. Typing
`secretariat@pactrims.org` used to find nothing at all.

**Nothing was ever lost from Lark.** The full list was sitting in our database
the whole time, in a field kept precisely so a value could never be silently
dropped. The loss was between that field and the contact list, so the repair was
a re-run rather than a re-import.

**Contacts went 4,124 → 5,174.** MIRA now answers your original question with
both addresses, and volunteers which one is tied to the domain.

Naming: the first address keeps the person's name from Lark; a second address
gets its name from the address itself, so `secretariat@pactrims.org` shows as
"secretariat". That is deliberate — calling it "Kim Teo" would claim the two
addresses belong to the same person, which for most of these 682 clients is
false.

### And a second one it uncovered, which was mine

Fixing that made the integrity checks fail — 138 renewal lines had drifted onto
the wrong client. I had corrected exactly those that morning, and the evening's
sync put them all back.

The cause is the bundle split you approved: the sync files every line in a Lark
family under one client, and after the split a family can span several. "Yeo
Law" was pulling back Divorce Bureau's lines; HCLI was pulling back SGLN.HCLI's,
which you had specifically asked to keep separate.

The rule now lives inside the sync instead of in a repair script beside it, so
it holds every night rather than until the next run. **A one-off fix the sync
will undo is not a fix** — written into the standing rules.

An unplanned benefit: Laravel and Lark now agree on the client for **100% of
shared domains**, up from 96.4%.

### What I got wrong today, since you should hear it from me

I told you the merge tool's numbers disagreed with the database. They did not —
my own check asked for a column that does not exist, and the database returned
an error I did not read. That same mistake caught me four times in one day, and
twice it turned into me telling you something confidently wrong. It is now
written into the engineering notes as a standing trap.

I also reported "289 questions this week" as adoption. **252 of those were my
own test calls.** Real usage was 37. Corrected on the dashboard, which now
counts people and machines separately.

### What is waiting on you — the whole list, nothing else

**Five items. Nothing I am doing is blocked on any of them** — they are the
decisions and actions only you can take. The full version of each, with the
reasoning, is the R-table at the top of [`ROADMAP.md`](docs/ROADMAP.md).

**Decisions — these need you to think, not to type:**

| | What | Why it matters |
|---|---|---|
| **R8** | The six marked questions in [`MIRA_OPERATING_RULES.md`](docs/MIRA_OPERATING_RULES.md) | **The one that gates everything autonomous.** Your escalation table already answered one of the six; the rest are a sentence each |
| **R12** | What roles should exist, and what each should see | Best done now: the escalation routing has just told us who actually does what, which beats the roles I derived from the source systems |
| **R16** | Whether nightly backups should keep going into GitHub | They now put real client data there — names, emails, phone numbers, contract values. Private repo, so exposure equals the repo's own, but anyone with read access can read every client record. You asked for GitHub backups and this is exactly that; I am flagging it rather than letting you find it. Alternative is a separate repo with its own access list |

**Actions — these are one command or one form each:**

| | What | How long |
|---|---|---|
| **R5** | The DigitalOcean droplet | You said Monday. Unblocks nightly Laravel/Lark syncs, Dify and n8n |
| **R14** | A GitHub token, *only* if you want "back up now" buttons inside the console | Pure convenience — the links out to GitHub work today |

**Closed on 17 August, on your instruction:**

- **R17 — done.** The four merges are applied. Clients 3,547 → 3,543, domains
  held by more than one client 14 → 10, and all 15 integrity checks passing. The
  nine I held back are still held, each with its own reason on record.
- **R15 — closed.** You said ignore it, so nobody is chasing those 19 dead
  domains. They still surface *inside* an answer about one of those clients,
  which is what you asked for back on the 16th — they are just not a task any
  more.


### The number that actually decides this

**Real usage is 37 questions a week, from two people.** The dashboard's first run
said 289; 252 of those were my own test calls. Corrected, and the dashboard now
counts people and machines separately.

Everything above is machinery. The plan's own §10 says the technical build is
half the project, and right now the technical half is a long way ahead of the
other one. Thirty-seven questions a week from two people is the honest number,
and it is the one to watch.

---

## What changed on 15 August (latest)

- **MIRA can check a site as it is right now**, not just as our records
  describe it — whether it loads, and what the actual SSL certificate says.
  It already caught one: our record said pohmeng.com's hosting expired on
  14 August, and the site is live with a certificate good for another 47 days.
- **A nightly sweep now checks all 2,179 domains** the same way. It found a
  real problem — a substantial number of domains recorded as Active no longer
  resolve at all, which means MIRA has been quoting renewal dates for domains
  that do not exist.
- **I am deliberately not giving you an outage count.** The sweep produced a
  scary number three times and it was wrong three times, each caught by
  checking a handful by hand before repeating it. See "Waiting on you" item R9:
  a large share of the "not responding" results are probably one of your
  hosting providers blocking our checks rather than client sites being down.
- **A runaway loop can no longer produce a surprise invoice.** Sixty questions
  an hour per person and MIRA refuses — nobody types that, so tripping it means
  something is retrying. There is also a daily spend cap, which by default
  logs loudly and keeps answering rather than switching MIRA off; whether it
  should stop instead is your call, and it is one dropdown.
- **The audit log is now searchable** by table, person and action, so "who
  changed this and when" is a link you can send rather than a database query.
- **Roles can be renamed and deleted**, with a refusal if anybody is still on
  one — deleting it would otherwise succeed and silently strip every capability
  from everyone on it.

## What changed on 15 August (late)

- **All 126 of your Lark staff are in the Brain**, every one with an email
  address. The blocker turned out to be a *column* on the Permissions page —
  "Data access scope → Configure" — not a page or a setting, which is why
  searching for one never found it.
- **Five people from outside companies were caught.** Your Lark tenant also
  contains 4 people from Dotsquares and 1 from Expericia. The default role can
  read client records, renewals and tickets, so they were imported as
  **suspended** rather than given access. Change that in People if any of them
  should have it.
- **The admin console now has six working screens**: Overview, Assistants,
  People, Roles, Knowledge, Models, Platform.
- **MIRA's prompt and introduction are editable** without a deploy, and every
  version is kept — a bad prompt makes answers quietly worse without anything
  failing, so there is always a way back.
- **You can add SOPs from a form.** Until now that was a database command,
  which is why it never happened. There is also a search tester that runs the
  real ranking, so you can see what MIRA would actually find before relying on
  it.
- **Cost is now measured, not estimated.** Every answer records what it
  consumed. One real question used 12,615 input tokens. Prices still need
  filling in — see "Waiting on you".
- **A second assistant needs no code.** I created TIRA end to end as a test and
  removed it again: no migration, no new files. So when you want TIRA, it is a
  form, not a project.

## What changed on 15 August (evening)

- **Access control is now closed in code.** Three gates, all of which refuse by
  default rather than allow by default: *who* you are (role and per-person
  capabilities), whether you may DM MIRA (you only), and *which group chats*
  MIRA may work in at all.
- **Group chats were the last way around the permission system.** Anyone could
  create a group, add MIRA, invite whoever they liked, and have contract values
  read out. Now: someone without Administration who adds MIRA gets told why and
  MIRA leaves, and every group message re-checks approval. The Maintenance Team
  group was pre-approved so nothing you already use went dark.
- **You can manage this yourself** at `/admin/assistants/mira` — MIRA's groups,
  channels, data sources and tools on one page. Approve or block a group with a
  button.
- **Real-time staff sync is proven working.** When someone joins, is renamed or
  leaves Lark, the Brain updates within seconds. Verified by deliberately
  corrupting a record and watching Lark correct it in 15 seconds — not by
  reading the code and assuming.
- **One thing is still blocking the rest**, and it is not what we thought. See
  "Waiting on you" below: MIRA holds every contacts permission and can still
  only see one person, because in Lark the *permission* and the *range of
  people it applies to* are two separate settings.

## What changed on 15 August (daytime)

- **MIRA went live.** The Lark assistant is named, registered, published and
  fully configured. It acknowledges a question with 👀 within a second, then
  answers 20–40 seconds later.
- **The renewals sync stopped depending on your laptop.** It now runs under
  MIRA's own app credentials instead of a token in your keychain, which is
  what makes it schedulable at all.
- **Dify's knowledge endpoint went live**, so Verz's SOPs stay in Supabase and
  are never copied into Dify.
- **Three n8n workflows were rewritten** — the originals all pointed at tables
  and endpoints that no longer exist.
- **Two live data defects were found and fixed**: renewals looked savable for
  a day after they had lapsed, and man-hours were quoted against a column
  that is empty on 98% of records.
- **MIRA answered its first real questions.** "When is SNM Hosting expiring?"
  came back with Sree Narayana Mission's VPS plan, the linked domain, the
  1 March 2027 expiry, and the fact that it is already marked renewed — in 27
  seconds.
- **DMs are now restricted to you.** Anyone else who messages MIRA privately
  is redirected to a group. Group questions still have no per-person check —
  see "Who can ask MIRA" below.
- **MIRA answers in a thread** in group chats, and acknowledges with 👀 within
  a second so nobody is left wondering whether it heard them.
- **"Who are you?" returns your script**, word for word, rather than a
  paraphrase the model reinvents each time — including the caveats about
  verifying important details.
- **Service credits are now understood properly.** Man-hours *are* service
  credits, and MIRA distinguishes the ones a client **paid** for (a Service
  Credits record) from the ones that came **free** inside a maintenance
  package. It reports them separately instead of adding them together.
- **Answers render properly in Lark.** Bold was arriving as literal asterisks
  and tables as walls of pipes, because plain Lark messages don't render
  markdown at all. Fixed at both ends — rich text on the wire, and no tables
  in what MIRA writes.

---

## The one-line version

Your three systems — the maintenance portal (Laravel), the renewals sheet
(Lark), and Freshdesk — are all in the Brain, correctly linked, and now
**verified field-by-field against the original sources**. Ask "tell me
everything about this client before I call them" and you get maintenance
history, renewals and support tickets in one answer.

---

## What's in the system right now

Counted from the live database on 16 August, not carried forward from an
earlier note.

| | Count |
|---|---|
| Clients | 3,547 |
| Websites | 3,595 |
| Maintenance records (Laravel) | 4,538 |
| Domain / hosting / SSL lines (Lark) | 6,214 |
| Support tickets (Freshdesk) | 30,020 |
| Contacts | 5,174 |
| SOPs and price tables (Lark Wiki) | 16 |
| People in the directory | 126 |

Clients went 2,949 → 3,547 because of the bundle split you approved: Laravel
files a person's name against every company they look after, so one record was
holding up to fifteen separate businesses. Those are now separate clients. It is
a larger number describing the same reality more honestly.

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
| Fields that disagree | **0 of 4,538** | **0 of 6,212** |
| Source fields not captured | none | none |

Lark also shows **1,000 lines deleted at source and marked as such** — see
the next section. They are counted separately from "extra records" on
purpose, because they are supposed to be there.

Run any time with `reconcile-laravel.mjs` and `reconcile-lark.mjs`.

---

## Real problems found and fixed

Each of these was live in your data. Most were found because you pushed
back on something rather than because a test caught it.

**Every date was one day early.** 4,464 start dates and 4,450 end dates.
Laravel said 20 Feb, the Brain said 19 Feb. Cause: converting a plain date
through a timezone, and Singapore is UTC+8. **Every expiry date was wrong**,
so renewal reminders would have fired a day early.

**A thousand lines you deleted in Lark were still being treated as live.**
Someone cleared about a thousand long-dead lines out of the renewals Base
between the 17th and the 18th — all expired, none later than 2024, mostly
whole client families. The sync only ever *added* what it found, so it had
no way to notice something had gone: those thousand rows kept their expiry
dates and their statuses and stayed in the renewals view MIRA and the
morning digest read from. All fifteen integrity checks passed the whole
time, because none of them compared the count to anything.

Nothing about it was visible until the run counts were lined up: nineteen
runs in a row wrote exactly 6,211 lines, then the next one wrote 5,211.

They are now marked as deleted at source and kept as history — still on the
client's record, no longer counted as renewals. Nothing was thrown away. If
you ever restore one in Lark, the next sync un-marks it automatically. Two
new checks watch both directions, so this cannot come back quietly.

Worth being straight about the actual damage: because every deleted line had
already expired, nothing was being *chased* wrongly — the morning digest
never listed one. That was luck about which lines got deleted, not the code
working.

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

**"Today" meant today in London, not Singapore.** Found while rendering the
morning renewal digest against your real data: `pohmeng.com` expired on the
14th and the system reported it as expiring *today*. The database computes
"today" in UTC, so for the eight hours between Singapore midnight and 8am —
which is most of the early shift — every "days until expiry" was one too
high, and every "expires today" actually meant "expired yesterday". A
renewal would have looked savable after the date it lapsed.

**Man-hours were quoted against the wrong column.** The same digest showed
"5 hours left out of a total of 0". Laravel has four man-hours columns; the
contracted allowance is `man_hours` (filled on 3,216 of 4,538 records, and
used + remaining adds up to it), while `total_man_hours` is filled on 75 and
is effectively a legacy column. We were showing the empty one as the total.
Now fixed everywhere, so "6 hours left of 10" is a sentence the Brain can
say correctly.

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

**A0. Vercel stopped accepting deploys today — one decision, ~US$20/mo.**

The account hit the free plan's daily deployment limit around 01:50 SGT and
every deploy is refused for 24 hours. **Nothing is broken**: the site is up,
MIRA is answering, and I re-checked it with a real question after the limit
hit. What it means is that nothing *new* ships until the limit clears, and on a
day of active development it will keep happening.

Upgrading to Pro removes it: vercel.com → **verz-ai** → Settings → Billing →
Upgrade. The original plan budgeted for this from Phase 3 — it has now actually
bitten. Your call; the alternative is simply waiting out each 24-hour window.

Two commits are written, tested and waiting on this: the Lark timing fix, and a
search fix described below.

**A. Both one-minute jobs are DONE.** Whitelist mode is live and Moonshot's
prices are in. Kept below for the record.

**~~Previously:~~**

*Turn on whitelist mode.* Everything is done and pre-flight checked; I tried to
set it and the permission guard stopped me, correctly — it changes production.
From `apps/web`:

```
echo "whitelist" | npx vercel env add BRAIN_ACCESS_MODE production --no-sensitive
```

Then push anything to `main` to redeploy. After that, anyone not in your Lark
directory is refused instead of answered. Reversible by removing the variable.

*Set Moonshot's prices* at `/admin/models` — $/Mtok in and out for kimi-k3 and
kimi-k2.6. Token counts are already being recorded; without prices the spend
total says "unpriced" rather than inventing a number.

**B. Review the 113 people on Staff.** Everyone landed on the default role.
Staff can see what Verz does for a client, what is expiring, what they last
raised, how a process works — **and service-credit balances**, which per your
instruction are operational rather than commercial and stay visible to
everyone. What Staff cannot see is contract values and prices. Anyone who needs
those wants Maintenance, Sales, Project Manager or Digital Marketing.
There is now search, filters and bulk assignment, so this is minutes rather
than 113 dropdowns.

**C. Write some SOPs.** `/admin/knowledge` has a form now. This remains the
largest gap in what MIRA can do, and it is writing rather than engineering.

---

**0. MIRA's contacts data range — RESOLVED, kept for the record.**

MIRA has every contacts permission it needs, on a version you already
published and approved. It can still see exactly **one person: you.**

These are two different settings in Lark, and that is the whole trap. The
*permission* says MIRA may read staff records. The *data range* says whose —
and it defaults to the app owner alone. Nothing errors. The nightly staff sync
runs, finds one person, and reports success.

Until it is widened, nobody else can be added to the Brain automatically, so
turning on "only people in the staff list may use MIRA" would lock out
everyone but you.

I queried Lark for the setting's current value: `contacts_scope_type` is empty
— not set to something narrow, but **never configured at all**. So it is
falling through to the default.

Three things worth knowing before you look for it:

- It is the **Developer Console**, not the Admin Console. The Admin Console
  path only applies to apps installed from Lark's store.
- **It only takes effect when you release a version afterwards** — the same
  trap as scopes and events. Set it first, release second. If it was set after
  yesterday's publish, that is why nothing changed.
- The likeliest reason you cannot find "All employees": one of the three
  options is **"same as the app's availability"**, and that may be what an
  unconfigured app uses. If so, widening the **app's availability** to all
  employees — a much more prominent setting, on the release page — fixes the
  contacts range as a side effect.

I also checked whether this could be done for you from the command line so you
did not have to hunt for it: there is no public API for the contacts range on
this tenant (the endpoints return 404), and `lark-cli` only manages slash
commands. This is genuinely one of the few things that has to be done by hand.

Run `npm run lark:doctor` to check it — the sixth line tells you either way.
The staff sync also now reports `degraded` with this exact reason instead of
quietly reporting success.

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

**5b. MIRA — configuration is complete.** `npm run lark:doctor` passes every
configuration check: credentials, published version, event subscription,
all 20 scopes, and Base access as the app. The only outstanding item is that
no real message has been sent through it yet.

---

**6. A server.** This is the new one, and it unblocks the most.

Everything else in this system is serverless — the app is on Vercel, the
database is Supabase, the Freshdesk sync runs on GitHub. Three things
genuinely cannot be, and one of them is more important than it sounds.

Your Laravel MySQL server only accepts connections from IP addresses you've
whitelisted. GitHub's machines get a different address every single run, so
the Laravel sync was refused outright when I tried to schedule it there.
**A fixed IP address is the real thing the server buys.** Dify and n8n
needing somewhere to live is almost a side benefit.

What I need from you: an 8 GB Ubuntu server in Singapore (roughly $25–50 a
month), two DNS records, and your server's IP added to cPanel → Remote
MySQL. Everything that runs on it is already written and committed — one
script installs and configures the lot. Instructions are in
`infra/vps/README.md`.

---

---

## Who can ask MIRA — worth knowing before you tell the team

Three separate gates, all of which **refuse by default** rather than allow by
default. That direction matters: the failure mode is someone being told "ask
Rupash", not someone quietly seeing contract values.

**1. Private messages are yours alone.** Anyone else who DMs MIRA is redirected
to a group. Live and verified.

**2. Group chats must be approved.** This was the real hole — anyone could
create a group, add MIRA, invite whoever they liked, and have client contracts
read out. Now:

- Someone without Administration who adds MIRA is told MIRA needs approval, and
  MIRA leaves the chat.
- Every group message re-checks that the group is approved — because MIRA can
  be added while the system is down, and the Maintenance Team group predates
  all of this.
- A group nobody has decided about is refused. Undecided does not mean yes.

You approve or block groups at `/admin/assistants/mira`. Approving a group MIRA
already left does not put it back — Lark has no way for a bot to add itself.
Approve it, then add MIRA again; the second add sticks.

**3. Which questions a person may ask** is decided by their role — seven
capabilities, editable at `/admin/roles`. Staff, the default, can see what Verz
does for a client, what is expiring, what they last raised and how a process
works. It deliberately cannot see contract values, prices or service-credit
balances; that needs Maintenance or Sales, which is a decision somebody makes
rather than a default nobody reviewed.

**What is not on yet:** the third gate currently runs in "allow all" mode,
because the staff list holds one person — you. Flipping it to "only people in
the staff list" is a one-line change and would today lock out the entire
company. That is what item 0 in "Waiting on you" unblocks.

---

## What I'd do next

*Rewritten 16 August. The previous version of this section said "get the SOPs
in" and "apply the bundle split once you approve it" — both done.*

**The next real move is not more code. It is R8.**

Everything mechanical that could be built without your rules has now been built:
the data is in and verified, access control is on, the console is finished, and
MIRA can be watched, tested and rated. What comes next on the capability ladder —
classifying tickets, investigating a fault, drafting a reply, taking an action —
all needs to know what MIRA is *allowed* to do and what a good answer looks like.
That cannot be inferred from code, and an escalation agent with no escalation
rules is a guess with a confident tone.

Six questions, in [`MIRA_OPERATING_RULES.md`](docs/MIRA_OPERATING_RULES.md), a
sentence each. Your escalation table already answered one of them.

**And it is easier to answer now than it was this morning**, because you have
examples instead of an abstraction: the trace of every question MIRA has
answered, the ratings, and the dead-end list at Platform → Answer quality. "What
counts as a good answer" is a hard question in the abstract and a much easier one
with twenty real answers in front of you.

**In order after that:** R5's server, so the renewal digest and the Laravel and
Lark syncs run on their own instead of when I run them; then Xero, for the "are
they paid up" half of a client picture; then ticket classification, which is the
first rung that needs R8.

**And the thing no roadmap item covers:** 37 questions a week from two people.
Every technical blocker on this page is smaller than that one.

The full plan — every workstream, what blocks what, the admin console screen by
screen, MIRA's capability ladder from answering questions through investigation
and drafting to autonomous handling, and the Web, Sales and Digital Marketing
Brains — is in [`docs/ROADMAP.md`](docs/ROADMAP.md).

**One thing in there is worth pulling out**, because it gates more than anything
technical. The programme plan says the maintenance SOP, the escalation rules,
and "what counts as a good answer" have to come from Verz and cannot be inferred
from code. Everything from ticket classification onwards — drafting, escalation,
the three support tiers, autonomous handling — depends on them. An escalation
agent with no escalation rules is a guess with a confident tone.

**"What counts as a good answer" just got easier to write.** It is a hard
question in the abstract and a much easier one with examples in front of you.
Platform → Answer quality now collects them: the answers people marked
unhelpful, and every question where MIRA searched for a client and found
nothing. Give it a week of real use and that page becomes the first draft of
your answer — a review exercise rather than a blank page.
