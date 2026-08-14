# Verz AI Transformation — Company Brain Programme Plan

*Prepared for Verz Design · August 2026*

## Executive summary

Verz is building toward a single, durable **Company Brain**\: a shared data and knowledge layer that every department\-specific AI — Maintenance, Web, Sales, Digital Marketing — draws on and contributes to. Rather than building four separate department chatbots that never talk to each other, the programme starts with one foundation and lets each "Brain" become a view onto it.

The guiding rule for every decision below is simple: **Dify, n8n, Claude, MiniMax, Vercel and Supabase are all replaceable tools. The Company Brain's data model, business logic, permissions and audit trail belong to Verz and are not.** Any of those tools can be swapped out later without rebuilding the company\-wide AI architecture, because nothing important is locked inside them.

Execution is deliberately staged. Web, Sales and Digital Marketing are set aside for now. The first production system is the **Maintenance Brain**, built on top of the shared foundation rather than as a standalone project — so the second, third and fourth Brains become incremental extensions instead of ground\-up rebuilds.

## 1\. The end state

```
                         VERZ COMPANY BRAIN
                                │
              ┌─────────────────┼─────────────────┐
              │                 │                 │
              ▼                 ▼                 ▼
       MAINTENANCE BRAIN    WEB BRAIN        SALES BRAIN
              │                 │                 │
              ▼                 ▼                 ▼
        Freshdesk          Projects         CRM / Leads
        Domains            Websites         Quotations
        Hosting            Developers       Sales history
        SSL                Designers        Client history
        Clients            PMs              Proposals
        SOPs               Technology       Pricing
              │                 │                 │
              └─────────────────┼─────────────────┘
                                │
                         SHARED COMPANY
                            KNOWLEDGE
                                │
                   ┌────────────┼────────────┐
                   │            │            │
                 Lark       Google Drive   Laravel
```

Once mature, an employee should be able to ask a single question — *"Tell me everything we know about ABC before I speak to them"* — and get an answer that blends sales history, website projects, maintenance history, tickets, domain and hosting status, prior complaints, service credits, PM and commercial context in one place. That cross\-department answer is the actual product of this programme; a department chatbot that can't see outside its own silo is not.

## 2\. Why Maintenance comes first

Maintenance is the highest\-volume, most repetitive, most data\-rich part of the business — client status, domain/hosting/SSL expiry, ticket history and SOPs are all structured or semi\-structured, which makes it the fastest path to a reliable, trustworthy AI. It also gives the clearest ROI: fewer manual status lookups, faster ticket triage, and early warning on expiries before they become client\-facing incidents.

The Maintenance Brain will eventually cover four layers:

**Client intelligence** — client details, contacts, websites, PM, maintenance status and expiry, service credits, prior issues.

**Infrastructure intelligence** — domain, registrar and expiry; hosting and expiry; SSL and expiry; DNS; Cloudflare/CDN; server.

**Ticket intelligence** — Freshdesk tickets and history, previous solutions, recurring issues, client complaints, AI summaries, similar\-ticket matching.

**Knowledge** — FAQs, maintenance SOPs, troubleshooting guides, internal policies, client communication guidelines, escalation rules, technical documentation.

On top of these, AI operations will progressively take on ticket classification, investigation, reply drafting, client identification, technical diagnosis, escalation, human handoff, and — much later — autonomous resolution of low\-risk issues.

## 3\. Technology architecture

| Layer | Technology | Role |
| --- | --- | --- |
| AI platform | Dify | Agents, RAG, workflows, model abstraction |
| Automation | n8n | Integrations, scheduled jobs, actions |
| Database | Supabase / PostgreSQL | Company Brain data of record |
| Vector / RAG | pgvector via Dify RAG | Knowledge retrieval |
| Frontend | Next.js \+ Vercel | Company Brain UI |
| Existing business data | Laravel | Maintenance / project source system |
| Ticketing | Freshdesk | Client support / ticket source system |
| Internal interface | Lark | How employees talk to the AI |
| Documents | Lark Docs \+ Google Drive | Knowledge sources |
| AI models | Claude, MiniMax and others via Dify | Reasoning, routed by task cost/complexity |
| Source control | GitHub | Code and configuration |
| Monitoring | Sentry (later) | Application monitoring |

