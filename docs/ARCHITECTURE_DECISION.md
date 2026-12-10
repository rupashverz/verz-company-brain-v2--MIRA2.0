# Architecture decision record — the Company Brain

**Status:** proposed · 2026-08-20 · supersedes the Dify assumptions in
`docs/ROADMAP.md` §3.3.3 and reorders §15.

**Design point.** Not today's numbers — the system when all four departments
are live:

| | today, measured | design point |
|---|---|---|
| departments | 1 (Maintenance) | 4 — + Sales, Web, Marketing |
| agents | 1 | 12+ |
| channels | 2 (Lark, web) | 5+ — + Slack, WhatsApp, Telegram |
| questions | 605 total · ~67/day | ~2,500/day · 75k/month |
| structured data | 52 MB · 30k tickets | GB-scale · hundreds of thousands of rows |
| documents | 127 kB · 16 docs | thousands — proposals, contracts, transcripts |
| spend | $5.54 total | $400–1,500/month |

Today's figures appear only where they are evidence about **behaviour** — the
latency split, the repeat rate, the prompt size. Those ratios hold as volume
grows. They are not an argument for building less.

---

## 1. What this system is

A **permission-aware agent over a business database.** Not a document-chat
product.

Onyx, Dust and RAGFlow all inherit permissions from the source file. The
requirement here is different: on one client record, a person may see
`hours_remaining` and not `contract_value`, decided by capability at request
time. No off-the-shelf platform expresses that, and it is what makes the
answers safe to act on.

**Consequence:** own the permission and data layer. Buy everything else.

---

## 2. The measurements everything rests on

```
avg total        31.2s   (median 27.9s, p90 49.9s)
  tool time       2.4s   (6.6%)   the database is not the problem
  model time     33.7s   (93%)
per model call  11–16s            most questions make only 2–3 calls
input per call  3,423 tokens, ~39% cached pooled (16.A.8: 12,857/48% was a
                unit error — a per-question sum of input_tokens ACROSS
                rounds, not a per-call prompt size; 48% matched only a
                recent-slice median)
repeat rate     605 questions, 149 distinct — 4.06x
fast path       static:introduction answers in 1,069ms, no model call
streaming       web SSE (16.A.4) and Lark card patching (16.A.15), both 2026-08-25
```

**That last line said `none anywhere in the provider layer` until 16.A.4.** The
Moonshot adapter now assembles an identical `LlmResponse` from `stream: true`
deltas when — and only when — a caller supplies a token sink, and
`/api/brain/ask` re-delivers them as server-sent events on `stream: true`. The
web chat renders the final generation round as it is written; measured on a
real question, 4.4s of a 39.8s answer stopped being silence.

**Lark reaches the same stream through the same gateway, and the difference is
that a Lark message has to be re-sent to change.** 16.A.15 makes the
acknowledgement an interactive card and patches it, via
`PATCH /open-apis/im/v1/messages/:message_id` — capped at **5 QPS on a single
message**, which is the constraint that shapes the design because one answer is
one card. The throttle runs at 1 patch/second, a fifth of that: a real 478-delta
answer cost **14 patches**, and a 75-delta one cost 3. It falls back completely —
no card, a refused patch or a dead stream all end in the text reply this repo
shipped for a year — and `stream_to_card` on the `mira-lark` row turns it off
with no deploy. CardKit, whose streaming surface would give client-side
typewriter pacing, needs `cardkit:card:write`, which the released app version
does not hold.

Round count is already low — 354 of 361 conversations use 1 or 2 tool rounds
(re-measured 2026-08-23; it was 220 of 232, and the share rose from 95% to 98%).
"Shorten the loop" is the wrong fix. **Each individual call is slow**, split
between processing a 3,423-token prompt (16.A.8 correction — see §2) and generating ~500 tokens.

**Coverage of the inputs, measured 2026-08-21.** The figures above are about
how the system answers. These are about what it answers *from*, and they were
not in the first draft of this document:

```
site watchlist             2 of 3,583 websites    DELIBERATE — his 2026-08-18 decision
service lines priced   700 of 2,920  (24%)        renewal revenue 76% invisible
contract values        261 of 4,544  (6%)         per-client profitability unanswerable
hours logged           977 of 3,220  (30%)        service-credit answers rest on absent data
machine tickets     12,230 of 30,244 (40.4%)      ELEVEN automated shapes across 78 clients
ticket AI summaries      2 of 30,216              the column exists and is empty
contactable clients    398 of 400    (99.5%)      NOT a problem — measured expecting a gap
```

**These bind before latency does.** A faster, safer, self-learning system built
on 24% price coverage is a faster, safer, self-learning way to be confidently
wrong. Tracked as ROADMAP 16.0.6, 16.0.7, 16.0.8, 16.A.9 and 16.A.10.

---

## 3. Three lanes — the central decision

**Revised 2026-08-23 from two lanes to three, on an external review.** The
third lane was always in the design and never in the diagram: a request that
needs **no model at all**. `16.A.5` (answer cache) and `16.A.6` (fast-path
router) build it, and one question shape is already answered in **1,069ms with
no model call**. Naming it as a lane is the point — a lane is something the
router chooses and something we measure; an optimisation is something a
refactor removes.

| Lane | Share | What it is | Budget |
|---|---|---|---|
| **Fast** | 14.1% of human traffic | cache hit, or a question shape a rule answers. No model. | < 1.5s |
| **Answer** | ~95% today | the reasoner loop over tools | first token 2–3s |
| **Task** | ~5% | queued work, async, completion ping | minutes are fine |

