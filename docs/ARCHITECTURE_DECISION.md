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
| questions | 472 total · ~67/day | ~2,500/day · 75k/month |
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
avg total        36.1s
  tool time       2.4s   (6.6%)   the database is not the problem
  model time     33.7s   (93%)
per model call  11–16s            most questions make only 2–3 calls
input per call  12,857 tokens, 48% cached
repeat rate     472 questions, 141 distinct — 3.3x
fast path       static:introduction answers in 1,069ms, no model call
streaming       none anywhere in the provider layer
```

Round count is already low — 220 of 232 conversations use 1 or 2 tool rounds.
"Shorten the loop" is the wrong fix. **Each individual call is slow**, split
between processing a 12,857-token prompt and generating ~500 tokens.

**Coverage of the inputs, measured 2026-08-21.** The figures above are about
how the system answers. These are about what it answers *from*, and they were
not in the first draft of this document:

```
site verification        4 of 3,583 websites      built, scheduled, 0.2% covered
service lines priced   700 of 2,920  (24%)        renewal revenue 76% invisible
contract values        261 of 4,544  (6%)         per-client profitability unanswerable
hours logged           977 of 3,220  (30%)        service-credit answers rest on absent data
machine tickets      4,493 of 30,216 (14.9%)      one domain's uptime alerts, filed as client tickets
ticket AI summaries      2 of 30,216              the column exists and is empty
contactable clients    398 of 400    (99.5%)      NOT a problem — measured expecting a gap
```

**These bind before latency does.** A faster, safer, self-learning system built
on 24% price coverage is a faster, safer, self-learning way to be confidently
wrong. Tracked as ROADMAP 16.0.6, 16.0.7, 16.0.8, 16.A.9 and 16.A.10.

---

## 3. Two lanes — the central decision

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
putting an orchestrator in the path of *every* question. Two lanes removes
three risks entirely and confines the rest to a lane where slow and expensive
are already expected.

---

## 4. The stack

### 4.0 The whole system, on one page (added 2026-08-21)

```
  CHANNELS   a door into an agent, never an agent itself
  ┌──────────┬───────────────┬──────────────┬──────────────────────────────┐
  │ Lark DM  │ Lark group    │ Web console  │ Slack · WhatsApp · Telegram  │
  │ MIRA     │ only if @'d   │ /admin       │ LangBot · on trigger         │
  └────┬─────┴───────┬───────┴──────┬───────┴───────────┬──────────────────┘
       └─────────────┴──────────────┴───────────────────┘
                            │
  ╔═════════════════════════▼═══════════════════════════════════════════════╗
  ║ GATEWAY — OURS, NEVER DELEGATED. THIS IS THE PRODUCT.                   ║
  ║ who is asking · what may they see · rate limit + daily cap              ║
  ║ injection guard (16.B.1) · answer cache (16.A.5)                        ║
  ╚═════════════════════════╤═══════════════════════════════════════════════╝
                            │
                  ┌─────────▼──────────┐
                  │ ROUTER             │  channel binding → rules →
                  │                    │  cheap classifier. NEVER a
                  └────┬──────────┬────┘  full model call.
            ┌──────────┘          └──────────┐
  ┌─────────▼────────────────┐   ┌───────────▼──────────────────┐
  │ QUESTION LANE   ~95%     │   │ TASK LANE   ~5%              │
  │ Reasoner = AI SDK,       │   │ Dify — orchestrator,         │
  │ a LIBRARY in our process │   │ a SERVICE. multi-step,       │
  │ streaming · cache · 2–3s │   │ multi-agent, async. Phase G  │
  └─────────┬────────────────┘   └───────────┬──────────────────┘
            └──────────┐          ┌──────────┘
  DEPARTMENT BRAINS    │          │   not four databases — four sets of
  EACH HOLDS MANY      │          │   knowledge and rules over one shared
  SPECIALISED AGENTS   │          │   foundation
  ┌────────────────┬───▼──────────▼───┬──────────────┬──────────────┐
  │ MAINTENANCE    │ SALES            │ WEB          │ MARKETING    │
  │ LIVE · 7 agents│ next             │ later        │ later        │
  │ records        │ pipeline         │ projects     │ campaigns    │
  │ tickets        │ quotes           │ specs        │ content      │
  │ renewals       │ proposals        │ QA           │ SEO          │
  │ hosting·domains│ follow-ups       │ launches     │ analytics    │
  │ SSL·fix        │                  │              │              │
  │ each agent: prompt · tools · capabilities · model tier · threshold│
  │ each department: ITS OWN wiki · base · docs, private to it        │
  └────────────────┴──────────┬───────┴──────────────┴──────────────┘
                              │
  ┌───────────────────────────▼─────────────────────────────────────┐
  │ TOOLS — nine today, exposed as an MCP server on trigger         │
  │ search_clients · find_client · client_360 · website_360         │
  │ knowledge_search · expiring_services · expiring_maintenance     │
  │ portfolio_summary · live_site_check                             │
  └───────────────────────────┬─────────────────────────────────────┘
  ┌───────────────────────────▼─────────────────────────────────────┐
  │ ⑤ REDACTION — the FIFTH permission check, at FIELD level        │
  │ stripDeep, any depth, by capability. Nothing gets around it.    │
  └───────────────────────────┬─────────────────────────────────────┘
  ╔═══════════════════════════▼═════════════════════════════════════╗
  ║ COMPANY BRAIN — Supabase Postgres, ONE SHARED FOUNDATION        ║
  ║ clients · websites · contacts · service_lines                   ║
  ║ maintenance_plans · tickets · knowledge_documents               ║
  ║ access model · audit log · policy · episodes                    ║
  ╚═══════════════════════════▲═════════════════════════════════════╝
                              │  read-only, ONE direction.
                              │  Nothing is ever written back.
  ┌──────────────┬────────────┴───┬───────────┬────────────┬────────┐
  │ Laravel      │ Lark Base      │ Freshdesk │ Lark Wiki  │ Xero   │
  │ MySQL        │ renewals       │ tickets   │ SOPs       │ later  │
  └──────────────┴────────────────┴───────────┴────────────┴────────┘
