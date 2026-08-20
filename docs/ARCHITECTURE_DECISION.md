# Architecture decision record — the Company Brain at full scale

**Status:** proposed, 2026-08-20. Supersedes the tooling assumptions in
`docs/ROADMAP.md` §3.3.3 (Dify) and §15's deferred list where they conflict.

**Design point.** Not today's numbers. This is designed for the system as it
will be when all four departments are live:

| | today (measured 2026-08-20) | design point |
|---|---|---|
| departments | 1 (Maintenance) | 4 — Maintenance, Sales, Web, Marketing |
| agents | 1 | 12+ |
| channels | 2 (Lark, web) | 4+ — Lark, Slack, WhatsApp, Telegram |
| questions | 472 total, ~67/day | ~2,500/day, 75k/month |
| structured rows | 52 MB, 30k tickets | hundreds of thousands, GB-scale |
| document corpus | 127 kB, 16 docs | thousands of docs — proposals, contracts, transcripts, SOPs |
| spend | $5.54 total | $400–1,500/month |

Today's figures appear only where they are *evidence about behaviour* — latency
composition, repeat rate, prompt size — because those ratios hold as volume
grows. They are not used as an argument for building less.

---

## 1. What this system actually is

It is a **permission-aware agent over a business database**, not a document-chat
product. The distinction decides every tool choice below.

Most "company brain" platforms — Onyx, Dust, RAGFlow — are built to ingest
documents, chunk, embed, retrieve and answer, with permissions inherited from
the source file. That is a real problem; it is not the hard part of this one.
The hard part is that on a single client record, one person may see
`hours_remaining` and not `contract_value`, decided by capability at request
time. No off-the-shelf platform expresses that, and it is the thing that makes
the answers safe to act on.

**Consequence:** the permission and data layer is built and owned. Everything
around it should be bought.

---

## 2. Risks, ranked — this is what the plan is ordered by

| # | Risk | Evidence |
|---|---|---|
| 1 | Too slow, so it goes unused | 28.3s median, 49.1s p90 |
| 2 | Confidently wrong, so trust dies | two real incidents on 2026-08-20 |
| 3 | Prompt injection leaks client data | untrusted ticket text reaches a tool-holding model, unguarded |
| 4 | Too many moving parts to maintain | one developer |
| 5 | Vendor lock-in | slowest-moving of the five |

Tool selection addresses **risk 5**. Adding ten self-hosted services to address
it makes **risk 4** dramatically worse and does nothing for 1–3. Hence the
ordering in §6.

---

## 3. Where the 28 seconds goes — measured

```
avg total        36.1s
  tool time       2.4s   (6.6%)   the database is not the problem
  model time     33.7s   (93%)
per model call  11–16s            most questions make only 2–3 calls
input per call  12,857 tokens, 48% cached
generated       ~500 tokens per call
```

Round count is already low — 220 of 232 conversations use 1 or 2 tool rounds.
So "reduce the loop" is the wrong fix. Each **individual call** is slow, split
between processing a 12,857-token prompt and generating ~500 tokens.

Two facts that follow, both load-bearing:

- **There is no streaming anywhere in the provider layer.** Every answer is
  generated in full behind a spinner.
- **`static:introduction` answers in 1,069ms** because it never calls a model.
  The fast-path pattern is already proven in this codebase.

Repeat rate: **472 questions, 141 distinct — 3.3×.** A cache is not speculative.

---

## 4. Architecture

```
CHANNELS      Lark · Slack · WhatsApp · Telegram · Web · API
                  │  (LangBot normalises the new ones; Lark keeps its own adapter)
                  ▼
GATEWAY       identity · capability · redaction · injection guard · cache
              OWNED CODE — the moat. Never delegated to a vendor.
                  │
      ┌───────────┴────────────┐
      │ channel bound to agent │ ──────────────────► that agent   (fast path)
      │ channel bound to router│ ──► SUPERVISOR ──► department agent
      └────────────────────────┘        (deterministic first, cheap model last)
                  ▼
DEPARTMENTS   Maintenance │ Sales │ Web │ Marketing
              each: own agents, tools, knowledge scope,
                    LiteLLM virtual key (budget), Langfuse project (traces)
                  ▼
REASONER      seam: direct │ langgraph │ future — conformance-tested
                  ▼
MODEL         LiteLLM — routing · failover · cache · budgets · 100+ providers
                  ▼
DATA          Postgres: structured (tools) + pgvector (documents, scoped)
ASYNC         queue table + always-on worker, for anything over ~60s
```

**Channels bind two ways.** Direct-bound where the department is unambiguous
(`@MIRA` → Maintenance) — no routing hop. Router-bound where it isn't
(`@Verz Brain`, web chat). This matters for speed: a supervisor hop is a model
call, and those measure 11–16s. Resolve deterministically first (channel
binding, then rules), and only fall through to a cheap-tier classifier. Never a
full model just to pick a department.

**Schema note:** `channels.assistant_key` is `NOT NULL` today, so a
router-bound channel cannot be expressed. Needs either a nullable column or a
`supervisor` row in `assistants`.