**The share column is no longer empty — `16.A.11` (migration 0148) made the
lane a field on `ai_conversations`, decided at the same points `ask/route.ts`
already decides `model_used`, never inferred afterwards.** Measured
2026-08-25 (`node scripts/lane-split-measure.mjs`, 975 conversations, BEFORE
16.A.6's own migration 0149 had shipped): the Fast lane is **14.1% of human
traffic (9 of 64)**, entirely from the identity fast path (`isIdentityQuestion`,
no model call) — the answer cache (16.A.5) has served **zero hits in
production**, because `BRAIN_ANSWER_CACHE` defaults off. **The all-traffic
share is a different, lower number — 4.8% (47 of 975) — because machine and
eval traffic outnumber human traffic 14-to-1 in this table**; quoting that one
as "the fast lane's share" is the exact mistake 16.A.5.2 already found and
corrected once, for the cache specifically. Repeat factor, re-measured the
same day: **6.13x** (975 rows, 159 distinct), up from 4.06x two days earlier
— four in five questions had been asked before on 2026-08-23, and the ratio
has kept rising since.

**16.A.6's rule-based fast path is now built (2026-08-25) — three rules
(domain/hosting/SSL expiry, contact lookup, service-credit hours), each
resolving through the same `executeBrainTool` a live model call would use,
proven safe with 78/78 in `evals/fast-path.mjs`. ITS REAL SHARE IS STILL 0%,
and that is reported plainly rather than assumed away: nobody has yet asked a
real question shaped like one of its three rules since the code shipped, and
0% for that reason is a different fact from "the rules don't work" — see
`lib/brain/fast-path-rules.ts`'s own header for the real counts that justified
which three rules were built (expiry-shaped, 13/40 real distinct human
questions; contact-shaped, 7/40; hours-shaped, 4/40 but always compound with a
money question, so 0/40 in the isolated shape the rule actually answers).
16.A.6.5's own stated 15% floor cannot be evaluated against a share this table
has not yet produced — re-run `node scripts/lane-split-measure.mjs` once real
traffic has had a chance to reach it. One more correction while re-measuring
this: 16.A.6.5 cited "605 questions, 149 distinct, 4.06x repeat" as the
evidence its target would clear — that is the ALL-TRAFFIC figure quoted two
paragraphs up in this very section, not a human-only one, which is the
identical 16.A.5.2 mistake this section already warns against, recreated
inside the item that names the warning.**

**Every lane passes the same gate.** Skipping the model must never mean
skipping the permission check — and there is nothing to save by it, because the
check is **49ms against a 27.9s median answer, 0.15% of the wait** (measured
2026-08-23). The cache key already includes the asker's capability set, so a
redacted answer cannot be served to somebody with different rights.

Not every request is the same kind of thing, and designing one path for both
makes the fast thing pay for the slow thing's machinery.

**Question lane — the counter.** *"When does momentum.asia expire?"* One agent,
2–3 model calls, answered while the person waits. **~95% of traffic.**

**Task lane — the workshop.** *"Check every Q4 renewal, draft outreach for
each, flag unpaid invoices."* Several agents, many steps, runs in the
background with a completion ping. **~5% of traffic**, and minutes are fine.

The router picks the lane. Both reach data through the same Brain API, so
redaction is enforced once regardless of route.

**Why this matters more than it sounds.** Almost every risk in §8 came from
putting an orchestrator in the path of *every* question. The lane split removes
three risks entirely and confines the rest to a lane where slow and expensive
are already expected.

---

## 4. The stack

### 4.0 The whole system, layer by layer (rewritten 2026-08-21)

Rupash, on the first version: *"it doesn't show users, their permissions, and
where are Reasoner, Orchestrator, Router, Models, Model gateway, Tool
protocol/MCP, Observability, Retrieval, Document parsing, Queue, Sync,
Verification and Database."*

He was right. That drawing showed the **request path** and left out eight of
the sixteen layers this document's own §7 table prices. It also began at
CHANNELS, so the people and their permissions were nowhere.

```
PEOPLE          126 staff · roles + per-person grants − denies, deny wins
                managed at /admin/roles and /admin/people · every change audited
                   │
CHANNELS        Lark DM │ Lark group │ Web console │ Slack·WhatsApp·Telegram
the DOOR          MIRA  │ MIRA @-ment│   /admin    │ LangBot · on trigger
                ▸ MIRA IS THE DOOR'S NAME, NOT AN AGENT. Many agents behind it.
                   │
GATEWAY         ① department ② agent ③ data ④ agent→agent ⑤ fields
owned           owned code · LLM Guard 16.B.1 · answer cache 16.A.5 · rate limit
                ALL BEFORE THE MODEL
                   │
ROUTER          channel binding → rules → cheap classifier · 16.F.4
                   ├───────────────────────┐
REASONER        QUESTION LANE ~95%    │  TASK LANE ~5%          ORCHESTRATOR
                Vercel AI SDK         │  Dify — a SERVICE
                a LIBRARY, in-process │  multi-step · async · Phase G
                streaming · 16.A.3    │
                   └───────────┬───────────┘
AGENTS          MAINTENANCE   │ SALES     │ WEB       │ MARKETING
many per dept   7 agents      │ next      │ later     │ later
                records       │ pipeline  │ projects  │ campaigns
                tickets       │ quotes    │ specs     │ content
                renewals      │ proposals │ QA        │ SEO
                hosting·domain│ follow-up │ launches  │ analytics
                SSL·fix       │           │           │
                + ITS OWN wiki · base · docs, private to each
                   │
MODEL GATEWAY   OpenRouter — routing, failover ACROSS PROVIDERS, budgets · 16.D.1
MODELS          Kimi K2.6 / K3 → Claude · GPT · DeepSeek · local Llama
                   │
TOOL PROTOCOL   10 tools in-process → MCP server on trigger · 16.D.2
                   │
CHECK ⑤         REDACTION — stripDeep, field level, any depth
                the last line, and the only one that catches a bug in ①–④
                   │
RETRIEVAL       Postgres full-text + GIN — search_knowledge(), one ranking
                → pgvector + HNSW past ~5 MB → Qdrant if that stops performing
                   │
DATABASE        COMPANY BRAIN — Supabase Postgres. The accepted lock-in.
                SHARED:  clients · websites · contacts · service_lines · tickets
                         access · audit · policy · episodes
                PRIVATE: each department's own wiki, base, docs · 16.B.9
                   ▲
INGESTION       SYNC          │ QUEUE        │ VERIFICATION  │ PARSING
                GH Actions    │ PG + worker  │ deep, curated │ Docling
                19 checks     │ 16.D.5 · VPS │ 2 sites       │ Phase G
                   ▲
SOURCES         Laravel │ Lark Base │ Freshdesk │ Lark Wiki │ Xero
                MySQL   │ renewals  │ tickets   │ SOPs      │ planned 18.1
                ▸ read-only, ONE direction. Nothing is ever written back.

OBSERVABILITY   spans every layer above: tool_calls is the system of record,
                Langfuse is a VIEWER only · 16.D.3
```

**MIRA is a door, not an agent — a correction, not a refinement.** Everything
written in this repo before 2026-08-21 calls MIRA "the assistant", and
CLAUDE.md still says so. That was true when there was one Lark app and one
agent behind it. It stops being true the moment Maintenance holds seven agents
reachable through the same door, and keeping the old wording would make
"which agent answered" unanswerable. **The channel is the door; the agents are
what stands behind it.**

**Four things this drawing is for, and each one has been asked about twice:**

1. **A channel is a door, not an agent.** The Lark app is a way to *reach*
   MIRA. The same MIRA answers in a group, in the console, and later in Slack.
   One agent, many doors — which is why adding WhatsApp is configuration rather
   than a project, and why per-channel identity (16.D.4) is a table and not a
   special case.
2. **Dify sits *above* the reasoner, not instead of it.** It orchestrates
   multi-step work in the task lane. The question lane keeps its own in-process
   reasoner, because a fast path, a cache check and streaming cannot be added
   to a loop running inside somebody else's service. That is §5's whole
   argument, and it is a *placement* decision rather than a rejection.
3. **A Department Brain is not a second database.** It is a set of knowledge,
   tools, capabilities and rules over the *same* Company Brain. That is the
   entire reason a Sales Brain is weeks rather than a rebuild: clients,
   websites, contacts and the access model already exist and are shared. §9 of
   the roadmap holds what each department needs to *know*; Phase F is the
   mechanism.
4. **The arrow from the sources points up, and only up.** Read-only by design,
   verified in code rather than assumed.



```
CHANNELS      Lark (custom adapter) · Slack · WhatsApp · Telegram (LangBot)
              Web · API
                   ▼
GATEWAY       identity → capability → injection guard → cache → fast path
              [OWNED — the security model. Never delegated.]
                   ▼
ROUTER        channel binding → rules → cheap classifier (last resort)
              [OWNED, deterministic. Never a full model call just to pick.]
                   ▼
        ┌──────────┴───────────────────────────────┐
        ▼                                          ▼
  QUESTION LANE                              TASK LANE
  Reasoner: AI SDK loop, in-process          Dify (or LangGraph)
   · streaming                                · multi-agent handoff
   · tools filtered by capability             · async, queued
   · abort-signal deadline                    · completion ping
  target: first token 2–3s                   minutes acceptable
        │                                          │
        └────────────► BRAIN API ◄─────────────────┘
                  [OWNED] token → identity → tool → REDACT
                              ▼
                  direct to provider (owned) → OpenRouter · 16.D.1
                              ▼
                  Postgres — structured · full-text+GIN · pgvector Phase G

CROSS-CUTTING   tool_calls (traces, OWNED) · Langfuse 16.D.3
                golden corpus 16.A.1 · audit log
```

**Channels bind two ways.** Direct-bound where the department is unambiguous
(`@MIRA` → Maintenance) — no routing hop. Router-bound where it isn't
(`@Verz Brain`, web chat). A supervisor hop is a model call at 11–16s, so
resolve deterministically first.

**Schema note, resolved 2026-08-25 (16.F.1, migration 0147):**
`channels.assistant_key` is now nullable — NULL means the door routes rather
than binds. Decided over the `supervisor`-row alternative on a live count of
every reader/writer of that column (8 call sites, all unaffected, none
requiring a functional change) plus a structural conflict the row option
would have hit: `assistants.department_key` has been `NOT NULL` with no
default since 0129, and `departments` holds one row, so a supervisor row
would need an honest department assignment that does not exist yet — 16.F.5's
call, not this decision's to force. No routing channel exists yet; only the
schema's ability to express one does. `docs/ROADMAP.md`'s struck 16.F.1 has
the full count; `probe:channel-resolver` section 8 has the live proof, run
inside a rolled-back transaction since this schema change reaches production
only at the next migration push.

**Mechanism note, resolved 2026-08-25 (16.F.4, `lib/brain/supervisor.ts`):**
the cascade named two paragraphs up — channel binding → rules → cheap
classifier — is now real code, not only this diagram's intent.
`decideSupervisor()` composes with `fanout.ts`'s `isDepartmentReachable`
rather than a second reachability check, and the classifier step reuses
`router.ts`'s cheap-tier resolution and its two extraction rules (content
beats reasoning; last mention wins) rather than a second copy of either.
Channel binding is proven against every real channel today, all three of
which are bound, so it alone resolves every real question in production.
Rules and the classifier are proven only against constructed fixtures — no
routing channel exists yet to test either against for real, the identical
honest limit `fanout.ts` shipped under a wave earlier. **Still not wired into
`/api/brain/ask`**: the route resolves which agent to ask before it resolves
which door the question arrived through, the opposite order this cascade
needs, so wiring step 1 in would mean reordering the route rather than adding
an inert branch beside it. `docs/ROADMAP.md`'s struck 16.F.4 has the full
account; `evals/supervisor.mjs` (41/41) has the proof.