```

### 4.1 What each department may see (added 2026-08-21)

Rupash: *"other departments may have their own Lark bases, documents, Wiki etc
and should not merge with the rest of the departments... each department brain
can talk to the company brain, and all department brains will be a FULL Company
Brain."*

**Correct, and it was not designed.** Checked rather than assumed:
`knowledge_documents` has no department column, `search_knowledge()` takes
`(search_query, match_count)` and no scope, `access.ts` has zero references to
department, and `sync-lark.mjs` carries one base token as a hardcoded string.
So today **every agent can retrieve every document**, and the moment a second
department ingests anything, it is mixed — with no way to un-mix it, which is
precisely why the roadmap already says audience scoping happens *before* the
next ingest rather than after.

**The model, stated properly:**

```
              THE COMPANY BRAIN  =  shared  +  the union of every department

  ┌─────────────────────────────────────────────────────────────────┐
  │ SHARED — every department reads this                            │
  │ clients · websites · contacts · service_lines · tickets         │
  │ access model · audit · policy                                   │
  │ ↑ this is what makes a second department weeks, not a rebuild   │
  ├──────────────┬──────────────┬──────────────┬───────────────────┤
  │ MAINTENANCE  │ SALES        │ WEB          │ MARKETING         │
  │ private      │ private      │ private      │ private           │
  │ its Wiki     │ its Base     │ its specs    │ its campaigns     │
  │ its SOPs     │ its pipeline │ its repos    │ its content       │
  └──────────────┴──────────────┴──────────────┴───────────────────┘
     a department reads SHARED + ITS OWN. Anything wider is a
     granted capability, logged — never a side effect.