Dify functions as the **AI intelligence engine** — understanding a question, deciding what information is needed, searching knowledge, calling tools, analysing results, and drafting a response — while remaining model\-agnostic across proprietary and open\-source providers. n8n functions as the **automation engine** — scheduled jobs (morning domain/SSL/hosting checks), event\-driven flows (a Freshdesk ticket triggering a Dify investigation), and anything that needs to run on a timer or webhook rather than a chat turn.

The one architectural rule that must not be broken as the system grows: Lark, Dify and Freshdesk must never be wired directly to each other in a point\-to\-point way. Every integration routes through the Company Brain's own data and API layer, so any individual tool can be replaced without touching the others.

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
       │                      │                      │
    Tickets              Operations             Employees
```

## 4\. Company Brain data model

Supabase/PostgreSQL is the canonical structured layer. Existing Laravel data is **not** migrated wholesale — it is synced incrementally through an API layer, so Laravel stays the operational system of record while the Brain builds its own queryable copy.

```
Company Brain
│
├── Clients            ├── Maintenance Plans     ├── Knowledge
├── Contacts            ├── Service Credits        ├── FAQs
├── Websites             ├── Tickets                 ├── SOPs
├── Domains               ├── Incidents                ├── Employees
├── Hosting                ├── AI Conversations           ├── Teams
├── SSL                     ├── AI Actions
├── Cloudflare                ├── AI Decisions
                                  └── Audit Logs
```

`AI Conversations`, `AI Actions`, `AI Decisions` and `Audit Logs` exist from day one, not as a later add\-on — every AI answer and every AI\-initiated action is logged against who asked, what was retrieved, what was decided, and what happened, which is what makes the eventual move into autonomous actions (Section 8) safe to reason about.

## 5\. AI model strategy

Dify's model abstraction lets task complexity — not habit — decide which model runs. The programme is explicitly **not** built around Claude alone; Claude, MiniMax and other providers all sit behind the same interface so the cheapest model that reliably does the job is used by default.

| Tier | Used for | Example providers |
| --- | --- | --- |
| Cheap | Ticket classification, extracting domain/client names, sentiment, summarisation, basic FAQ | MiniMax, Gemini, open\-source models |
| Medium | Ticket analysis, drafting replies, knowledge retrieval, routine troubleshooting | MiniMax or mid\-tier Claude models |
| Strong | Difficult technical diagnosis, multi\-step investigation, high\-risk client communication, autonomous actions | Claude, OpenAI, premium tiers |

Model choice per task should be benchmarked against real Verz tickets rather than assumed, and revisited periodically as pricing and quality shift.

## 6\. Roadmap

The full transformation is a multi\-quarter programme, but it is intentionally decomposed so that each phase delivers something usable on its own rather than requiring the whole system to be finished before any value appears.

| Phase | Duration | Objective |
| --- | --- | --- |
| 1 — Foundation | 2–4 weeks | Supabase schema, auth, Dify, n8n, API framework, Laravel/Freshdesk API connections, Lark integration architecture, logging, permissions, audit trail |
| 2 — Maintenance Information Brain | 2–4 weeks | Reliable answers to the 10–15 core client/domain/hosting/SSL/ticket questions (Section 7) |
| 3 — Knowledge Brain | Ongoing | Lark Docs, Google Docs, SOPs, FAQs, policies and troubleshooting guides connected as retrievable knowledge |
| 4 — Lark AI | 2–4 weeks | Maintenance Brain available directly inside Lark via @\-mention |
| 5 — Freshdesk AI Assistant | 3–4 weeks | AI drafts ticket analysis and a suggested response; a human approves before anything is sent |
| 6 — Human \+ AI support tiers | Ongoing | Three tiers: AI answers directly (simple FAQ), AI drafts for human approval (medium complexity), human handles with AI support (complex/high\-risk) |
| 7 — AI investigation agent | 4–8 weeks | AI correlates hosting, Cloudflare, SSL, DNS, prior tickets and known incidents to propose a root cause, not just a summary |
| 8 — AI actions | Ongoing, tiered | Low\-risk actions (clear cache, check SSL/uptime, update ticket) run automatically; medium\-risk (DNS/Cloudflare changes, service restarts) and high\-risk (deploys, database changes, deletions) require explicit human approval |
| 9 — Proactive maintenance | Ongoing | Daily automated sweep of domains/hosting/SSL/uptime with AI risk scoring and Lark alerts, before clients notice a problem |
| 10 — Autonomous maintenance | Long\-term | End\-to\-end ticket handling with human involvement only when confidence is low, risk is high, or the issue is commercial/security in nature |

Roughly mapped to a first six months: **Month 1** foundation; **Month 2** Maintenance Brain v1; **Month 3** Lark \+ Freshdesk AI; **Months 4–5** AI investigation agent; **Month 6\+** the first autonomous low\-risk actions. Web Brain design begins only once this foundation is proven, and reuses it rather than duplicating it.

## 7\. Maintenance Brain v1 — the definition of "done"

Version 1 is deliberately scoped to a short, testable list. If it answers these reliably, the milestone is complete:

- Tell me about ABC.
- Does ABC have active maintenance, and when does it expire?
- When does abc.com expire, and who is the registrar?
- When does ABC's hosting expire?
- When does ABC's SSL expire?
- What were ABC's last five tickets?
- What recurring issues does ABC have?
- How do we handle Cloudflare cache issues? *(knowledge lookup)*
- Give me everything I need to know about ABC before contacting them. *(the client\-360 test)*

Later versions layer on Lark and Freshdesk integration (v2), infrastructure monitoring and proactive alerts (v3), autonomous low\-risk investigation and actions (v4), and the full AI Maintenance Engineer loop — receive, understand, investigate, act within permission, verify, respond, document, learn (v5).

## 8\. Permission and audit architecture

This is designed in from Phase 1, not retrofitted later. Every AI\-initiated action passes through the same check: who requested it, what permissions they and the AI action have, which client/website it touches, its risk tier, whether approval is required, and — after execution — verification and an audit log entry.

```
AI Action → Who requested it? → What permissions? → Which website?
   → Risk level? → Approval required? → Execute → Verify → Audit