**SUPERSEDED for the AGENT layer, 2026-08-26 (16.F.15/16.F.17/16.F.19/16.F.20)
— the "still not wired" line above is about the DEPARTMENT cascade
(`decideSupervisor`) and remains true of it; it stopped being the whole
picture the moment a layer below it went live.** 16.F.9 split MIRA into
seven real specialists with no way to choose among them — "a door with eight
agents behind it and no rule for picking one is not more routable than a
door with one," in that item's own words. 16.F.15 (`lib/brain/agent-router.ts`)
built the one-altitude-lower decision function this needs: channel binding →
rules (`AGENT_RULES`, a real table this time, not a caller-supplied fixture —
unlike `decideSupervisor()`, seven real agents with real remits exist to
write rules for) → cheap classifier, composed from `decideAgentFromRules` /
`decideAgentFromClassifier` rather than reimplemented. **16.F.17 wired it
in**: `mira-lark` routes for real, door-first, and `mira-api`/`mira-web`
remain bound to `mira`, proven byte-identical rather than promised —
`scripts/probe-live-door-routing.mjs` shows a real SSL-shaped question
resolving to the `ssl` agent live. So "an agent is chosen deterministically,
under one department" is no longer the fixture-only claim it was when this
note was first written; it is production behaviour on the one door watched
first, by design, before deciding whether the other two should follow.

**16.F.19 adds the sibling this note does not otherwise mention: AGENT-level
fan-out, the identical mechanism one altitude down from what §3 already
describes for departments.** `fanOut()`/`planFanout()` were generalized in
place — `departmentKey` became `key`, the hardcoded `isDepartmentReachable`
call became an injected `reachable` check — because reading them found they
were not yet the generic primitive earlier drafts of this document assumed;
zero live callers made that safe. `lib/brain/agent-span-detect.ts` is
`span-detect.ts`'s R1–R4 requirements reused almost unmodified, driven by
`matchAgentRules` instead of a department vocabulary — proven against a real
historical question ("when is snm hosting and maintenance expiring?") that
must NOT span, and a live sweep of real traffic for ones that plausibly
should. Same honest limit as 16.F.16's own department-level version: a
proven, ready primitive, not yet a change to `/api/brain/ask`.

**SUPERSEDED AGAIN, 2026-08-30 (16.F.27) — THE AGENT LAYER IS RETIRED.**
Everything above describes a layer that no longer has a live door. Rupash,
shown that the eight agents held 73-85% identical tool sets: *"Drop the agent
layer entirely — one MIRA, specialisation lives purely in tools ... which means
the channel is MIRA (Door through lark) and MIRA will then look the
specilists."* Migrations 0178 and 0179 bind `mira-lark` back to `mira` and
retire the seven specialists.

The diagnosis: the system specialised on TWO axes at once — `hosting` was an
agent AND `get_hosting` a tool, `domains` an agent AND `get_domains` a tool.
Two taxonomies over the same concepts, neither able to say what it owned, so
the agents accumulated the same tools until they were near-identical. The
`domains` agent held 14 tools including `get_hosting` and `get_ssl`; the
`hosting` agent held 4, and not `get_hosting`.

**What settled it was cost, not taste — 2.15x, measured like-for-like.** The
question *"check SNM domain, hosting and SSL, in general terms"* has run 28
times on this door: **23 fan-outs averaging $0.1349 (47-100s) against 5
single-agent runs averaging $0.0626 (38-52s)** — cheaper and faster.

**An earlier draft of this note said 10.9x, and that was a MIX EFFECT.** It
came from the corpus-wide split — fan-out 26 questions at $0.1252 each,
single-agent 53 at $0.0115. Both figures are true and they are not a
comparison: fan-out only ever fired on complex multi-subject questions, so the
ratio measured the question mix rather than the mechanism. Holding the
question constant is what makes the number mean something.

**None of the mechanism above is deleted, and that is deliberate.**
`agent-router.ts`, the cheap classifier, `assistant_capabilities` (16.G.1),
`agent-span-detect.ts` and `fanOut()` are untouched and still correct; they
simply have no live door. `route.ts` gates fan-out on `!channel.boundAgentKey`
and `door-agent.ts` gates the cascade on the same field, so ONE `UPDATE
channels SET assistant_key = NULL` restores every behaviour described above.
That is why this is a binding rather than a deletion. `evals/one-agent.mjs`
asserts the collapsed state on every gate run.

---

## 5. The reasoner

**What it is:** the loop. Decide which tool → call it → look at the result →
decide again → answer. That is `apps/web/lib/brain/reasoner.ts`,
`MAX_TOOL_ROUNDS = 6`, inside a request-scoped 100-second budget (16.A.13.3 —
this paragraph said 85 seconds, and that number was raised after measurement).

**Decision: adopt the AI SDK (`ai`, Apache-2.0) as the reasoner library.**
**ADOPTED 2026-08-25 (16.A.3), and the shape of the adoption is narrower than
this section originally described — see the Replaced/Kept table below.**

The distinction that governs this choice is **library versus service**:

- A reasoner **as a service** — Dify's agent node — runs the loop in someone
  else's process, over the network. A fast path, a cache check or streaming
  cannot be added to it.
- A reasoner **as a library** runs in ours. We keep every lever and stop
  hand-writing the mechanics.

The earlier "keep our own loop" position was right about Dify and wrong as a
general rule.

**Why the AI SDK over LangGraph, Mastra, CrewAI, Pydantic AI:** this codebase
is TypeScript with Zod already a dependency. Every Python framework means a
second runtime, a second deployment and a network hop — a permanent cost for
one developer. Of the TypeScript options the AI SDK is the most mature, and
**streaming, the single biggest gap, is its core competency.**

**What was actually replaced, corrected against what shipped (16.A.3, 2026-08-25).**
The three left-hand rows this table used to carry were the plan, and two of them
did not survive contact with the redaction boundary:

