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
| Self-hosted GPU + vLLM | **conditional, see §11** — justified only by a contractual residency requirement |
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
| **Reasoner** | **AI SDK** | LangGraph.js · Mastra · own loop | **days** | in-process library behind our own interface |
| Observability | Langfuse | Phoenix · Helicone · LangSmith | **days** | `tool_calls` stays system of record |
| Channel adapter | Lark custom + LangBot | Botpress · custom | **days** | per-channel identity table absorbs open_id churn |
| Router | owned, deterministic | LangGraph supervisor | **days** | routing rules are data, not code |
| Eval harness | golden corpus (owned) | Promptfoo · DeepEval · Ragas | **days** | corpus is yours; only the runner changes |
| Async queue | Postgres + worker | pgmq · BullMQ · Temporal | **days** | jobs are rows; the consumer is small |
| Sync / ingestion | scripts + GH Actions | n8n · Temporal · Airbyte | **days** | the 19 integrity checks are the contract |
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

## 9. Build order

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

**F — On trigger only.** Dify when a department has a real multi-step workflow.
LangBot at channel #3. Docling when documents arrive. Qdrant if pgvector stops
performing.

---

## 10. Scale, and what binds first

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

## 11. Open decisions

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

## 12. Deliberately not built

A reasoners table before the interface exists. A generic channel plugin
framework before a second channel kind is chosen. A fourth model tier. Vision,
structured-output or streaming *capability columns* before a caller refuses a
request because of them. Per-agent model binding before two agents genuinely
need different models.

**Discipline:** a capability column ships in the same commit as the code that
refuses a request because of it.
