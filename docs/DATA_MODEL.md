# Data model

Defined across `supabase/migrations/0001`–`0004`. Laravel remains the
system of record for clients/websites/projects; these tables are the
Brain's own synced, queryable copy (see `integrations/laravel/README.md`
for how sync works) plus tables that only exist in the Brain (tickets'
AI summaries, knowledge, AI operations, audit logs).

## Entity groups

**Client & people** — `clients`, `contacts`, `employees`, `teams`.

> **There is no `laravel_client_id` or `laravel_project_id`.** Earlier
> versions of this doc described them as "the join keys back to Laravel".
> They never worked and were dropped in migration 0010: Laravel has no
> `clients` table, and its `maintenances` table has no client id or project
> id column — client identity is denormalized onto every row as
> `client_name`/`client_email`/`client_mobile`. Both columns sat at 0%
> populated while code trusted them. **The real join key back to Laravel is
> `maintenance_plans.laravel_maintenance_id`**, at maintenance-record grain,
> because that is the only grain Laravel actually has. Lark's equivalent is
> `service_lines.lark_record_id`; Freshdesk's is `tickets.freshdesk_ticket_id`.

**Infrastructure** — `websites` → `service_lines` (one table covering
domain / hosting / SSL / CDN lines, discriminated by `line_type`; this
replaced the original `domains`/`hosting_plans`/`ssl_certificates`/
`cloudflare_configs` split in migration 0005, because the renewals data
really lives in a Lark Base where every record already has this one shape).

`websites.domain` is a **generated column** — the canonical bare hostname
derived from `primary_url` by the IMMUTABLE `canonical_domain()` function
(migration 0012), or NULL when `primary_url` holds no usable domain. Match,
join and search on `domain`, never on `primary_url`: the raw column holds
every format at once (with/without protocol, with/without `www.`,
with/without trailing slash, leftover markdown link syntax from Lark's
export, several urls in one field, and sometimes free text like "Mobile
App"). Never write to `domain` directly — Postgres computes it.
`apps/web/scripts/canonical-domain.mjs` is its exact JS twin for the sync
scripts; if you change either, change both and run
`scripts/check-domain-parity.mjs`.

**Maintenance commercials** — `maintenance_plans`, per client and
optionally scoped to one website. `laravel_type_id` is the authoritative
plan type, FK'd to the real `maintenance_types` lookup (migrations
0007/0008); `plan_type` is a denormalized text copy kept in step by the
sync, and reads should resolve the title through the FK (as
`lib/brain/client360.ts` does) so a Laravel-side rename can't serve a stale
string. `service_credits` was removed — no period-based credit system
exists at Verz; man-hours are running totals on the maintenance record.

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
