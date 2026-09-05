# Operating rules — the five definitions

**Status: IN FORCE. Owner: Rupash Kumar. Signed off 2026-09-05.
Next review: 2027-03-05, or sooner if a department is added.**

R8 asked two things this document could not answer for itself, and both were
answered on 2026-09-05. They are recorded below as decisions 4 and 5 rather
than removed, because a decision that leaves no trace reads later exactly like
a question nobody got to — which is the failure this document already
caught once, in the question that had been answered by construction.

R8 has been the roadmap's single most-blocking item since it was written, and
it is described there as "a document". This is that document — **drafted rather
than asked for**, because almost all of it is already true of the running
system, and writing it down is cheaper than interviewing someone about their
own software.

**Read this as a proposal to correct, not a questionnaire.** Where the system
already behaves a certain way, that behaviour is stated as the rule and the
evidence is named. Where there is a genuine decision nobody has made, it is
marked **OPEN** and left open.

**Three remain, and none of them blocks anything.** Two are measurements
waiting to be taken rather than judgements waiting to be made — whether the
15 documents are the right 15, and whether the two-department assumption holds
— and the third is the regression corpus (R42), which is development time.
**The two that gated R8 were both answered on 2026-09-05 and are recorded
below as decisions 4 and 5**, alongside the one that turned out to have been
answered by construction.

**A COUNT IS NOT PINNED ANYWHERE.** `eval:operating-rules` used to assert
there were exactly four, which meant answering one broke the check and the
check was then "fixed" by editing the number — a test following the
document instead of holding it to anything. What it asserts now is that the
markers are COHERENT: one denominator, numbered 1..n, no gaps. That catches a
decision silently dropped without caring how many there are.

---

## 12.1 — The maintenance SOP

**The SOPs already exist and were never a writing job.** `sync-lark-wiki.mjs`
ingests **15 documents, 127 KB** from the Support Team Knowledge Base: 14 SOPs
plus the Domain & Hosting price table. MIRA answers process questions from
these through `knowledge_search`.

So the rule is not "write an SOP". It is:

- **The Lark Wiki's Support Team Knowledge Base is the SOP of record.** Editing
  a document there changes what MIRA says; nothing is re-typed into this
  repository.
- **A superseded document is marked, never deleted.** "(OLD) Service Level
  Agreement" is filed under its replacement and carries a SUPERSEDED line, so
  it can still be found and cannot be quoted as current policy.
- **Only what was pointed at is ingested.** The same Lark space holds "Work In
  Progress" and a node called "Ignore", and neither is synced.

**OPEN (1 of 6): is the coverage right?** 15 documents is what exists, not
necessarily what is needed. The honest test is not a review of the list — it is
§11.5, the record of what people asked and MIRA could not answer. That record
needs users before it can name a gap, which is why this sits behind Wave 1's
announcement rather than in front of it.

---

## 12.2 — Escalation rules

**Already encoded and live**, in `escalation_routes` (migration 0054), seven
rows, appended to the system prompt at request time so a prompt edit cannot
delete them:

| Topic | Goes to |
|---|---|
| Maintenance questions | Maria, Poonam, Akashdeep — the three Freshdesk agents |
| Maintenance-plan renewals | Jen |
| Domain, hosting, SSL and email renewals | Janice |
| Anything carrying risk | Elly, as supervisor |

Two properties of this that are decisions, not implementation details:

- **It is a table, not a prompt constant.** People change roles, and a
  hardcoded name would make a misdirected escalation a deploy.
- **Topic and reason are separate.** Elly is the route for RISK, not for
  uncertainty. An answer MIRA is merely unsure about goes to the agents like
  any other question — conflating the two would send her everything, which is
  the same as sending her nothing.

**No open decision here.** If the names are wrong they are edited at
`/admin/assistants/mira`, not in this document.

---

## 12.3 — What the AI is and is not allowed to do

**Today the answer is simple and worth stating plainly: MIRA cannot write
anything, anywhere.** Verified in code, not assumed — the Laravel sync issues
only `SELECT` against a SELECT-only database user, the Lark sync only ever
reads, and Freshdesk is read plus a webhook that writes to our own database.