| Replaced | Kept, and why |
|---|---|
| the two hand-written OpenAI-compatible clients under `lib/brain/llm/` — `toWireMessages`, `parseToolCalls`, the SSE reassembler, usage parsing, HTTP error classification | **the `for (round < MAX_TOOL_ROUNDS)` loop.** A v7 tool given an `execute` function is run *by the SDK*, inside its own loop — and that is exactly where `redactMoney`/`stripDeep` (0046) run and where the capability filter refuses an out-of-scope call. Declaring the tools **without** `execute` makes the SDK stop at the tool call and hand it back, so the loop, the redaction and the filter all stay where every eval since 0046 asserts they are |
| message assembly and tool plumbing | **`WALL_CLOCK_BUDGET_MS`.** Its MECHANISM moved to `abortSignal` on every call; the number and its request-scoped clock (16.A.13.3) carry forward unchanged. The between-rounds check stays as the cheap half — it covers the one shape a provider deadline cannot see, tool execution running long between two calls |
| a streamed-body parser that only ONE of the two adapters could afford to have | **the tools, unrewrapped** (9 when this row was written, 10 since 16.F.20 added `client_tickets`). `jsonSchema()` accepts the raw JSON Schema they already carry, so no Zod rewrite — which matters beyond tidiness, because 16.A.8 measured the tool array as the head of the cached prefix |
| | `SYSTEM_PROMPT`, redaction inside the tools, capability filtering, and the fast path and cache that sit *before* the call |

**Not a hosting dependency.** Despite the name, the AI SDK is a plain npm
package that runs anywhere JavaScript runs. The only genuinely Vercel-specific
code is `waitUntil` from `@vercel/functions`, at **three** call sites in the
Lark webhook — and on an always-on server that need disappears rather than
requiring a replacement.

**Verified, 2026-08-25 — and it was a real blocker, not a formality.** Moonshot
returns `reasoning_content` and `reasoning_tokens` separately and the cost
accounting depends on both. `@ai-sdk/openai` **drops the reasoning TEXT**: it is
an OpenAI-specific package and OpenAI does not send that field. That is the
invisible kind of loss — the token COUNT survives either way, so cost accounting
still looks right, while `lib/brain/router.ts`'s "content beats reasoning, last
mention wins" rule goes dark. `@ai-sdk/openai-compatible` reads
`reasoning_content ?? reasoning` on both the blocking and the streaming path, so
that is the package this adapter uses. Not a preference — a requirement.

**And one the plan did not anticipate, found by probing rather than reading.**
`@ai-sdk/openai-compatible` reads cached input tokens from
`usage.prompt_tokens_details.cached_tokens`, the OpenAI/OpenRouter spelling.
**Moonshot reports them at the top level as `usage.cached_tokens`**, so the
normalised figure comes back ZERO — which is the 0048 defect returning, since
cached input bills at a tenth of the normal rate. `lib/brain/llm/ai-sdk.ts`
reads the vendor's own usage object first and both spellings after it. Confirmed
live post-swap: 82%, 82% and 90% of input tokens served from cache on three real
questions, against a pre-swap median of 45%.

---

## 6. Components — adopt, build, reject

### Adopt (each removes work)

| Component | Choice | Why |
|---|---|---|
| Reasoner library | **AI SDK** (Apache-2.0) | streaming, step control, abort signals, provider abstraction — in TypeScript |
| Model gateway | **OpenRouter** | one API over 100+ providers; caching, failover, per-department budgets — shipped 16.D.1 as a hosted aggregator rather than LiteLLM, so the capability landed with no proxy host to run |
| Observability | **Langfuse** (MIT core) | traces, prompt versions, datasets. 75k/month cannot be eyeballed |
| Guardrail | **LLM Guard** / NeMo | injection + PII at the gateway, before the cache |
| Channel gateway | **LangBot** | normalises Slack/WhatsApp/Telegram. Lark keeps its custom adapter |
| Document parsing | **Docling** | layout-aware parsing when real documents arrive |
| Tool protocol | **MCP** | expose the Brain API's ten tools as an MCP server — any orchestrator consumes them under the same redaction, with no per-consumer integration (§14.1) |
| Vectors | **pgvector + HNSW** | already installed; hybrid with the existing tsvector/pg_trgm |
| Task orchestration | **Dify**, task lane only | visual multi-agent building. **Defer until a department has a real workflow** |

### Build (nobody sells these)

**Gateway** — identity, capability, redaction, guard, cache, fast path.
**Brain API** — the 10 tools, the only path to data, redaction enforced here.
**Router** — deterministic lane and agent selection.
**Golden corpus + shadow runner** — the gate that makes every swap safe.

### Reject

| Rejected | Why |
|---|---|
| Onyx / Dust | file-inherited permissions; cannot express field-level redaction |
| Dify as the *reasoner* | a service, not a library — kills the fast path, cache and streaming |
| CrewAI / AutoGen / Python frameworks | second language and runtime for one developer |
| Self-hosted GPU + vLLM | **conditional, see §12** — justified only by a contractual residency requirement |
| Neo4j | the relational graph already exists in Postgres |
| Qdrant / Milvus | pgvector covers the design point; named escape hatch |
| Airbyte | no Lark connector; syncs already run with 19 integrity checks |
| Kubernetes | ops burden with no operator |

### The rule that keeps it all replaceable

**Vendors are executors, never systems of record.** Prompts in Postgres. Flows
in git. Traces in `tool_calls` with a copy shipped out. Routing config
versioned. The moment data lives only inside a vendor, a build problem has been
traded for a migration — and migrations are worse.

Corollary for embeddings, the most under-appreciated lock-in: embeddings are
model-specific. Source text is truth; the index is a derived cache with a
one-command rebuild.

---

## 7. Replacement cost per layer

| Layer | Today → next | Replace with | Cost | Why that cost |
|---|---|---|---|---|
| **Gateway / Brain API** | owned code | — | **the moat** | never delegated; this is the product |
| Model | Kimi K2.6 / K3 | Claude · GPT · DeepSeek · Llama | **hours** | provider interface; golden corpus gates it |
| Model gateway | direct to provider → **OpenRouter** · 16.D.1 | LiteLLM · Portkey · direct | **hours** | OpenAI-compatible both directions |
| Guardrail | *none* → **LLM Guard** · 16.B.1 | NeMo · Rebuff · Lakera | **hours** | stateless filter at one call site |
| Answer cache | *none* → **own cache** · 16.A.5 | GPTCache · Postgres | **hours** | derived data; a cold cache is the cost |
| Vector index | Postgres full-text + GIN → **pgvector + HNSW** · Phase G | Qdrant · Weaviate · Milvus | **hours** | *only if* rebuildable from source |
| Document parsing | *none* → **Docling** · Phase G | Unstructured · LlamaParse | **hours** | re-parse; source files unchanged |
| Prompt store | Postgres (owned) | — | **hours** | already yours; vendors only read it |
| Tool protocol | in-process, 10 tools → **MCP** · Phase G | bespoke OpenAPI · direct calls | **days** | a standard surface over tools that already exist |
| **Reasoner** | **AI SDK** · 16.A.3, shipped 2026-08-25 | LangGraph.js · Mastra · own loop | **days** | in-process library behind our own interface. The SDK owns the WIRE; the tool loop stays ours, because tools declared without `execute` are not run by it — which is what keeps redaction and capability filtering where they were |
| Observability | owned — `tool_calls` → **+ Langfuse** · 16.D.3 | Phoenix · Helicone · LangSmith | **days** | `tool_calls` stays system of record |
| Channel adapter | Lark custom + web → **LangBot** · Phase G | Botpress · custom | **days** | per-channel identity table absorbs open_id churn |
| Router | owned — rules + cheap classifier | LangGraph supervisor | **days** | routing rules are data, not code |
| Eval harness | owned — 8 suites → **+ golden corpus** · 16.A.1 | Promptfoo · DeepEval · Ragas | **days** | corpus is yours; only the runner changes |
| Async queue | *none* → **Postgres + worker** · 16.D.5 | pgmq · BullMQ · Temporal | **days** | jobs are rows; the consumer is small |
| Sync / ingestion | owned — scripts on GH Actions | n8n · Temporal · Airbyte | **days** | the 19 integrity checks are the contract |
| **Verification** *(added 2026-08-21)* | owned code — nightly deep check over a **curated** watchlist, 2 sites | WHOIS/TLS vendors · uptime services | **hours** | Two scripts: `check-watchlist.mjs` nightly (DNS, NS, A, MX, TLS, forms) and `check-live-vs-records.mjs` on demand, unlimited. **This table listed twenty layers and omitted the one that makes rank 1 of §15's truth hierarchy reachable** |
| App hosting | Vercel | Fly · Railway · Render · Docker | **days** | only `waitUntil` × 3 is Vercel-specific |
| Task orchestrator | *none* → **Dify** · Phase G | LangGraph · CrewAI | **weeks** | only if the YAML DSL is in git; canvas-only is months |
| Auth | Supabase Auth | Clerk · Auth0 · Keycloak | **weeks** | live sessions must migrate |
| **Database** | Supabase Postgres | any Postgres · RDS · Neon | **months** | the one genuine lock-in, accepted |

