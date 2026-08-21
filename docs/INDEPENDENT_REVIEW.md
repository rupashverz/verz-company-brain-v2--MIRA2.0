# Independent review — 2026-08-21

Commissioned by Rupash: *"analyze the entire thing again as a independent
review and consultant and advise what we can add/remove to improve it
especially to make it world class system for our web design agency."*

Reviewed: `docs/ARCHITECTURE_DECISION.md` (the ADR) and `docs/ROADMAP.md` §16
(47 items, 8 phases, 70–79 working days). Both were written by me, which is
the reason this review starts with measurement rather than reasoning — my own
argument is the least trustworthy input available.

**Everything below is a SELECT against the live v2 database on 2026-08-21.**
No estimates, and where a number was surprising it was interrogated before
being used. Two of the three surprises turned out to mean something other than
what they first looked like, and both are recorded here rather than quietly
dropped.

---

## 1. The finding that reframes the rest

**The single most valuable capability for a web design agency is already built,
already scheduled, and running against 0.2% of the estate.**

`check-live-vs-records.mjs` reads each site's reachability and TLS certificate
and compares it to what we recorded. It exists because MIRA noticed, unprompted,
that our record said `pohmeng.com`'s hosting had expired while the site was
plainly still up on a certificate valid another 47 days. It runs nightly in
`live-site-checks.yml`. It upserts into `site_checks`.

```
site_checks rows                                   4
websites in the database                       3,583
service lines with a dated expiry               2,920
service lines whose domain has ANY check            6
```

The roadmap already knows, and is honest about it — R35: *"The watchlist is
empty, so the nightly check currently does nothing — which is not the same as
everything being healthy."*

**But R35 sits as one of twenty-one open requirements with no priority signal,
and §16's 70–79 days of work does not reference it once.** The plan spends
three months building new capability while the highest-value capability already
built waits on a list nobody has sent.

For an agency, this is not a reporting nicety. The recorded expiry date is
hearsay copied from a Lark Base. The registrar and the certificate are the
facts. When those two disagree and nobody looks, a client's website goes dark
and the first person to notice is the client.

**Recommendation A1 below removes the human blocker entirely rather than asking
for the list again.**

---

## 2. What the measurements say

| Measured | Result | What it means |
|---|---|---|
| Site verification coverage | **4 of 3,583** | built, scheduled, 0.2% covered |
| Service lines carrying a price | **700 of 2,920 (24%)** | renewal revenue is 76% invisible |
| Maintenance plans with a contract value | **261 of 4,544 (6%)** | per-client profitability is unanswerable |
| Plans with any hours logged | **977 of 3,220 (30%)** | service-credit answers rest on absent data |
| Tickets that are machine noise | **4,493 (14.9% of 30,216)** | one domain's uptime alerts, filed as client tickets |
| Tickets with an AI summary | **2 of 30,216** | the column exists and is empty |
| Clients unreachable for renewal | **2 of 400** | **not a problem** — contact data is good |

### 2.1 The renewal pipeline, and why its value is not knowable

```
next 30d   176 lines ·  51 priced · recorded value 17,264
31–60d     169 lines ·  48 priced · recorded value 13,676
61–90d     176 lines ·  60 priced · recorded value 15,946
```

**17,264 is the sum of every price the database holds for that window, and it
covers 51 of 176 lines.** Nothing in the data layer carries the denominator
alongside it, so any caller — a tool result, a digest, a dashboard, an answer —
receives a total with no indication that 71% of the lines behind it are
unpriced. The honest form is *"17,264 across the 51 lines that carry a price;
125 lines have none."*

(What MIRA would actually say was not tested; the defect is in the data layer
that feeds her, which is where it has to be fixed regardless.)

This is the same defect the codebase has already caught four times under
different names — unrated feedback folded into neutral, an empty row
corroborating a merge (CP8), an erroring tool looking like an empty one, a
blinded merge detector reading as a clean run. **A number computed over the
populated subset and presented as the total.** It is in the money path now,
which is the worst place for it.

### 2.2 The 4,506-ticket client is a data defect with a name

The heaviest client by ticket count is **"Nan Nan"** — itself the known
Laravel pattern of a contact person's name standing in for a company.

```
requester domains   uptimerobot.com=4,493 · paccom.com.sg=9 · gocloudeasy.com=2
subject words       paccom=4,502 · monitor=4,493
```

4,493 UptimeRobot monitoring alerts for one domain, filed as ordinary client
tickets. `INFRA_DOMAINS` was built to exclude exactly this and did its job on
the *requester* — these got through on the **subject line**, which contains the
client's domain, so they resolved by the fallback path.

Two consequences, and the second is the expensive one:

- Every "which clients are heaviest" analysis is wrong by 15%.
- **16.E.6 plans to synthesise 30,107 resolved tickets into knowledge.** It
  would ingest 4,493 near-identical "monitor is DOWN" alerts as though they
  were support history.

There is also a signal hiding in it: 4,493 downtime alerts on one domain is an
operational fact about `paccom.com.sg` that nobody is reading.

### 2.3 Zero overburn is real, but it is not good news

The first pass found 0 plans where used hours exceed contracted, which looked
like healthy contract discipline. It is not a cap — only 177 plans sit exactly
at the ceiling, and no balance is negative. The real shape:

```
plans with contracted hours                    3,220
used_man_hours is ZERO                         2,243  (70%)
used + balance reconciles to contracted        2,063  (64%)
```

**Seventy percent of maintenance plans have never recorded an hour used.** So
"no overburn" does not mean work is staying inside contract; it means
consumption is largely untracked. When MIRA reports a service-credit balance
for one of those plans she reports the full contracted allowance, correctly
reading a column that nothing has decremented.

Whether Laravel is not logging it or the sync is not carrying it is not
determinable from this side. **It needs diagnosis, not code.**

### 2.4 The lapsed-renewal queue is smaller than it looks, and real

813 lines sit past their expiry date without being marked deleted. That number
is mostly history — 551 expired during 2025, and all 813 correctly carry status
`Expired`, so the status column is not lying.

The actionable set:

```
expired within the last 90 days                  109
 of those, renew_note mentions a renewal          38
 of those, no renew_note at all                    1
 → neither renewed nor annotated                  70
```

Separately, **143 renew_notes contain "no reply"** — a churn signal already
collected, in plain text, that nothing reads.

---

## 3. The structural critique

**The roadmap optimises the answering machine. The measurements say the inputs
are the constraint.**

Phases 0–F are 70–79 days of making the system faster (A), safer (B),
verifiable (C), more replaceable (D), self-improving (E) and multi-department
(F). Every one of those is defensible on its own terms and I would still argue
for most of it.

But laid against the data: a faster, safer, self-learning system built on 24%
price coverage, 6% contract-value coverage, 30% hours coverage, 0.2%
verification coverage and a ticket corpus that is 15% machine noise **is a
faster, safer, self-learning way to be confidently wrong.**

The ADR has a truth hierarchy with six ranks. Rank 1 is *the primary system of
record*. For expiry dates, the primary system of record is the registrar and
the certificate — and the system reads rank 2, the synced copy, on 99.8% of the
estate while a rank-1 check sits built and idle.

---

## 4. ADD — five items, about 9 days

### A1. Derive the site watchlist instead of waiting for it — ~1 day
**Promote from R35 (a requirement blocked on Rupash) to a Phase A item that
needs nothing from him.** Seed the watchlist from every domain with a
non-deleted service line carrying a future expiry, ordered by contract value
where known. That is roughly 2,900 domains against 4 today.

The blocker was never the capability. It was that the list is manual, and a
manual list of 3,583 domains was never going to be produced. Derive it, and let
Rupash *remove* entries rather than compose the list.

Rate-limit and stage the rollout — 2,900 TLS handshakes and WHOIS lookups a
night is a different job from 4, and the concurrency limit already exists in
the script.

### A2. Coverage travels with every aggregate — ~2 days
No total is reported without the denominator it was computed over. *"17,264
across 51 of 176 lines; 125 unpriced."* Applies to renewal value, contract
value, hours and ticket counts.

This is 2.1's defect, and it is the fifth appearance of the same shape in this
codebase. It belongs in `client_360` and the tool summarisers, not in the
prompt, because a prompt instruction is not an enforcement.

### A3. Classify machine tickets before Phase E ingests them — ~1 day
Mark the 4,493 UptimeRobot alerts as `machine` rather than deleting them, then
exclude that class from ticket analytics and from 16.E.6's corpus. Nothing is
lost, and the alerts become an uptime series about `paccom.com.sg` instead of
noise.

**Do this before 16.E.6, not after.** Re-synthesising a corpus is expensive;
filtering one is not.

### A4. A renewal queue with state, not a digest — ~2 days
The morning digest tells someone what expires. Nothing records whether anyone
acted. 70 lines lapsed in 90 days with no renewal note, and 143 notes say "no
reply".

A renewal is a small workflow — noticed, contacted, replied, renewed or lost —
and the outcome column is what makes 16.E.10's outcome learning possible later.
Without it there is no ground truth to learn from.