What MIRA may do now:

- Read client records, maintenance plans, service lines, tickets and SOPs,
  subject to the three access gates (who, and which chat).
- Answer in Lark and in the web console.
- Record its own trace, cost and rating.

What MIRA may not do, and the rules that keep it that way:

- **Never write back to a source system.** Not a Lark Base row, not a Laravel
  maintenance record, not a ticket's own fields. This is the one architectural
  rule the programme has held from day one.
- **Never send anything to a client.** Every outward-facing draft the roadmap
  anticipates (§6.7, §7.3) is a private note or an internal draft, and §7.7
  states the rule: nothing reaches a client without a human pressing send.
- **Never take an action.** §6.10 is the framework that would allow one, and it
  is deliberately unbuilt. `docs/PERMISSIONS.md` already tiers actions
  low/medium/high, with medium and high always requiring human approval
  regardless of the AI's confidence.

**OPEN (2 of 6): does that stay true?** The programme plan anticipates two
additive writes later — a Lark reply (built) and an AI-drafted private note on
a Freshdesk ticket, human-approved, never client-visible. If Verz wants a hard
"never write anything anywhere" rule, phases 5 and 6 need rescoping. That is a
business decision, not a technical constraint, and it has not been made.

---

## 12.4 — What is authoritative when two systems disagree

**This was the one with nothing behind it, and it is now wired.** Before
2026-09-01 the system prompt said dates in tool results were authoritative and
said nothing at all about which SYSTEM wins — so every conflict was resolved by
whatever the model felt like, on every answer, invisibly.

The rule, now in the prompt:

| What | System of record |
|---|---|
| Maintenance plans, man-hours, plan dates, plan type, project manager | **Laravel** |
| Domain, hosting, SSL, CDN and email renewals — dates, status, notes, prices | **The Lark Base** |
| Support tickets, their status and history | **Freshdesk** |
| **Which records belong to one company** | **Ours** |

The last row is easy to miss and matters most. Neither Laravel nor Lark models
client identity — Laravel's `client_name` is frequently a contact person, and
Lark creates its own company rows — so a merge or an alias recorded here
outranks a name in either source. That resolution is the single most valuable
thing this database does that neither source system can.

And the part that is a philosophy rather than a mapping:

> When two sources disagree about the same fact and neither obviously owns it,
> **say they disagree and give both figures with their source.** Never pick one
> silently and never average them.

A confident single number that hides a contradiction is worse than the
contradiction, because nobody goes looking for it. This is the same rule
`computeCost` already follows when one model is registered at two prices, and
the same rule the merge script follows when a candidate is ambiguous.

**Note what is NOT a disagreement.** "The maintenance record ended in March but
hosting renews in November" is two different things, both true, both worth
saying. Flattening that into one status is how a client who still pays for
hosting gets reported as lapsed.

---

## 12.5 — What a good answer looks like

Largely already encoded, across the eval suite, the answer-confidence layer,
the citations layer and the system prompt. Collected here because it was
scattered across five files and one roadmap section.

**A good answer:**

1. **Is grounded in a tool result.** Never guesses a client detail, a date or a
   man-hour figure. If the tools return nothing, it says so plainly rather than
   speculating.
2. **Answers the boundary that was asked, first.** "Expired in 2024 or earlier"
   is checked against that exact boundary, and a "no" never reads like a "yes"
   because adjacent records exist.
3. **Says which kind of hours.** Paid service credits and free package hours are
   the same quantity with different meanings; a balance quoted without saying
   which is a wrong answer that looks right.
4. **Answers "are they still a client" from lifecycle, never from a status
   field.** 58% of clients would read "active" if a status field were trusted.
5. **Names its source when sources could disagree** (§12.4).
6. **Asks rather than picks** when a lookup returns nothing, or several
   plausible matches.
7. **Is short.** Answers already median 296 characters, and that is a feature.