---

## 5. Component decisions

### Adopt — each removes work rather than adding it

| Component | Choice | Why this one |
|---|---|---|
| Model gateway | **LiteLLM** (MIT) | one OpenAI-compatible API over 100+ providers; caching, failover, per-key budgets. Replaces hand-rolled routing and makes the model a config line |
| Observability, prompts, evals | **Langfuse** (MIT core) | traces, prompt versions, datasets, cost. At 75k questions/month this cannot be eyeballed |
| Guardrails | **LLM Guard** or **NeMo Guardrails** | prompt injection + PII, at the gateway, before the cache |
| Orchestration | **LangGraph** (MIT) | durable checkpointed state, supervisor pattern, human-in-the-loop. At 12+ agents a hand-rolled loop will not survive |
| Channel gateway | **LangBot** | normalises Slack/WhatsApp/Telegram webhooks. Sits *below* the gateway; Lark keeps its custom adapter |
| Document parsing | **Docling** or **Unstructured** | thousands of proposals and contracts need layout-aware parsing; bad chunking hurts accuracy more than vector-store choice |
| Vectors | **pgvector + HNSW** | already installed. Handles millions of vectors. Hybrid with the existing tsvector/pg_trgm |

### Reject, with the reason

| Rejected | Why |
|---|---|
| Onyx / Dust | document search with file-inherited permissions; cannot express field-level redaction |
| Dify as the brain | see §5.1 — good product, wrong layer |
| CrewAI / AutoGen | second language and runtime; weaker durability than LangGraph |
| Self-hosted GPU + vLLM | break-even ≈1,200 questions/day *before* the engineer to run it; a 70B on one GPU is slower and weaker than the current API model. Revisit only if data residency becomes a hard requirement |
| Neo4j | the relational graph already exists in Postgres: clients → websites → service_lines → tickets |
| Qdrant / Milvus | pgvector covers the design point. Named escape hatch, not a starting position |
| Airbyte | no Lark connector; the syncs already run on GitHub Actions with 19 integrity checks |
| Kubernetes | an ops burden with no operator |

### 5.1 Dify specifically — a good product at the wrong layer

Dify is genuinely strong and the rejection above is narrower than it reads. It
is rejected **as the brain**, not as a tool.

**What it is genuinely better at than anything here:** a visual canvas
non-developers can iterate on; a packaged RAG pipeline with chunking and
reranking; model providers managed by UI toggle; a plugin marketplace that
already includes Lark Base and Lark Trigger; and speed from zero to a working
prototype.

**Why it cannot be the brain, in one line:** its permissions are
workspace-level — owner, admin, editor, normal. It cannot express *"this person
sees `hours_remaining` but not `contract_value` on the same record"*, which is
the property that makes these answers safe to act on. Anything that puts Dify
in charge of data access loses field-level redaction.

**Two secondary costs**, both real but smaller: flow logic living in a canvas
moves the orchestrator's replacement cost from *weeks* to *months*, and it
becomes a second home for prompts and model config, which already live in
Postgres behind an eval gate Dify does not have.

**Where it does earn a place.** As a **department workflow surface calling the
secured API** — exactly the pattern already in `DIFY_SETUP.md`, where Dify
queries the Brain's own retrieval endpoint rather than holding a copy of the
data. The Brain enforces identity and redaction; Dify orchestrates the steps.

**The decision criterion is one question:** *will people other than Rupash
build and iterate flows?*

- **Yes** → run Dify for department workflows. The five extra containers buy
  real leverage, and the API boundary keeps the security model intact.
- **No** → skip it. A canvas nobody but the developer opens is five containers
  of overhead and a second source of truth, and LangGraph in code is stronger.

This decision can be deferred until a department actually asks. Nothing else in
this document changes either way.

### The rule that keeps all of it replaceable

**Vendors are executors, never systems of record.** Prompts in Postgres. Flow
logic in git. Traces in `tool_calls`, with a copy shipped to Langfuse. Routing
config versioned. The moment data lives only inside a vendor, a build problem
has been traded for a migration, and migrations are worse.

Corollary for embeddings, the most under-appreciated lock-in: **embeddings are
model-specific.** Source text is the source of truth; the index is a derived
cache with a one-command rebuild. Never let the index be the only copy.

---

## 6. Replacement cost per seam

"Future-proof" is not picking tools that never age. It is knowing what each
costs to replace *before* you need to pay it.

