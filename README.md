# Verz Company Brain — Phase 1 scaffold

This is the starter codebase for the **Verz AI Transformation** programme:
a shared Company Brain foundation, with the **Maintenance Brain** as the
first system built on top of it. The full plan, roadmap and cost strategy
are in the companion document, *Verz AI Transformation — Company Brain
Programme Plan*, delivered alongside this repo — read that first for the
"why"; this README and `docs/` are the "how."

## What's in this scaffold

```
verz-company-brain/
├── apps/web/              Next.js app — Company Brain UI + API layer
├── supabase/migrations/   Canonical data model (SQL)
├── supabase/seed.sql      Sample "ABC Pte Ltd" data for local testing
├── integrations/          Setup docs + stub code for Laravel, Freshdesk, Lark
├── automation/n8n/        Importable n8n workflow templates
├── ai/dify/               Dify agent app template
├── docs/                  Architecture, data model, and permissions reference
└── docker-compose.yml     Local Postgres+pgvector and n8n for development
```

This is Phase 1 + a working slice of Phase 2 (Section 6 of the plan):
enough schema, API surface, and integration scaffolding to stand up the
foundation and start answering the Maintenance Brain v1 questions
(`docs/DATA_MODEL.md` §"What's deliberately not modeled yet" and the plan
document Section 7 define exactly what "done" looks like for v1). Phases
4 onward (Lark live, Freshdesk automation, proactive alerts, AI actions)
are documented and stubbed, not built — build them in the order the
roadmap lays out rather than in parallel.

## Getting started (local development)

1. **Database.** Either run `supabase init && supabase start` (recommended
   — gives you Supabase Studio) or `docker compose up postgres` for a bare
   Postgres+pgvector. Either way, apply the migrations in order:
   `supabase/migrations/0001...0004`, then optionally `supabase/seed.sql`
   for sample data.
2. **Web app.** `cd apps/web && npm install`, copy `.env.example` to
   `.env.local`, fill in your Supabase project URL + keys (leave the
   Dify/n8n/Laravel/Freshdesk/Lark values as placeholders for now), then
   `npm run dev`. Visit `http://localhost:3000` and look up
   `00000000-0000-0000-0000-000000000001` (the seeded ABC Pte Ltd) to
   confirm the schema and API layer work end to end.
3. **n8n.** `docker compose up n8n`, open `http://localhost:5678`, import
   the workflows from `automation/n8n/workflows/` (see
   `automation/n8n/README.md` for required setup per workflow).
4. **Dify.** Not included in `docker-compose.yml` — see the comment at the
   top of that file for why, and `ai/dify/README.md` for how to stand up
   Dify and import the Maintenance Brain agent template.
5. **Laravel / Freshdesk / Lark.** Each has a README under `integrations/`
   describing exactly what to configure on that system's side — none of
   them need to be done before steps 1–2 work; they're additive.

## Environment and secrets

Every placeholder lives in `apps/web/.env.example` — nothing in this repo
contains a real credential. `.env.local` is git-ignored; keep real
credentials there, in your deployment platform's secret manager (Vercel
env vars, Supabase project settings), or in n8n's own credential store —
never committed to this repo.

## Design principle to preserve as this grows

The reasoner, the orchestrator, the model, Vercel and Supabase are all
replaceable, and `docs/ARCHITECTURE_DECISION.md` §7 prices each swap in hours,
days, weeks or months. *(This line used to name "Dify, n8n, Claude, MiniMax".
n8n is retired, MiniMax was never used, and the reasoner turned out not to be
Dify — which is the argument for naming roles rather than products.)* This
repo's data model (`supabase/migrations`), API layer (`apps/web/app/api`),
and audit trail (`ai_actions`/`audit_logs`) are what actually belong to
Verz — see `docs/ARCHITECTURE.md` for the integration rule that keeps it
that way (never wire two external tools directly to each other; always
route through this API layer).

## Working on the data syncs?

Read [`docs/SYNC_RUNBOOK.md`](docs/SYNC_RUNBOOK.md) first — what to run, the
rules the syncs follow, and how to verify against the source systems.