```

High\-risk operations (production deploys, database changes, server configuration, deletions) always require human approval, regardless of how confident the AI is.

## 9\. Cost strategy

Costs are staged deliberately so nothing is paid for before it has proven value.

**Stage A — Development.** Dify Community, n8n Community, Supabase Free, Vercel Hobby and GitHub Free all cost $0; only AI API usage is a real (small) variable cost. Target: \\\*\\\*$0–$30/month \+ AI usage.\*\*

**Stage B — Internal production**, once the Maintenance Brain is genuinely useful: Vercel Pro (~~$20/mo), Supabase Pro (\\\~$25/mo), a small VPS for self\-hosted Dify/n8n (~~$10–30/mo), AI usage (\\\~$20–200/mo initially), light monitoring. Target: **\~$75–$300/month.**

**Stage C — Serious production**, once the AI is business\-critical: dedicated Dify/n8n infrastructure, backups, monitoring, security hardening, and a larger AI budget. Target: **$200–$1,000\+/month**, driven mostly by AI usage and infrastructure scale.

Where relevant, current published pricing (Supabase, Vercel, n8n) should be re\-checked at the point of upgrade rather than assumed from this document, since vendor plans change.

## 10\. Team and effort estimate

Two technical roles are sufficient to start, and may initially be the same person:

**Backend/full\-stack developer** — Supabase, APIs, Laravel and Freshdesk integration, Lark integration, security.

**AI/automation developer** — Dify, n8n, RAG, agents, prompt and model testing.

**Business/AI product owner (Verz)** — defines the maintenance SOP, escalation rules, what the AI is and isn't allowed to do, what data is authoritative, what requires approval, and what a "good answer" looks like. This role is as important as the engineering — the technical build is only half the project.

Rough effort by phase: Foundation 80–120 hrs; Maintenance Brain v1 80–150 hrs; Lark \+ Freshdesk 80–150 hrs; AI investigation 100–200 hrs; autonomous actions 150–300\+ hrs — roughly **500–900\+ hours** for the full end\-to\-end transformation, but a genuinely useful first version is reachable in **150–250 hours**, well before the rest is built.

## 11\. Immediate next steps

1. Stand up Phase 1 foundation infrastructure: Supabase project, Dify and n8n (self\-hosted, Community editions), GitHub repo, and the initial Company Brain schema — a starter scaffold for this has been prepared alongside this document.
2. Establish read\-only API access from Laravel and Freshdesk into the Brain (no write\-back yet, to keep risk low while the schema stabilises).
3. Define the Maintenance SOP, escalation rules and "what counts as a good answer" with the business owner — this cannot be inferred from code and has to come from Verz's own operating knowledge.
4. Build and test the nine Maintenance Brain v1 questions (Section 7) against real client data before adding Lark or Freshdesk automation.
5. Only after v1 is reliable, move to Phase 4–5 (Lark \+ Freshdesk AI) rather than parallelising everything at once.
