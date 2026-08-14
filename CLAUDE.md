# Verz Company Brain — context for Claude Code

This file is auto-loaded by Claude Code. Read it before making changes —
it captures decisions already made so you don't re-litigate them.

## What this project is

The Verz AI Transformation programme: a shared **Company Brain** data/AI
foundation, with the **Maintenance Brain** as the first system built on top
of it. Web Brain, Sales Brain and Digital Marketing Brain are explicitly
deferred — don't build toward them yet, but don't design anything that
would block them later either (see `docs/DATA_MODEL.md` §"What's
deliberately not modeled yet").

Full narrative plan: `docs/PROGRAMME_PLAN.md` (exported from the original
planning document — read this for the "why" behind phases, cost staging,
and the AI model routing strategy). This CLAUDE.md is the "where things
stand" complement to it.

## The one architectural rule not to break

Never wire two external tools directly to each other (Lark → Dify, or
Freshdesk → Dify, etc.). Everything routes through this repo's own API
layer (`apps/web/app/api`) and data layer (`supabase/`). This is what lets
Dify, n8n, or the AI model vendor be swapped later without touching
Freshdesk/Laravel/Lark configuration. See `docs/ARCHITECTURE.md`.

## Current status (as of 2026-08-14)

**Built and verified:**
- Full Supabase/Postgres schema (`supabase/migrations/0001`–`0004`) —
  ran clean against real Postgres 16 + pgvector. RLS migration (0004)
  requires Supabase's `authenticated`/`anon`/`service_role` roles; it will
  error on bare Postgres unless you create those roles first (see the
  comment at the top of that file).
- `supabase/seed.sql` — sample "ABC Pte Ltd" client with the exact
  domain/hosting/SSL/ticket data used as the worked example throughout
  `docs/PROGRAMME_PLAN.md`.
- Next.js app (`apps/web`) — `/api/brain/ask`, `/api/brain/client/:id`
  (client-360 lookup), and webhook stubs for Laravel/Freshdesk/Lark.
  `next build` and `tsc --noEmit` both pass clean.
- n8n workflow templates (`automation/n8n/workflows/*.json`) — valid JSON,
  not yet imported into a running n8n instance.
- Dify agent app template (`ai/dify/apps/maintenance-brain-agent.yml`) —
  written from documented Dify DSL structure, **not verified against a
  live Dify export**. `ai/dify/README.md` explains why and what to do
  before trusting it (export a blank app from your actual Dify instance,
  diff the structure, then reapply this template's content).

**Not built — still placeholder/stub:**
- No live Supabase project, Dify instance, or n8n instance exists yet.
  `apps/web/.env.example` lists every credential needed; nothing real is
  configured.
- Laravel/Freshdesk/Lark integration code is stubbed with clear TODOs
  (see `integrations/*/README.md` for exactly what's missing on each
  side — e.g. Lark's reply-sending isn't implemented, Freshdesk's
  client-id custom field doesn't exist yet).
- No AI actions (Phase 8) — the Dify agent's system prompt explicitly
  tells it not to take actions yet. `ai_actions`/`docs/PERMISSIONS.md`
  define the contract for when that phase starts, but nothing calls it.
- No auth on the Next.js UI itself (the `/` page is an unauthenticated
  dev tool for smoke-testing the schema, not meant to ship as-is).

## Build order (don't parallelize phases)

Follow `docs/PROGRAMME_PLAN.md` Section 6/11: stand up real infra first
(Supabase project + apply migrations, Dify, n8n), get Laravel/Freshdesk
syncing read-only, verify the 9 Maintenance Brain v1 questions
(`docs/PROGRAMME_PLAN.md` Section 7) work reliably end to end — only then
move to Lark/Freshdesk automation (Phase 4–5). Building AI actions (Phase
8) before v1's basic Q&A is solid is the most likely way to waste effort.

## Conventions established so far

- Every AI-initiated write should call `writeAuditLog()` from
  `apps/web/lib/audit.ts` — see that file's header comment.
- Server-side Supabase access always goes through `supabaseService()` in
  `apps/web/lib/supabase.ts` (service role, bypasses RLS) — never expose
  the service role key to the browser.
- External system ids (`laravel_client_id`, `laravel_project_id`,
  `freshdesk_ticket_id`) are the join keys back to source systems — match
  on those, not on names, when syncing.
- Risk-tiered actions (`docs/PERMISSIONS.md`): low/medium/high, with
  medium+high always requiring human approval regardless of AI confidence.

## Reference docs in this repo

- `docs/ARCHITECTURE.md` — component map, request flow, deployment topology
- `docs/DATA_MODEL.md` — table-by-table schema reference
- `docs/PERMISSIONS.md` — risk tiers and audit contract
- `docs/PROGRAMME_PLAN.md` — the full narrative roadmap and cost strategy
- `README.md` — local dev setup steps