**A good answer is NOT measured by whether anyone pressed a button.** Two of
128 answers have ever been rated. The signal that works from day one is the
dead end — a client search that returned nothing is a failure whether or not
anybody said so — and that is what `/admin/platform/quality` reports.

**OPEN (3 of 6): the regression corpus.** 141 distinct real questions already
sit in `ai_conversations`. Promoting them into a graded corpus (R42, roughly
half a day) converts "the answers seem good" into a number that moves when a
change helps or hurts. Nothing else in Wave 2 can be honestly measured without
it.

---

## The two decisions R8 was waiting on

**ANSWERED (4 of 6) BY DECISION — what must MIRA never discuss at all?**
*(Migrated 2026-09-03 from `MIRA_OPERATING_RULES.md`, now superseded; decided
2026-09-05.)* **There is no topic refusal list. MIRA's own judgement governs
what she declines**, and Rupash chose that knowing the argument against it.

The question was never about leakage. **MIRA holds no salary, HR, employment or
supplier-commercial data at all**, so a refusal list would have governed what
she is willing to SPECULATE on, not what she could reveal. Asked "is Poonam paid
more than Maria" she has no record to quote and reasons from the question
itself, which is the failure mode such a list exists to prevent.

**WHAT ACTUALLY HOLDS THE LINE TODAY IS THE TOOL SURFACE, NOT A POLICY, AND
THAT IS WORTH KNOWING PRECISELY.** `tickets.assigned_agent_id` EXISTS in the
data. **No tool in `lib/brain/tools.ts` exposes it**, so "how many tickets did
Poonam close last month" is unanswerable by construction — not because
anything forbids it, but because nothing surfaces the column. Measured
2026-09-05 rather than assumed.

**So this is a tripwire and not a rule: the day somebody adds ticket analytics
that expose an agent field, per-agent performance becomes answerable, and it
becomes answerable SILENTLY — as a side effect of a reasonable feature
rather than as a decision anybody made.** That is the moment to re-open this,
and it is written down here so that moment is recognisable when it arrives.

Deliberately NOT built: a refusal list, and the logging of refusals that would
have come with it. Both remain available, and the logging is the more
interesting half — what people ask that MIRA declines is a signal about the
team that nothing else in this system collects.

**ANSWERED (5 of 6) BY DECISION — who owns this document.** *(Decided
2026-09-05.)* **Rupash Kumar owns it, and reviews it every six months or
whenever a department is added — whichever comes first. Next review:
2027-03-05.**

These rules govern what MIRA tells 126 people about real clients. Written here
they were engineering artefacts; **an owner and a review date are what turns
them into policy**, and neither could be drafted on his behalf.

The review date is not decoration and it is not enforced by CI either.
`npm run eval:operating-rules` asserts the owner and the date EXIST and parse;
it does not fail when the date passes. A build going red because a policy
review is due is how a job stops being read — the same argument that kept
browser mode off until R39 had a selector. **The reminder goes to a person
instead: `send-sync-report.mjs` carries a line in the 06:30 message once the
review falls due**, which reaches somebody who can act on it rather than a
build log nobody opens.

**ANSWERED (6 of 6) BY CONSTRUCTION — who may correct MIRA.** Asked in the
superseded draft as YOUR CALL 6, with the recommendation *"anyone can flag,
only an administrator can turn a flag into something MIRA repeats — otherwise
one confident colleague becomes a source of truth."* **That is what shipped,
and it was verified on 2026-09-03 rather than recalled:** `/admin/teaching` is
behind `requireAdmin`, `/api/admin/teaching` behind `requireAdminApi`, and
feedback itself is open to any whitelisted person in Lark or the web chat. The
question closed without anyone closing it, which is worth writing down — an
open question answered by construction reads, in a list of open questions,
exactly like one nobody got to.

---

*Drafted 2026-09-01 against the running system. Every "already encoded" claim
above was checked against the live database or the source rather than recalled:
the seven escalation rows were read from `escalation_routes`, the absent
precedence rule was found by grepping the live 5,632-character system prompt,
and the knowledge documents were counted in `knowledge_documents`.*