```

**Four design points, each of which the current code gets wrong:**

1. **Ownership is set at INGEST, by the sync, never tagged afterwards.** A base
   is registered against a department and everything from it inherits that.
   Tagging later is how you end up re-deriving a classification from a
   description, which this repo has already done once for 2,421 service lines.
2. **Un-scoped means PRIVATE.** An allowlist, the same direction as
   `isExternalDomain` — an unrecognised thing gets nothing until a human looks
   at it, because the failure that matters here is a leak.
3. **The scope belongs on the QUERY, not only on the agent.** 16.F.3 adds a
   `department` column to the agent registry; on its own that is a label. If
   `search_knowledge` does not filter, the column gates nothing — the exact
   shape of `client.money`, which sat in the matrix for two days describing a
   restriction it did not enforce.
4. **This is ROW-level and `stripDeep` is FIELD-level.** Different mechanisms,
   both needed. Redaction removes a price from a row you are allowed to see;
   scoping decides whether the row exists for you at all.

**And the shared half is the point, not the leftover.** Sales needs the same
`clients`, `websites` and `contacts` that Maintenance uses. If each department
got its own copy, the fourth Brain would be a fourth rebuild and the numbers
would disagree across screens. One foundation, four private layers.

Tracked as **16.B.9** (ownership at ingest), **16.B.10** (scoped retrieval),
**16.F.6** (source registry, retiring the hardcoded base token) and **16.F.7**
(cross-department as a granted, logged capability).

---

### 4.2 The permission model — five checks, none optional (added 2026-08-21)

Rupash: *"the Company Brain should be designed around Role-Based and
Permission-Based Agent Access, rather than simply Department-Based Access...
Every agent call, data retrieval, and inter-agent communication should be
validated against the user's permissions before the action is executed."*

**A department may hold many specialised agents** — Maintenance alone would
have records, tickets, renewals, hosting, domains, SSL and troubleshooting —
and *being in a department does not mean you may call every agent in it*. Two
people on the same team can have completely different agent access. An employee
may ask the HR FAQ agent about leave policy and be refused by the HR salary
agent, and that refusal is correct.

**Measured against the code, not assumed.** The answering path reads exactly
one of the three access tables that already exist:

| Level | Mechanism | State |
|---|---|---|
| **1. User → Department** | *nothing* | **does not exist** |
| **2. User → Agent** | `role_assistants` | **table exists, gates nothing** — admin console only |
| **3. Agent → Data** | `assistant_tools` ✅ · `assistant_sources` ❌ | tools enforced; sources decorative |
| **4. Agent → Agent** | *nothing* | **does not exist** |
| **5. User → Sensitive** | capabilities + `stripDeep` | **enforced** |

`role_assistants` and `assistant_sources` are both editable in the console and
both render as though they mean something. **That is `client.money` again** —
a switch in the matrix, described as gating commercial data, gating nothing for
two days. It is latent while there is one agent and a hole the moment there are
two.

**The flow, and every arrow is a refusal point:**

```
  user → permission check → authorised department → authorised agent
       → permitted data → task → result

  multi-department:
  user → permission check ─┬→ Dept A agent, its own scope ─┐
                           └→ Dept B agent, its own scope ─┴→ combine → user
```

**Why the fifth check is a separate band in the drawing, and is still a
permission check.** Rupash asked directly: *"if the permissions are properly
set up then why do we need this layer, or is this layer a permission layer?"*

It **is** a permission layer. Checks ①–④ are all-or-nothing on a whole tool or
row — *"may you call `client_360`?"* is a yes or a no. But `client_360` returns
contacts, websites, tickets, maintenance plans and service lines, which is
everything staff *should* see, with `contract_value` a few fields inside it.
Gating that at tool level means handing over everything, or **taking contacts,
websites and tickets away to hide three numbers**. That is migration 0046's
reasoning, and it is why the fifth check cuts at field level: because that is
the granularity the question actually has.

It is also the **last line**, and not theoretically. On 2026-08-18
`redactMoney` rewrote `maintenance_plans` and `service_lines` and stopped —
but `client_360` also returns `domains`, `hosting`, `ssl` and `cdn`, which are
filtered views holding the **same row objects**. Someone without Money got line
prices back through `hosting`, underneath a note saying commercial values had
been removed. **That was a field-level failure inside a tool they were
correctly permitted to call**, so no amount of ①–④ would have caught it.
`stripDeep` now walks the result rather than enumerating keys, so a bucket
added tomorrow is covered because it exists.

**Four design rules, three of which come from mistakes already made here:**

1. **The intersection pattern already works — use it everywhere.**
   `allowedToolNames` computes *the agent's tools ∩ the asker's capabilities*,
   so a tool the agent has and the person does not is simply absent rather than
   refused loudly. Every level should be that same shape, not four different
   mechanisms.
2. **Agent → agent is evaluated with the USER's rights, never the calling
   agent's.** `resolveIdentity()` once exempted any caller holding a service
   token, so the Lark webhook asking *on behalf of a person* skipped the
   whitelist entirely — and flipping the whitelist flag would have changed
   nothing while looking like it had. **A service token attests where a request
   came from, not that it is on nobody's behalf.** Agent A calling Agent B is
   the same shape.
3. **The combiner runs with the user's rights, not the union of the agents'.**
   Otherwise fan-out is a privilege-escalation machine: two individually
   permitted results assembled into something neither agent could have
   returned.
4. **A refused sub-agent is said out loud, never silently dropped.** A
   half-answer that reads as complete is the same defect as a total computed
   over only the populated rows — and worse here, because the missing half is a
   permission decision the person needs to know about.

**And every check runs before the model, not after.** The precedent is already
in `/api/brain/ask`, where the rate limit is checked *"BEFORE the reasoner,
because the whole point is not to spend the money."* A permission check after
the tokens are spent is an audit trail, not a gate.

Tracked as **16.B.11** (levels 1–2), **16.B.12** (level 3 finished),
**16.B.13** (level 4) and **16.F.8** (fan-out without merged rights).

---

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
                  LiteLLM — routing · failover · cache · budgets
                              ▼
                  Postgres — structured + pgvector, scoped per department

CROSS-CUTTING   Langfuse (traces) · golden corpus (the gate) · audit log
```

