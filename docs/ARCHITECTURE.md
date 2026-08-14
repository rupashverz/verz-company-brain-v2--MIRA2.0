# Architecture

## The one rule that matters most

Never wire two tools directly to each other. Every integration routes
through the Company Brain's own API and data layer:

```
                         COMPANY BRAIN
                              │
              ┌───────────────┼───────────────┐
              │               │               │
            Dify             n8n          Supabase
              │               │               │
              └───────────────┼───────────────┘
                              │
       ┌──────────────────────┼──────────────────────┐
       │                      │                      │
    Freshdesk              Laravel                  Lark
```

Concretely: Lark's webhook does not call Dify directly and format its own
prompt — it calls `apps/web/app/api/brain/ask`, which calls Dify. Freshdesk's
automation rule does not call Dify directly — it calls
`apps/web/app/api/integrations/freshdesk/webhook`, which syncs the ticket into
Supabase and then hands off to n8n. This means Dify, n8n, or even the
specific AI model can be replaced later without touching Freshdesk, Laravel,
or Lark's configuration at all — only this repo's API layer needs to change.

## Components

| Component | This repo | Deployed where |
|---|---|---|
| Company Brain UI + API | `apps/web` (Next.js) | Vercel |
| Company Brain database | `supabase/migrations` | Supabase project |
| AI reasoning | `ai/dify` (app config, not the Dify server itself) | Self-hosted Dify (Docker) or Dify Cloud |
| Automation | `automation/n8n` (workflow templates, not the n8n server itself) | Self-hosted n8n (Docker) or n8n Cloud |
| Laravel sync | `integrations/laravel` (stub controller for the Laravel side) | Existing Laravel app |
| Freshdesk sync | `integrations/freshdesk` (setup docs) | Existing Freshdesk account |
| Lark bot | `integrations/lark` (setup docs) | Existing Lark tenant |

`docker-compose.yml` runs a local Postgres+pgvector and n8n for development.
Dify is intentionally excluded from it — see the comment at the top of that
file for why, and where to get Dify's own compose stack.

## Request flow: an employee asks a question in Lark

```
Employee types "@Maintenance AI when does ABC hosting expire?"
  → Lark sends a message event to /api/integrations/lark/webhook
  → that route calls /api/brain/ask
  → /api/brain/ask logs the question, calls Dify's chat-messages API
  → Dify's agent calls the client_360 tool, which is /api/brain/client/:id
  → /api/brain/client/:id queries Supabase (clients, websites, hosting_plans, ...)
  → Dify composes an answer from the tool result
  → /api/brain/ask logs the answer to ai_conversations, returns it
  → /api/integrations/lark/webhook posts the answer back into the Lark chat
```

Every step in the middle is logged (`ai_conversations`, and — once actions
exist — `ai_decisions`/`ai_actions`/`audit_logs`), so any answer can be
traced back to exactly what was asked, what was retrieved, and what model
answered.

## Deployment topology (target, once past local dev)

```
                VERCEL
                  │
                  ▼
             Maintenance UI + API
                  │
                  ▼
              SUPABASE
                  │
       ┌──────────┴──────────┐
       │                     │
      DIFY                  n8n
   (self-hosted VPS)   (self-hosted VPS)
       │                     │
       └──────────┬──────────┘
                  │
       ┌──────────┼───────────┐
       │          │           │
    Laravel    Freshdesk     Lark
```

Dify and n8n can share one small VPS (2 vCPU / 4GB RAM is Dify's documented
self-host minimum) via Docker Compose, kept as two separate compose stacks
rather than merged into one, so either can be redeployed or moved
independently.