**Read the first column as: what runs today → what replaces it, and under which
item.** It used to be headed *Using*, and twelve of these rows named the tool
CHOSEN for the layer rather than the one running in it — LiteLLM, LLM Guard, the
AI SDK, MCP, Docling, Dify. The blueprint page mirrored that table beside a
second one that correctly showed those layers empty, and the two disagreed on
seven rows until Rupash read them side by side on 2026-08-21. **A column whose
header makes a claim the cells do not keep is worse than a missing column**: the
reader has no reason to doubt it. The blueprint now renders ONE merged table so
the disagreement has nowhere to live, and the mismatch is caught mechanically by
`npm run architecture:check`.

---

## 8. Risks, and what contains them

The lane split removes most of what the single-stack design carried.

| Risk | Lane | Containment |
|---|---|---|
| Multi-agent multiplies cost and latency — a 4-agent flow is 8–12 model calls | task only | hard max-hop cap; per-department OpenRouter budgets; cost measured *per workflow* |
| Errors compound down a chain — 3 steps at 90% is 73% end to end | task only | verifier step before an answer leaves; citations; corpus tests whole workflows |
| Dify is a hard dependency | **removed** | questions never touch it; Dify down loses the workshop, not the counter |
| Extra network hop per tool call | **removed** | question lane is in-process |
| Prompts drift across two homes | **removed** | prompts stay in Postgres; Dify reads them |
| Token is a new attack surface | task only | single-use, audience-bound, minutes-long TTL, adversarial tests |
| Ops burden on one developer | reduced | Dify deferred until a real workflow exists; managed hosting where available |
| Traces in three stores | reduced | `tool_calls` authoritative, Langfuse aggregates, same retention everywhere |
| Flow-edit rights are workspace-wide | task only | editors are admins; DSL in git makes every change reviewable |

---

## 9. The learning loop

**The loop already exists. A human is the entire middle of it.**

### 9.0 Learning from doing, not from being rated (added 2026-08-21)

Rupash's requirement, and it is broader than anything designed so far:

> *"it is not just about the maintenance ticket, it is for anything that agents
> do — they need to auto-learn to improve. It's like a staff start as a
> fresher, he gets the training, and then slowly when he does the work he
> learns and becomes experienced and expert."*

**This exposes why the loop below is empty, and it is not a volume problem.**
Everything designed so far learns from an ANSWER BEING RATED — which requires a
human to press a button, and 0 of 472 ever were. Learning from **work being
done** produces signal whether or not anyone presses anything. Same insight as
the dead-ends screen: a search returning nothing is a failure whether or not
anybody said so.

| A person becomes expert by | The system's equivalent | State |
|---|---|---|
| **1. Being told** — reads the SOP | `knowledge_documents` | built, 16 docs |
| **2. Watching** — shadows a colleague | replaying past episodes | partial — 16.A.2 |
| **3. Doing** — handles a real case | an **episode**: the work, its steps, its outcome | **done — 16.E.13 (0140), 921 backfilled** |
| **4. Being corrected** — "not like that" | teaching interface + a **mistake register** | **done — 16.E.9 (0141), 16.E.14 (0145, a view over 0140+0141, no new table)** |
| **5. Teaching** — writes it down for the next person | a repeated method **promoted to a named procedure** | **missing — 16.E.15, 16.E.16** |

**`tool_calls` records steps. Nothing records an episode.** A step is "searched
clients, 3 rows, 540ms". An episode is "this job was asked for, here is what was
done, here is how it ended, here is what a human changed". Stage 3 onward is
impossible without that object, and it is the one thing the schema has no home
for.

**Three constraints keep this from teaching the system its own mistakes:**

- **Promotion to a named procedure requires a human approval.** A system that
  promotes its own patterns unsupervised converges on whatever it did most
  often, which is not the same as whatever worked.
- **A mistake is recorded with what SHOULD have happened**, never only that it
  was wrong. A negative example with no correction attached teaches avoidance,
  not skill.
- **A learned procedure never outranks a policy** — §9's existing invariant,
  and it matters more once procedures are generated rather than written.

**The honest limit: stages 3 to 5 need the agent to DO things, and it is
read-only today.** So the fuel arrives with the task lane. What can start
immediately, because questions are already work: episode capture, the teaching
interface, and the mistake register.

---

> **Precondition, added 2026-08-21.** Everything below is sound and almost none
> of it can start yet. **472 questions total, 0 ever rated, ~67 a day** —
> clustering at that volume produces clusters of one. Signal capture ships
> immediately because nothing else can begin without it; the machinery built on
> top of it is **trigger-gated on 50+ distinct clusters or 1,000 questions**,
> not scheduled. Nine of the twelve roadmap items in this phase moved behind
> that trigger. **A learning loop with nothing to learn from is a scheduled
> disappointment.**

Every improvement this system has had followed the same four steps:

| Signal | Diagnosis | Fix | Regression guard |
|---|---|---|---|
| MIRA gave up on "Sree Narayana Mission" | trace showed five failed searches; the client was there under a contact's name | `search_clients` gained de-spaced domain and email-domain matching | eval cases |
| "CareCorner" found nothing, "Care Corner" worked | de-spacing ran one direction only | `searchable_name()` generated columns + pg_trgm | 4 eval cases |
| Answered "Yes" when the truth was "No" | model described a wide search window instead of the boundary asked | new rule in `SYSTEM_PROMPT` | corpus case |

**observe → diagnose → fix → prevent regression.** That is learning. What is
missing is not the loop, it is that Rupash is steps two and three.

So: **automate observation, clustering and candidate generation. Keep promotion
gated.** A system that rewrites its own knowledge unsupervised — when that
knowledge concerns client contracts and money — will drift, and nobody will be
able to say why it believes what it believes.

### 9.1 Explicit feedback is dead here. Design for implicit.

Measured, and it decides the whole design:

```
conversations             472
  explicitly rated          0    (0%)  — nobody has ever pressed a button
  re-asked within 10 min   14          — same person, different wording
  searches returning zero   8
```

A learning loop waiting on thumbs-up/down would learn **nothing**. Ratings stay
as a bonus signal; they are not the mechanism.

**The signals to actually capture, none of which need anyone to press
anything:**

- **Re-ask** — the same person asks again, differently, within a few minutes.
  The strongest available signal that the first answer failed, and 14 already
  sit in the data unused.
- **Dead end** — a search tool returned zero rows. Already surfaced on the
  quality screen.
- **Refusal** — someone was turned away. `access_refusals` (§15.1.6) makes this
  visible on both channels.
- **Abandonment** — a question in a thread that produced no follow-up action.
- **Manual override** — a human went and did the thing by hand afterwards.

### 9.2 Four surfaces, one machinery

Learning is not one thing. Four different things improve, with different risk:

| Surface | What improves | Fed by | Candidate produced |
|---|---|---|---|
| **Knowledge** | what it *knows* | resolved tickets, human corrections, answers that worked | a knowledge entry: symptom · root cause · resolution |
| **Retrieval** | what it can *find* | dead ends, re-asks | an alias, a match strategy, a synonym |
| **Behaviour** | how it *answers* | re-asks, corrections, thumbs-down | a prompt rule |
| **Routing** | what it *costs* | latency, tier outcomes, cost per shape | a fast-path rule or tier binding |

All four run the same pipeline:

```
OBSERVE          implicit signals, continuously
   ▼
CLUSTER          group failures that share a cause (cheap model, offline)
   ▼
PROPOSE          a candidate change, typed by surface
   ▼
GATE             run the golden corpus. Does it fix the case
                 WITHOUT regressing anything else?
   ▼
PROMOTE          human approves; the change ships with its eval case attached
```

**The gate is the golden corpus.** That is the important structural point: the
learning loop and the corpus are not two projects, they are one. Without the
corpus, "the agent learns" means "the agent changes and nobody can tell whether
it got worse."

### 9.3 The ticket case, concretely

Rupash's example — *a ticket we solved once should be solved automatically next
time* — is the **Knowledge** surface, and the scaffolding is already half-built
and unused:

```
tickets              30,244   30,180 resolved, but only 17,950 RAISED BY A HUMAN
                              the other 12,230 are uptime alerts and security digests;
                              learning from those teaches the shape of a monitoring email
ai_summary                2   the synthesis column, effectively empty
ticket_similarities       0   table built for exactly this, never populated
knowledge_documents      16   the entire corpus
```

**The corpus is 17,950, not 30,180**, and the difference is the whole reason
16.0.7 precedes 16.E.6 rather than following it. `tickets.source_class`
separates them. Re-measured against the live database 2026-08-21; the syncs run
nightly, so read the ratio rather than the last digit.

**One prerequisite that is easy to miss:** tickets carry no body or resolution
text — only `subject`, `category` and `ai_summary`. That was deliberate
(summaries, never payloads, the same rule as the traces). So synthesis cannot
read resolutions from the database; it **fetches the conversation from
Freshdesk for the few tickets selected**, which is better than bulk-storing
30,000 bodies.

Everything downstream already exists: `search_knowledge()` with tsvector
ranking and a GIN index, and `knowledge_search` as a tool the agent already
calls.

**The redaction trap, specific to this system.** A synthesised entry from a
money-bearing ticket could carry contract values into a document anyone can
read — bypassing field-level redaction entirely, because knowledge is retrieved
as text rather than as a redactable record. **Synthesis must redact before it
writes, and every entry needs an audience scope.** §15's deferred list already
says knowledge audience scoping belongs *before* the next ingest, not after.
This is that ingest.

### 9.35 Five stores, not one index

Knowledge, experience, policy and memory are different things and must not be
retrieved interchangeably:

| Store | Trust | Example |
|---|---|---|
| **Fact** | authoritative, sourced | "domain expires 12 Oct 2026" |
| **Belief** | agent inference | "this client may be unhappy" |
| **Policy** | binding | "no refunds above $500 without approval" |
| **Experience** | learned, probabilistic | "in 17 cases, PM contact worked better" |
| **Memory** | contextual | "this client prefers email" |

**Belief must never be stored or retrieved as fact** (§15.1). And
**policy outranks learned strategy, always** — a learning system that can
rewrite its own constraints has none.

An experience must never be quoted as a policy. Keeping them in one vector
index guarantees that eventually happens.

### 9.4 Make it auditable

One table, `learning_candidates`: the signal that produced it, the cluster it
belongs to, the proposed change and its surface, the eval result, the decision
and who made it.

This is not bookkeeping. When the system answers a question about a client's
contract, someone will eventually ask *why does it think that* — and the answer
has to be traceable to a specific candidate, a specific approval, and a
specific eval run. **Learning that cannot be audited cannot be trusted with
this data.**

### 9.5 What not to do

- **Fine-tuning.** It bakes learning into weights, which locks the system to a
  model and contradicts every replacement cost in §7. Retrieval and prompt
  rules achieve the same outcome and survive a model swap.
- **Auto-promotion.** No candidate ships without passing the corpus and a
  human. The cost of a wrong prompt rule is every future answer.
- **Growing the system prompt without bound.** It is already 3,423 tokens per
  call (16.A.8 correction — see §2), paid on every request. Learnings belong in *retrievable* knowledge, so
  only the relevant one loads — not in a prompt that carries all of them
  forever.
- **Letting the agent write knowledge unsupervised.** See the redaction trap
  above.

### 9.6 Where it sits in the order

The learning loop needs the golden corpus to gate on and replayable traces to
cluster from, so it follows Phase C rather than preceding it. But **signal
capture is cheap and should start immediately** — re-asks, dead ends and
refusals cost one table and a few writes, and every week they are not captured
is a week of evidence lost.

---

## 10. Build order

> **Effort lives in `docs/ROADMAP.md` §16, not here**, because it changes as
> items land and this document should not. As of 2026-08-21 it is **61-74
> working days** for Phases 0 through F, having moved 70-79 -> 54-64 -> 61-74:
> the independent review gated nine learning items, and Rupash's apprenticeship
> requirement then added six that learn from work rather than from ratings.
> Coherent stopping points at ~7 days, ~22 and ~31.

**A — Speed.** Golden corpus first (so the change is provable), then swap the
loop to the AI SDK **and add streaming in the same change**. Answer cache,
fast-path router, pre-emptive first lookup, prompt restructured so the stable
prefix caches.
*Target: first token 2–3s · repeats sub-second · novel complete in 10–15s.*

**B — Security.** Guardrail at the gateway, before the cache, so a poisoned
question can never be cached. PII scan on ingestion.

**C — The safety net.** Full payload capture on a ~5% sample (`tool_calls`
stores summaries, so nothing is replayable today); shadow runner that executes
a candidate against history and diffs.

**D — The seams.** OpenRouter behind the model layer (shipped, 16.D.1). Langfuse as viewer.
Per-channel identity table. Async queue + always-on worker.

**E — Departments.** Router-bound channels; agent as a parameter (§15 Phase 3);
knowledge audience scoping; second department as the proof that a third is
configuration.

**F — Learning.** Signal capture starts in Phase A (cheap: one table, a few
writes). Clustering, candidate generation and the `learning_candidates` gate
follow the golden corpus. Ticket synthesis last, because it needs knowledge
audience scoping first.

**G — On trigger only.** Dify when a department has a real multi-step workflow.
LangBot at channel #3. Docling when documents arrive. Qdrant if pgvector stops
performing.

---

## 11. Scale, and what binds first

| Scale | First constraint | Answer |
|---|---|---|
| ~670/day | Vercel's 120s ceiling for long jobs | async queue + always-on worker |
| ~2,500/day | model rate limits | fill the `strong` tier; second provider via OpenRouter |
| ~2,500/day | trace volume beyond human review | Langfuse sampling + alerting |
| 10k+/day | Supabase tier | upgrade; pooler already in use |

The always-on worker earns its place twice: it is also the only way the Laravel
sync can run unattended, because that MySQL host whitelists source IPs and
GitHub runners get a fresh one every run.

---

## 12. Open decisions

1. **Data residency.** Does any client contract forbid external processing?
   Whatever reaches a model is *already redacted for the asker*, so the
   exposure is narrower than it sounds. If the concern is jurisdiction and
   training, a regional or private API deployment is an OpenRouter config change.
   If it is "nothing leaves our infrastructure", hybrid — local model for
   money-bearing responses, hosted for the rest — beats fully local at roughly
   half the cost. Hard constraints: a 70B needs ~140GB at FP16 and ~40GB at
   4-bit, so 24GB is not a starting point. The context-window constraint
   this line once stated is weaker than claimed: the real prompt (16.A.8,
   §2) is 3,423 tokens, not 12,857 — that was a per-question sum of
   input_tokens across rounds, not a per-call prompt size — so an 8k
   context comfortably fits it with room for a real answer; 16k was never
   the actual floor.