**Channels bind two ways.** Direct-bound where the department is unambiguous
(`@MIRA` → Maintenance) — no routing hop. Router-bound where it isn't
(`@Verz Brain`, web chat). A supervisor hop is a model call at 11–16s, so
resolve deterministically first.

**Schema note:** `channels.assistant_key` is `NOT NULL`, so a router-bound
channel cannot be expressed today. Needs a nullable column or a `supervisor`
row in `assistants`.

---

## 5. The reasoner

**What it is:** the loop. Decide which tool → call it → look at the result →
decide again → answer. Today that is `apps/web/lib/brain/reasoner.ts`, 17.9 KB,
`MAX_TOOL_ROUNDS = 6`, with a hand-written 85-second budget check.

**Decision: adopt the AI SDK (`ai`, Apache-2.0) as the reasoner library.**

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

| Replaced | Kept |
|---|---|
| the `for (round < MAX_TOOL_ROUNDS)` loop | `SYSTEM_PROMPT` and its rules |
| manual `WALL_CLOCK_BUDGET_MS` check | the 9 tools (rewrapped, Zod) |
| `lib/brain/llm/` provider adapters | redaction, inside the tools |
| message assembly and tool plumbing | capability filtering |
| | fast path and cache, which sit *before* the call |

**Not a hosting dependency.** Despite the name, the AI SDK is a plain npm
package that runs anywhere JavaScript runs. The only genuinely Vercel-specific
code is `waitUntil` from `@vercel/functions`, at **three** call sites in the
Lark webhook — and on an always-on server that need disappears rather than
requiring a replacement.

**Verify before committing:** Moonshot returns `reasoning_content` and
`reasoning_tokens` separately and the cost accounting depends on them. Confirm
the SDK surfaces both, or reasoning-token visibility is lost.

---

## 6. Components — adopt, build, reject

### Adopt (each removes work)

| Component | Choice | Why |
|---|---|---|
| Reasoner library | **AI SDK** (Apache-2.0) | streaming, step control, abort signals, provider abstraction — in TypeScript |
| Model gateway | **LiteLLM** (MIT) | one API over 100+ providers; caching, failover, per-department budgets |
| Observability | **Langfuse** (MIT core) | traces, prompt versions, datasets. 75k/month cannot be eyeballed |
| Guardrail | **LLM Guard** / NeMo | injection + PII at the gateway, before the cache |
| Channel gateway | **LangBot** | normalises Slack/WhatsApp/Telegram. Lark keeps its custom adapter |
| Document parsing | **Docling** | layout-aware parsing when real documents arrive |
| Tool protocol | **MCP** | expose the Brain API's nine tools as an MCP server — any orchestrator consumes them under the same redaction, with no per-consumer integration (§14.1) |
| Vectors | **pgvector + HNSW** | already installed; hybrid with the existing tsvector/pg_trgm |
| Task orchestration | **Dify**, task lane only | visual multi-agent building. **Defer until a department has a real workflow** |

### Build (nobody sells these)

**Gateway** — identity, capability, redaction, guard, cache, fast path.
**Brain API** — the 9 tools, the only path to data, redaction enforced here.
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

