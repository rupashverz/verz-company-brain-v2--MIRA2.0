# Data model

Defined across `supabase/migrations/0001`–`0004`. Laravel remains the
system of record for clients/websites/projects; these tables are the
Brain's own synced, queryable copy (see `integrations/laravel/README.md`
for how sync works) plus tables that only exist in the Brain (tickets'
AI summaries, knowledge, AI operations, audit logs).

## Entity groups

**Client & people** — `clients`, `contacts`, `employees`, `teams`.
`clients.laravel_client_id` and `websites.laravel_project_id` are the join
keys back to Laravel; they're nullable so the schema also works for
records created directly in the Brain before a Laravel sync exists.

**Infrastructure** — `websites` → `domains` → `ssl_certificates` /
`cloudflare_configs`, and `websites` → `hosting_plans`. A website can have
more than one domain (e.g. a redirect domain) and a domain can have more
than one historical SSL cert row (renewals aren't overwritten, they're
appended, so certificate history is queryable).

**Maintenance commercials** — `maintenance_plans` (per client, optionally
scoped to one website) and `service_credits` (per plan, per billing
period).

**Tickets** — `tickets` (synced from Freshdesk via
`freshdesk_ticket_id`), `ticket_notes` (both human and `is_ai_generated`
notes), `ticket_similarities` (precomputed nearest-neighbor links for
"similar ticket" and "recurring issue" lookups — populate this from an
n8n/Dify job that embeds ticket subjects+summaries, not by hand),
`incidents` (cross-ticket infrastructure incidents).

**Knowledge (RAG)** — `knowledge_documents` (SOPs, FAQs, policies,
troubleshooting guides, comms templates — `source` tracks whether it came
from Lark Docs, Google Drive, or was entered manually) and
`knowledge_chunks` (the actual retrieval unit: chunked text + a `vector(1536)`
embedding, with an `ivfflat` index for approximate nearest-neighbor search).
1536 assumes an OpenAI-compatible embedding model — change the dimension in
migration 0002 if you standardize on a different embedding model.

**AI operations & audit** — `ai_conversations` (every question asked and
answered, which channel, which model, latency), `ai_decisions` (a discrete
judgment made while answering — classification, root cause, escalation),
`ai_actions` (anything the AI attempted to DO, with `risk_tier` and
`requires_approval` — see `docs/PERMISSIONS.md`), and `audit_logs`
(append-only, every write to any table should have a matching row here —
enforced at the application layer in `apps/web/lib/audit.ts`, not by a
database trigger, so it's visible in code review when a new write path
forgets to log).

## Row Level Security

RLS is enabled on every table (migration 0004). The Next.js API layer uses
the Supabase **service role** key, which bypasses RLS — that's the
intended path for all server-side reads/writes in this Phase 1 scaffold.
The `authenticated` role gets read-only access via policy, as a fallback
for any future client that authenticates directly with Supabase Auth
(e.g. a dashboard that doesn't go through the Next.js API). No
`authenticated` write policies exist yet — writes are locked to the
service role until real per-role write requirements are defined.

## What's deliberately not modeled yet

Web Brain and Sales Brain entities (projects, leads, quotations, sales
history) are out of scope for this schema — Section 2 of the roadmap
explicitly defers Web/Sales/DM. When those phases start, they should get
their own tables that reference `clients`/`employees` (already
shared-schema-ready), not a parallel client table.