2. **The empty `strong` tier.** Only `cheap` and `medium` rows exist in
   `models`, in both v1 and v2, so every hard question silently downgrades and
   logs it as an incident. A cost decision, not an engineering one.
3. **A restore drill.** Backups run nightly and `VERSIONS.md` documents the
   procedure, but it has never been executed. A backup never restored is a
   hypothesis.

---

## 13. Deliberately not built

A reasoners table before the interface exists. A generic channel plugin
framework before a second channel kind is chosen. A fourth model tier. Vision,
structured-output or streaming *capability columns* before a caller refuses a
request because of them. Per-agent model binding before two agents genuinely
need different models.

**This rule caught two violations in the plan built on top of it, 2026-08-21.**
Worth recording, because a discipline nobody has ever been inconvenienced by is
usually not being applied. **16.B.6 simulation-before-action** builds a
simulator for a system that takes no actions, and **16.D.2 MCP** builds a
protocol surface whose only consumers are themselves deferred. Both are now
Phase G with named triggers. Neither was cut for being difficult; both were cut
for having no caller.

**Discipline:** a capability column ships in the same commit as the code that
refuses a request because of it.

---

## 14. Review of the first ChatGPT proposal — tooling (2026-08-20)

A second opinion worth taking seriously — it is the most complete of the three
external proposals, and six of its ideas are adopted below. It also contains
one structural recommendation that the measurements in §2 contradict.

### 14.1 Adopted

**MCP as the tool protocol.** The strongest idea in the proposal. The Brain API
already exposes ten tools with redaction; exposing them as an **MCP server**
rather than a bespoke OpenAPI surface means *any* orchestrator — Dify,
LangGraph, Claude, an IDE — consumes the same tools under the same redaction,
with no per-consumer integration. It also collapses the task-lane token design
into a standard rather than something invented here. **This directly improves
§7's replacement costs**: the orchestrator becomes swappable without rewriting
tool plumbing.

**Agent registry fields.** `assistants`, `assistant_tools` and
`role_assistants` are already the registry; what is missing are the columns
that matter once there are twelve agents: `department`, `can_write`,
`requires_approval`, `confidence_threshold`. Add them when the second agent
lands, per the capability-column discipline in §13.

**Resolved 2026-08-25 (migration 0152).** The second agent landed as seven,
not one — `assistants` went from 1 row to 8 in a single migration — and only
two of the four named columns came with it. `department` was refused: it
already existed as `department_key` (0129), and a second column spelling the
same fact is precisely the failure 16.F.3.1 exists to prevent. `confidence_threshold`
was refused too: 0092 ruled that §16 owns defining what confidence means
before any column names it, and nothing has since — a threshold with no
defined producer is worse than the number 0092 already dropped for the
identical reason. `can_write` and `requires_approval` were added, as a
CHECK-constrained pair (`not (can_write and not requires_approval)`) rather
than two unread booleans — both false/true on all eight rows, a record of
what is true today (nothing in this system writes) rather than a policy
choice.

**Action risk tiers.** READ → RECOMMEND → ACT → HIGH-RISK, with approval
required from ACT upward. `docs/PERMISSIONS.md` already states low/medium/high
with human approval on medium and above, but it is a convention rather than an
enforced boundary. It becomes architectural the moment an agent can write to
anything. Today every tool is read-only, which is why this has not bitten.

**Cross-source verification, and it is specific here.** The proposal's example
is real for this system: Laravel says 23 service credits, Lark says 21. Two
source systems that can genuinely disagree. The right behaviour is **to say
they disagree**, not to pick one — the existing integrity checks already treat
a silent reconciliation as the dangerous case. This becomes a verifier step in
the task lane and a rule in the question lane.