| Layer | Using | Replace with | Cost | Why that cost |
|---|---|---|---|---|
| **Gateway / Brain API** | owned code | — | **the moat** | never delegated; this is the product |
| Model | Kimi K2.6 / K3 | Claude · GPT · DeepSeek · Llama | **hours** | provider interface; golden corpus gates it |
| Model gateway | LiteLLM | OpenRouter · Portkey · direct | **hours** | OpenAI-compatible both directions |
| Guardrail | LLM Guard | NeMo · Rebuff · Lakera | **hours** | stateless filter at one call site |
| Answer cache | LiteLLM cache | GPTCache · Postgres | **hours** | derived data; a cold cache is the cost |
| Vector index | pgvector | Qdrant · Weaviate · Milvus | **hours** | *only if* rebuildable from source |
| Document parsing | Docling | Unstructured · LlamaParse | **hours** | re-parse; source files unchanged |
| Prompt store | Postgres (owned) | — | **hours** | already yours; vendors only read it |
| Tool protocol | MCP | bespoke OpenAPI · direct calls | **days** | a standard surface over tools that already exist |
| **Reasoner** | **AI SDK** | LangGraph.js · Mastra · own loop | **days** | in-process library behind our own interface |
| Observability | Langfuse | Phoenix · Helicone · LangSmith | **days** | `tool_calls` stays system of record |
| Channel adapter | Lark custom + LangBot | Botpress · custom | **days** | per-channel identity table absorbs open_id churn |
| Router | owned, deterministic | LangGraph supervisor | **days** | routing rules are data, not code |
| Eval harness | golden corpus (owned) | Promptfoo · DeepEval · Ragas | **days** | corpus is yours; only the runner changes |
| Async queue | Postgres + worker | pgmq · BullMQ · Temporal | **days** | jobs are rows; the consumer is small |
| Sync / ingestion | scripts + GH Actions | n8n · Temporal · Airbyte | **days** | the 19 integrity checks are the contract |
| **Verification** *(added 2026-08-21)* | owned code — **built and idle, 4 of 3,583** | WHOIS/TLS vendors · uptime services | **hours** | `check-live-vs-records.mjs` already does it. **This table listed twenty layers and omitted the one that makes rank 1 of §15's truth hierarchy reachable** |
| App hosting | Vercel | Fly · Railway · Render · Docker | **days** | only `waitUntil` × 3 is Vercel-specific |
| Task orchestrator | Dify | LangGraph · CrewAI | **weeks** | only if the YAML DSL is in git; canvas-only is months |
| Auth | Supabase Auth | Clerk · Auth0 · Keycloak | **weeks** | live sessions must migrate |
| **Database** | Supabase Postgres | any Postgres · RDS · Neon | **months** | the one genuine lock-in, accepted |

---

## 8. Risks, and what contains them

Two lanes removes most of what the single-stack design carried.

| Risk | Lane | Containment |
|---|---|---|
| Multi-agent multiplies cost and latency — a 4-agent flow is 8–12 model calls | task only | hard max-hop cap; per-department LiteLLM budgets; cost measured *per workflow* |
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
| **3. Doing** — handles a real case | an **episode**: the work, its steps, its outcome | **missing — 16.E.13** |
| **4. Being corrected** — "not like that" | teaching interface + a **mistake register** | **missing — 16.E.9, 16.E.14** |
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
tickets              30,195   of which 30,107 resolved
ai_summary                2   the synthesis column, effectively empty
ticket_similarities       0   table built for exactly this, never populated
knowledge_documents      16   the entire corpus
```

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
- **Growing the system prompt without bound.** It is already 12,857 tokens per
  call, paid on every request. Learnings belong in *retrievable* knowledge, so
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

**D — The seams.** LiteLLM behind the model layer. Langfuse as viewer.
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
| ~2,500/day | model rate limits | fill the `strong` tier; second provider via LiteLLM |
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
   training, a regional or private API deployment is a LiteLLM config change.
   If it is "nothing leaves our infrastructure", hybrid — local model for
   money-bearing responses, hosted for the rest — beats fully local at roughly
   half the cost. Hard constraints: a 70B needs ~140GB at FP16 and ~40GB at
   4-bit, so 24GB is not a starting point; and any context below 16k truncates
   prompts that measure 12,857 tokens today.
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
already exposes nine tools with redaction; exposing them as an **MCP server**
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
directions: **LiteLLM** as the model gateway, **Langfuse** for observability,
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