### A5. Diagnose the 70% zero-hours gap — ~1 day, investigation not code
Determine whether Laravel records consumption at all for those 2,243 plans, or
whether the sync drops it. Until it is answered, service-credit answers carry a
silent qualifier nobody has stated. If the data genuinely does not exist,
**that is a finding for the business, not a bug to fix** — and MIRA should say
so rather than quoting a full allowance.

---

## 5. REMOVE or DEFER — about 20 days freed

These are arguments against my own plan. Each names what would have to become
true for the work to be justified.

### R1. Phase E: 12 items down to 3 — frees ~15 days
Keep **16.E.1** (signal capture, which must ship immediately and is cheap),
**16.E.6** (ticket synthesis, after A3) and **16.E.7**. Move the other nine
behind a trigger.

*Corrected while applying: this first said "down to 2", gating 16.E.7 with the
rest. That was wrong. 16.E.7 is knowledge audience scoping and says explicitly
that it happens* before *the next ingest — and 16.E.6* is *that ingest. Gating
one while shipping the other recreates the exact ordering error E.7 exists to
prevent.*

The plan asks for `learning_candidates`, clustering, five separated stores, a
human teaching interface, agent versioning, fast and slow loops. All are sound
designs. **They have almost nothing to learn from yet:** 472 questions total,
0 ever rated, 67 a day. Clustering signal at that volume produces clusters of
one.

**Trigger to build the rest:** 16.E.1's captured signal produces 50+ distinct
clusters, or 1,000 questions accumulate. Both are months away at current
volume, and both are honest measures of readiness rather than a date.

### R2. 16.B.6 simulation before action — defer to Phase G, frees ~2 days
Simulation answers *"what would happen if"* before *"do it"*. **The system
takes no actions.** It is read-only by design and CLAUDE.md documents that as
a deliberate architectural property.

Building a simulator with nothing to simulate is precisely what §13's own
discipline forbids: *"a capability column ships in the same commit as the code
that refuses a request because of it."* **Trigger:** the first ACT-tier
operation is specified.

### R3. 16.D.2 MCP server — defer to the Dify trigger, frees ~2 days
MCP exposes the nine tools to any orchestrator. The orchestrators it would
serve — Dify, LangGraph, an IDE — are all themselves deferred to Phase G.

It is a protocol surface with no consumer, which is the same violation as R2
wearing better clothes. The tools do not become harder to expose later; the
work is the same work whenever it happens. **Trigger:** Phase G's Dify trigger
fires, or a second consumer appears.

### R4. Merge 16.B.5 and 16.B.7 — frees ~1 day
Provenance ("value, source, retrieved-at, authority") and citations ("every
factual claim names the record behind it") are one feature described twice at
different depths. Two items means two schemas and two surfaces for one idea.

---

## 6. Net effect

| | Days |
|---|---|
| §16 Phases 0–F as written | 70–79 |
| less R1–R4 | −20 |
| plus A1–A5 | +9 |
| **Revised** | **54–64**, midpoint 59 |

*The 59–68 first published here was arithmetic on the old phase midpoints. The
figure above is recomputed from the phase table as actually applied — Phase 0
at ~7 days, A at 14–16, B at 8–10, C at 4–6, D at 7–9, E at ~5, F at 9–11.*

**The plan gets about two weeks shorter and materially more valuable**, because
the removals are work that cannot pay off yet and the additions are work whose
inputs already exist.

The recommended order changes too. A1 and A3 should land in Phase 0, before
anything else — A1 because it is the highest value-per-day item in the
programme and needs nothing from Rupash once derived, A3 because doing it after
16.E.6 means re-synthesising a corpus.

---

## 7. What is NOT wrong, stated deliberately

An independent review that finds only faults is not independent, it is
adversarial. Four things hold up and should not be reopened:

- **The two-lane split** is correct and the measurement supports it. 93% of
  36.1s is model time at 11–16s per call, and round count is already low at 220
  of 232 conversations using one or two rounds. Phase A remains the right first
  investment.
- **The reasoner as an in-process library** rather than a hosted agent service
  is the decision that keeps a fast path, a cache and streaming possible. It
  was argued twice and survives.
- **Field-level redaction (`stripDeep`)** is genuinely the product. Everything
  else on the stack is replaceable in hours or days; this is not, and the ADR
  is right to call it the moat.
- **Contact data is good.** 398 of 400 clients with something expiring inside
  90 days have an email on file. This was measured expecting a gap and there
  isn't one.

**Phase B should not be cut despite being expensive.** The guardrail is the
only layer in the ADR that is both absent and untested, and MIRA reads ticket
text written by people outside Verz.

---

## 8. Not applied

Sections 4 and 5 are recommendations, not edits. Deferring ten Phase E items
and promoting R35 into the build plan are Rupash's calls, not mine, and the
roadmap is unchanged pending his decision.