**Separate stores, not one vector database.** A genuine refinement to §9:
*knowledge* (authoritative: "the renewal policy is X"), *experience* (learned:
"in 17 cases, PM contact worked better"), *policy* (binding: "no refunds above
$500 without approval"), and *memory* (contextual: "this client prefers
email"). These carry different trust levels and must not be retrieved
interchangeably — an experience must never be quoted as a policy.

**Fast and slow learning loops.** Also a refinement to §9. The fast loop is
per-task and immediate; the slow loop runs over hundreds of executions and
looks for patterns. The distinction prevents the system changing behaviour
because of one odd interaction — which is exactly how a learning system makes
itself worse.

### 14.2 Rejected, with reasons

| Proposed | Why not |
|---|---|
| **Python / FastAPI for the Brain API** | this codebase is TypeScript on Next.js and works. A rewrite buys nothing and costs everything |
| **Keycloak** | Supabase Auth already does magic links and domain restriction for 126 people. Another service and another database for no gain until SSO/SAML is a requirement |
| **Qdrant from the start** | pgvector is installed and the corpus is 127 kB. Named escape hatch in §6, not a starting position |
| **A2A agent protocol** | immature, and MCP already covers tool access. Nothing to gain today |
| **Rebuild as a Docker monorepo on one VPS** | trades managed autoscaling, backups and pooling for a single point of failure — and contradicts "deploy faster" |
| **The 24-technology stack** | even the narrowed list is eleven services for one developer. §6 adopts seven, each with a trigger |

### 14.3 The structural disagreement

The proposal routes every request **Company Brain → Department Brain →
Agent**, each level with its own reasoner. That is three model calls before
any data is touched.

Measured in §2: **11–16 seconds per model call.** A simple lookup would spend
45 seconds deciding who should answer it, before answering.

**So the hierarchy is organisational, not a call chain.** Company Brain →
Department → Agent describes *who owns what* — which knowledge, which tools,
which budget, which traces. It does not describe the path a question takes. A
question resolves to its agent **deterministically** (channel binding, then
rules), and only falls through to a cheap classifier when genuinely ambiguous.

Cross-department work — the proposal's best example, *"which clients should we
proactively contact this week"* — is a **task**, not a question. It belongs in
the task lane, where multiple agents and minutes are exactly right. That is
what §3 is for.

### 14.4 Deferred, with triggers

| Work | Trigger |
|---|---|
| Skill registry — composable skills discovered from repeated patterns | the slow learning loop actually produces a repeated pattern worth naming |
| Agent capability matrix — adaptive agent selection by measured success | three or more agents can plausibly handle the same task |
| Event bus | the async queue in §10 covers event-driven work; a bus is the generalisation, and only earns its place when more than one consumer needs the same event |

### 14.5 Where it agrees, which is worth stating

Three points arrived at independently and are now confirmed from two
directions: an **owned/hosted model gateway** (shipped as OpenRouter, 16.D.1 — a hosted aggregator rather than LiteLLM specifically, per that item's own reasoning), **Langfuse** for observability,
and **MIRA as the Maintenance department's interface rather than the whole
Company Brain** — which is exactly the agent-versus-channel distinction in §4.

---

## 15. Review of the second ChatGPT proposal — governance and truth (2026-08-20)

The strongest of the external proposals on one axis this ADR under-specified:
**what the system is allowed to believe, and what wins when sources disagree.**
Seven ideas adopted, three rejected, three already covered.

### 15.1 Adopted — and the first is important

**A Truth Hierarchy.** The best single idea across all three proposals, and it
sharpens §14.1's cross-source verification from "say they disagree" into
something operable. Declare precedence once:

```
1  primary system of record   Laravel      contracts, plans, hours
                             LARK BASE    the RENEWAL — what we sell, what
                                          the client said, price, status
                             registrar    the technical expiry date ONLY
                             + certificate
2  our synced database        Supabase, with synced_at
3  approved document          an SOP in knowledge_documents
4  agent-generated knowledge   a synthesised ticket entry
5  learned experience          "in 17 cases, PM contact worked better"
6  model inference             anything the model concluded unaided
```

**Corrected twice on 2026-08-21, and the second correction reverses the
first.** The morning version read *"Lark Base for renewals"*. I changed it to
*"registrar + certificate"*, which was an overcorrection, and Rupash refused
it: *"I need you to rely on Lark Sheet for expiry date."*

**He is right, and the reason is that these are two different facts sharing one
date field.**

| | Knows | Cannot know |
|---|---|---|
| **Lark Base** | what Verz sold, what the client replied, the price, the renewal status, whether Verz manages this domain at all | whether the domain actually lapsed |
| **Registrar / certificate** | the technical expiry date, today, as fact | anything commercial. It has never heard of Verz |

The Lark Base is not a copy of the registrar. It is the **operational record of
the renewal**, which is a different object that happens to carry a date. A
registrar lookup cannot tell Janice that a client said "no reply" three times,
and it cannot tell her about a domain a client registered themselves that Verz
still hosts.

**So both are rank 1, for different things, and on the date itself they are
EQUAL rank.** Which means this hierarchy's own next paragraph already governs
it: *equal rank disagreeing is a genuine conflict and goes to a human.* My
overcorrection turned a flag into a silent override, which is the one behaviour
the rule exists to forbid.

**What 16.0.6 therefore does, stated precisely: it raises a flag, it never
overwrites.** The Lark Base continues to be what staff work from and what MIRA
answers from. The nightly check adds one thing — *"the registrar disagrees with
this record"* — on the 3,579 domains where nothing checks today. That is the
whole change, and it takes nothing away from the Base.

Then Lark saying 21 credits against Laravel's 23 has a defined answer: Laravel
wins *for contract facts*, and the disagreement is still surfaced. Where two
sources of the **same** rank disagree, that is a genuine conflict and goes to a
human. Without a declared order, "verify across sources" degenerates into the
model picking whichever it saw last.

**Provenance and confidence on facts that matter.** Value, source, retrieved-at,
authority, last-verified. Partly present already — `synced_at`, `verified_at`,
`source_deleted_at` — but not carried into answers. This is what lets a reader
distinguish *"hosting expires 30 Sep, from the Lark Base, synced 40 minutes
ago"* from *"the client may be unhappy"*, which is an inference.

**Five stores, not four.** §9.35 separated knowledge, experience, policy and
memory. The proposal adds the one that was missing and matters most:

| Store | Kind | Example |
|---|---|---|
| **Fact** | authoritative, sourced | domain expires 12 Oct 2026 |
| **Belief** | *agent inference* | this client may be unhappy |
| **Policy** | binding | no refunds above $500 without approval |
| **Experience** | learned, probabilistic | unresolved tickets correlate with non-renewal |
| **Memory** | contextual | this client prefers email |

**Belief must never be stored or retrieved as fact.** That is the difference
between a system that is wrong occasionally and one that compounds its own
inferences into a private version of reality.

**Simulation before action.** Any ACT-tier operation must be answerable as
*"what would happen if"* before it is answerable as *"do it"* — how many
records affected, what value, which need approval, which look risky. Pairs
exactly with the risk tiers in §14.1 and must exist **before** any tool can
write, not after.

**A human teaching interface.** Better than the thumbs-down that nobody
presses. When an answer is wrong, the human says what should have happened and
picks where it belongs: memory · department knowledge · company policy · new
skill · test case. Given **0 of 472 conversations were ever rated**, an
interface that *fixes the thing* is far likelier to be used than one that only
records displeasure — the human gets something back for the effort.

**Policy outranks learning — an invariant, not a preference.**
`policy > learned strategy`, always. A learning system that can rewrite its own
constraints has no constraints. This is the single rule that makes §9 safe to
build.

**Citations on factual claims.** From the proposal's AI-constitution list, and
the concrete form of the provenance point above: every factual claim names the
record it came from. The data already exists — `tool_calls` records
`result_rows` per call. A wrong answer with citations is debuggable in
minutes; a wrong answer without them is a mystery, and the second kind is what
destroys trust in a system people are meant to act on.

**Uncertainty escalation, which is closer than it looks.** `escalation_routes`
holds **7 rows** naming who handles what — Maria, Poonam and Akashdeep for
maintenance, Jen for plan renewals, Janice for domain, hosting and SSL, Elly
for risk. `ai_conversations.confidence` exists and is **0 of 472 populated**.
Both halves are built; nothing connects them. Below a threshold the answer
should route to the named person rather than be asserted confidently.

*Note the existing design intent, which stands:* CLAUDE.md already separates
topic from reason — *"Elly is the route for RISK, not for uncertainty; an
answer MIRA is merely unsure about goes to the agents like any other
question."* Conflating them would send her everything, which is the same as
sending her nothing.

**Agent versioning as the unit of rollback.** `assistant_prompt_versions`
versions the prompt. A *learned* change may also touch tools, routing or
thresholds — so the rollback unit has to be the agent's whole configuration,
not just its prompt. Without this, a bad promotion from §9 cannot be cleanly
reverted.

**Policy as data — the half of the “AI constitution” worth having.** The
proposal’s ten rules are sound, and five already hold: never invent company
information, prefer authoritative systems, never expose restricted
information, never modify source systems, record every material action.

What is missing is not the wording but the enforcement. Rules live in three
prose homes today — CLAUDE.md, PERMISSIONS.md and SYSTEM_PROMPT — and a
constitution document would be a fourth, which is the opposite of one source
of truth. **No `policies` table exists.** Without one, risk tiers cannot be
enforced and “policy outranks learning” has nothing to point at.

So policy becomes a table the gateway reads and refuses against, shipped with
its reader in the same commit, per §13. A rule nothing enforces is a comment.

**Outcome learning.** Did the client actually renew? Did the proposal convert?
Real outcomes beat both ratings and model self-assessment, and they are the
only signal that measures whether the answer was *useful* rather than
*plausible*.

### 15.1b One conflict between the two plans, worth resolving deliberately

**§15.1.3 of the roadmap drops `ai_conversations.confidence`** — correct
hygiene, since it has zero writers and no definition, and an unwritten column
that screens might trust is the same family of defect as §15's "screens stating
a rule the database deleted".

But §16 now wants confidence for two things: the agent registry's
`confidence_threshold`, and uncertainty escalation above.

**Resolution: the drop still happens, and §16 owns defining what confidence
*means* before anything re-adds it.** A confidence number with no definition is
worse than no column at all — it invites false precision, and a reader will
believe it. Define it first (what produces it, on what scale, validated
against what), then add it back with its reader in the same commit, per the
discipline in §13.

### 15.2 Rejected

| Proposed | Why not |
|---|---|
| **Everything on one VPS** — LangGraph, agents, learning, n8n, LiteLLM, Redis, MCP, Langfuse, RAGFlow | it moves the *question lane* off serverless, where autoscaling and 2–3s responses live, onto one box that is a single point of failure. §3 puts only the **task and learning lanes** on a worker. The proposal is right that a persistent runtime is needed and wrong about which lane needs it |
| **An "Agent OS" layer** | the substance is `assistants`, `assistant_tools`, `role_assistants` and `models`, which exist. Naming the collection an operating system adds a diagram box, not a capability |
| **A separate World Model** | the Postgres schema **is** the world model — clients → websites → service_lines → tickets → maintenance_plans — and `client_360` already composes it. A second representation would be a second thing to keep true |

### 15.3 Already covered, worth noting the agreement

**Black-box recorder** is §10's sampled replayable traces. **Agent Evaluation
Lab** is the golden corpus plus shadow runner. **Digital passport** is the
agent-registry columns. **Agent Council** is the task lane. Four independent
routes to the same conclusions is a reasonable signal they are right.

### 15.4 Deferred, with triggers

| Work | Trigger |
|---|---|
| A/B testing agent strategies | two strategies exist for the same task and outcomes are being measured |
| Goal-driven agents — "keep missed renewals under 1%" | the outcome data in 15.1 exists to measure a goal against |
| Structured agent-to-agent message contracts | the task lane has more than two agents handing off |