| Layer | Using | Replace with | Cost | What makes it that cost |
|---|---|---|---|---|
| **Gateway** — identity, capability, redaction | **owned code** | nothing | n/a | this is the moat; it is never delegated |
| Model | Kimi K2.6 / K3 | Claude · GPT · DeepSeek · Llama | **hours** | provider interface exists; golden corpus gates the swap |
| Model gateway | LiteLLM | OpenRouter · Portkey · direct | **hours** | OpenAI-compatible in both directions |
| Guardrail | LLM Guard | NeMo · Rebuff · Lakera | **hours** | stateless filter at one call site |
| Answer cache | LiteLLM cache | GPTCache · Postgres | **hours** | derived data; cold cache is the only cost |
| Vector index | pgvector + HNSW | Qdrant · Weaviate · Milvus | **hours** | *only if* rebuildable from source in one command |
| Document parsing | Docling | Unstructured · LlamaParse · Marker | **hours** | re-parse and re-index; source files unchanged |
| Prompt store | Postgres (owned) | — | **hours** | already yours; Langfuse only views it |
| Reasoner | direct loop | LangGraph · Dify · custom | **days** | needs the seam + conformance suite first |
| Observability | Langfuse | Phoenix · Helicone · LangSmith | **days** | `tool_calls` stays system of record; vendor is a viewer |
| Channel adapter | custom Lark + LangBot | Botpress · custom | **days** | per-channel identity table absorbs the open_id churn |
| Supervisor / router | deterministic + cheap classifier | LangGraph supervisor | **days** | routing rules are data, not code |
| Eval harness | golden corpus (owned) | Promptfoo · DeepEval · Ragas | **days** | corpus is yours; only the runner changes |
| Async queue | Postgres table + worker | pgmq · BullMQ · Temporal · SQS | **days** | jobs are rows; the consumer is small |
| Sync / ingestion | custom scripts + GH Actions | n8n · Temporal · Airbyte | **days** | 19 integrity checks are the contract, not the runner |
| App hosting | Vercel | Fly · Railway · Render · Docker | **days** | standard Next.js; no Vercel-only primitives except `waitUntil` |
| **Orchestrator** | LangGraph | CrewAI · AutoGen · Dify | **weeks** | only stays *weeks* if flows are code you own; a visual canvas makes this *months* |
| Auth | Supabase Auth | Clerk · Auth0 · Keycloak | **weeks** | sessions and identities must be migrated live |
| **Database** | Supabase Postgres | any Postgres · RDS · Neon | **months** | the one genuine lock-in — accept it deliberately |

---

## 7. Build order

Each phase is independently useful and does not depend on later ones.

**Phase A — speed (risk 1).**
Streaming end to end; answer cache keyed on question + capability set;
fast-path router extending the proven 1,069ms path; pre-emptive first lookup;
prompt restructured so the stable prefix caches.
*Target: first token 2–3s; repeats sub-second; novel questions 10–15s complete.*

**Phase B — security (risk 3).**
Guardrail at the gateway, before the cache, so a poisoned question can never be
cached. PII scan on ingestion.

**Phase C — the safety net (risk 2, and every future swap).**
Golden corpus promoted from the 141 distinct real questions already in
`ai_conversations`; full payload capture on a ~5% sample so replay is possible;
shadow runner that executes a candidate against history and diffs.
*Note: `tool_calls` stores `resultSummary`, not payloads — correct for volume,
but it means nothing is replayable today. This phase fixes that.*

**Phase D — the seams.**
Reasoner interface + conformance suite. LiteLLM behind the model layer.
Langfuse as viewer. Per-channel identity table. Async queue + worker.

**Phase E — departments.**
`channels` schema for router-bound channels; agent as a parameter (§15 Phase 3);
knowledge audience scoping; LangGraph supervisor; second department as the
proof that adding a third is configuration.

**Phase F — scale-out, on trigger only.**
LangBot when channel #3 is commissioned. Docling when documents arrive.
Qdrant if pgvector stops performing. Never before.

---

## 8. What breaks as volume grows

| Scale | First thing to bind | Answer |
|---|---|---|
| ~670/day | Vercel's 120s function ceiling for long jobs | async queue + always-on worker |
| ~2,500/day | model rate limits | fill the `strong` tier; second provider via LiteLLM |
| ~2,500/day | trace volume beyond human review | Langfuse sampling + alerting |
| 10k+/day | Supabase tier; connection pooling | tier upgrade; pooler already in use |

The always-on worker earns its place twice: it is also the only way the Laravel
sync can run unattended, because that MySQL host whitelists source IPs and
GitHub runners get a fresh one every run. One small instance, two jobs.

---

## 9. Deliberately not built

A reasoners table before the interface exists. A generic channel plugin
framework before the second channel kind is chosen. A fourth model tier. Vision,
structured output and streaming *capability columns* before a caller refuses a
request because of them. Per-agent model binding before two agents genuinely
need different models.

Discipline: **a capability column ships in the same commit as the code that
refuses a request because of it.**

---

## 10. Open decisions

1. **Data residency.** If client data must stay on infrastructure Verz
   controls, that is the one requirement that justifies self-hosted inference,
   and it changes §5's rejection of vLLM. Everything else in this document
   stands either way.
2. **The `strong` tier is empty.** Both projects have only `cheap` and
   `medium` rows in `models`, so every hard-classified question silently
   downgrades and logs it as an incident. Choosing a strong model is a cost
   decision, not an engineering one.
3. **Restore drill.** Nightly backups run and `VERSIONS.md` documents the
   procedure, but it has never been executed. A backup never restored is a
   hypothesis.
