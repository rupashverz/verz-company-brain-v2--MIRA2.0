# Dify setup

Dify is stood up per `infra/vps/README.md`. This document covers the two
configuration decisions that matter, and one number that will otherwise waste
an afternoon.

---

## 1. Knowledge stays in Supabase. Dify queries it.

Dify's default is its own knowledge base: you upload documents, it chunks and
embeds them, they live inside Dify.

Do not do that. It would put Verz's SOPs inside a tool this programme
explicitly treats as replaceable, and it would mean every document exists
twice — the copy inside Dify diverging quietly from the one that gets updated.

Dify supports pointing a knowledge base at an **external retrieval endpoint**
instead. That endpoint is built, deployed and tested:

```
POST https://verz-company-brain-v2.vercel.app/api/knowledge/retrieval
```

> **THE URL ABOVE IS v2'S, CORRECTED 2026-08-30.** This document was written
> for v1 and named `verz-company-brain.vercel.app` in three places, including
> the two fields you paste into Dify. **Dify runs on the shared VPS for v2**,
> so following the old text would have pointed the orchestrator at the OTHER
> live Brain — a working connection to the wrong system, which is the failure
> mode CLAUDE.md opens with. Verified live: the v2 endpoint answers
> `{"error_code":1002}` to a bad key, so it is deployed and its auth is on.

### Wiring it up

**Knowledge → External Knowledge API → Add an API**

| Field | Value |
|---|---|
| Name | `Verz Company Brain` |
| API Endpoint | `https://verz-company-brain-v2.vercel.app/api/knowledge` |
| API Key | the value of `DIFY_KNOWLEDGE_API_KEY` from Vercel |

The endpoint is the path **without** `/retrieval`. Dify appends that itself.
Including it produces `/api/knowledge/retrieval/retrieval`, a 404, and an
error message that does not mention the doubled path.

Then **Knowledge → Connect to an External Knowledge Base**:

| Field | Value |
|---|---|
| Knowledge Name | `Verz SOPs` |
| External Knowledge API | the one just created |
| External Knowledge ID | `verz-sops` |
| Top K | `5` |
| **Score Threshold** | **`0`** — see below |

`verz-sops` is not a placeholder. The endpoint keeps a registry of the
knowledge bases it will serve and answers `error_code 2001` for anything
else, rather than silently searching the SOPs under whatever name was typed.

### The score threshold, and why 0

The threshold is the thing that will otherwise cost an afternoon.

Ranking is **lexical** — Postgres full-text search, `ts_rank_cd` normalised
into (0, 1) — because nothing has been embedded yet. The shape of the contract
is honoured, but the *values* are not comparable to a cosine similarity:

| Query | Score |
|---|---|
| `how do we handle cloudflare cache` | 0.78 |
| `cloudflare cache` | 0.62 |
| `how do we handle stale content` | 0.29 |
| `purge the zone` | 0.07 |

Every one of those is a correct hit on the same document. Dify's default
threshold of 0.5 would discard the last two; a threshold of 0.8, which feels
conservative for embeddings, discards all four. Set it to **0**, and let
Top K do the limiting.

The threshold is applied server-side, as the contract asks, so a
misconfigured value returns nothing loudly rather than returning everything
quietly.

### What it returns

```json
{
  "records": [
    {
      "content": "When a client reports stale content: 1) Confirm the zone…",
      "score": 0.782609,
      "title": "Cloudflare cache issues — standard response",
      "metadata": {
        "document_id": "b59578cd-…",
        "doc_type": "troubleshooting",
        "source": "manual",
        "tags": "cloudflare, cache, sop"
      }
    }
  ]
}
```

### Honest state of the corpus

`knowledge_documents` currently holds **one** document — a fixture SOP about
Cloudflare cache. The endpoint is finished; the corpus is not. Ingesting the
real SOPs from Lark Docs and Google Drive is the next Phase 4 build item, and
until it happens this knowledge base will answer almost nothing.

That is a content gap, not a code gap. When chunked documents arrive, the
sensible change is to search `knowledge_chunks` and return the chunk as
`content` with the document title alongside — `search_knowledge()` already
returns both, so it is a change inside one SQL function and nothing at either
call site.

---

## 2. Dify calls the Brain's tools. It does not query Supabase.

Same principle, applied to data rather than documents. Dify should reach
client data through the Brain's API, never with its own database credentials.

Create these as **Custom Tools** (Tools → Create Custom Tool), all
authenticated with an **API Key in header** named `x-brain-service-token`,
value = `BRAIN_SERVICE_TOKEN`:

| Tool | Endpoint |
|---|---|
| `client_360` | `GET {base}/api/brain/client/{id}` |
| `ask_brain` | `POST {base}/api/brain/ask` |

`base` is `https://verz-company-brain-v2.vercel.app`.

`ask_brain` is deliberately available to Dify: it is the whole existing
tool-use loop (`search_clients`, `client_360`, `knowledge_search`,
`expiring_services`, `expiring_maintenance`, `portfolio_summary`) behind one
call, so a Dify app does not need every tool re-declared to be useful.

---

## 3. The agent app itself

`ai/dify/apps/maintenance-brain-agent.yml` is a **template written from Dify's
documented structure, not exported from a running instance.** Dify's DSL has
changed across versions. Verify before trusting it:

1. Create a blank Agent app by hand in your Dify.
2. **Export DSL** on it.
3. Diff that export against the template, match the structure (key names,
   nesting, `agent_mode` shape) to what your version actually produced, then
   re-apply the prompt, tools and suggested questions from the template.
4. Import the corrected file.

Doing it the other way round — importing the template and debugging what
breaks — is how an afternoon disappears into a format that moved.

---

## 4. Switching the reasoner over

`/api/brain/ask` already has both paths behind one contract. Once the Dify app
answers correctly:

```
BRAIN_REASONER=dify
DIFY_API_BASE_URL=https://ai.verzdesign.com/v1
DIFY_APP_API_KEY=<the app's API key>
```

Nothing else changes. The Lark bot, the n8n ticket briefing and the web UI all
call the same route and none of them know which reasoner answered.

**Benchmark before switching, not after.** The direct reasoner is live and
answering correctly today; Dify is worth switching to when it demonstrably
does better on the same questions, and `apps/web/evals/` is where that
comparison belongs. Switching because Dify is now installed is not a reason.
