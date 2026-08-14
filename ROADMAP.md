# Company Brain — full checklist

The living milestone tracker for the whole programme, not just Maintenance
Brain. Update this whenever a checkbox changes state — it's the one place
meant to answer "what's done, what's pending" at a glance. For narrative
detail see [`STATUS.md`](STATUS.md); for technical detail see
[`CLAUDE.md`](CLAUDE.md) and [`docs/PROGRAMME_PLAN.md`](docs/PROGRAMME_PLAN.md).

Last updated: 2026-08-14 (night).

## Foundation (shared underneath all four Brains)

- [x] Git repo, CI, clean build
- [x] Supabase project live (Singapore), migrations 0001–0006 applied
- [x] Vercel deployed, GitHub → Vercel auto-deploy confirmed working
- [x] Auth layer: Supabase magic-link, `@verzdesign.com` only, gating `/`
      and `/api/brain/*` — confirmed live, including the URL redirect
      config (completed by Rupash 2026-08-14)
- [x] Provider-neutral LLM layer — Moonshot/Kimi live; Anthropic adapter
      deferred to the eval-benchmark phase, not stubbed
- [x] Audit log contract (`writeAuditLog()`) — built, not yet exercised by
      a real AI-initiated action since none exist yet
- [x] Risk-tier permission model documented (`docs/PERMISSIONS.md`) — not
      yet enforced anywhere, since no AI action exists yet to gate
- [ ] Dify — not installed. Zero infrastructure.
- [ ] n8n — not installed. Zero infrastructure.
- [ ] Real client data synced from Laravel — sync code is a stub
- [ ] Real data synced from the *production* Lark base — only a test base
      has been read; production base swap is a one-line config change
      once Rupash says go
- [ ] Real data synced from Freshdesk — sync code is a stub
- [ ] Google Drive knowledge ingestion — not started
- [ ] Xero integration (read-only contacts/invoices) — not started

## Maintenance Brain (the first department Brain, in progress)

**Discovery & schema**
- [x] Laravel schema — all 33 tables read and confirmed against a real
      `mysqldump` export
- [x] Lark base structure confirmed live (29 fields, hierarchy, reminder
      fields)
- [x] Brain schema corrected to match real Laravel/Lark shapes (not the
      original guessed schema) — migrations 0001, 0005, 0006
- [ ] `type_of_hosting` / `type_of_projects` / `expiry_type` / `email_type`
      integer mappings — needs Laravel's PHP source, not resolvable from
      the database alone
- [ ] Client dedup policy for near-duplicate `websites.primary_url` matches
      — decision not yet made

**v1 reasoner — reliable Q&A**
- [x] Client-360 endpoint built and verified against live data
- [x] Reasoner wired (`BRAIN_REASONER=direct`) and verified end-to-end with
      real questions — tested against the seeded test client only
- [ ] Verified against **real** client data — blocked on the Laravel sync
      below
- [ ] Formal automated eval suite for the nine v1 questions
      (`docs/PROGRAMME_PLAN.md` §7) — so far only manually spot-tested, not
      a repeatable test suite
- [ ] Laravel read-only sync (clients/websites/maintenance) — stub only,
      next concrete build item
- [ ] Lark renewals sync into `service_lines` — not started
- [ ] Freshdesk ticket sync — stub only
- [ ] Knowledge base populated for real (Lark Docs + Google Drive SOPs) —
      one fixture SOP exists for testing only

**Beyond v1**
- [ ] Dify wired as an alternate reasoner (`BRAIN_REASONER=dify`) — route
      exists, no Dify instance to point it at
- [ ] Lark bot live in chat (@-mention) — bot identity (as opposed to
      personal OAuth) is unproven for Base access
- [ ] Freshdesk AI assistant — draft ticket analysis, human approves before
      anything sends — not started
- [ ] AI investigation agent (correlates hosting/DNS/SSL/tickets for root
      cause) — not started
- [ ] Tiered AI actions (low-risk auto, medium/high-risk human-approved) —
      not started
- [ ] Proactive daily expiry sweep with risk scoring — not started. **Two
      existing legacy reminder systems already found** (Laravel's
      quote/e-signature flow, Lark's own reminder-date fields) — new work
      must not collide with either
- [ ] Autonomous maintenance loop (end-to-end low-risk ticket handling) —
      long-term, not started

## Web Brain

**Not started — deliberately, not overlooked.** Per the programme plan's
own sequencing rule: design begins only once the Maintenance Brain
foundation is proven, reusing it rather than duplicating it. Scope preview
from the plan (undesigned): Projects, Websites, Developers, Designers, PMs,
Technology stack.

- [ ] Scope/schema design — not started
- [ ] Everything else — not started

## Sales Brain

**Not started — deliberately, not overlooked.** Same sequencing rule as Web
Brain. Scope preview from the plan (undesigned): CRM/Leads, Quotations,
Sales history, Client history, Proposals, Pricing.

- [ ] Scope/schema design — not started
- [ ] Everything else — not started

## Digital Marketing Brain

**Not started.** Named as the fourth Brain in the programme's vision, but
the plan doesn't scope it beyond that — needs a business-side definition of
what it actually covers before any design work can start.

- [ ] Scope definition — needs business input, not a technical task
- [ ] Everything else — not started

## Org adoption (runs alongside the technical build, not after it)

- [ ] Adoption target set (e.g. N staff asking M+ questions/week) — not
      yet, since nothing is live for real staff use
- [ ] Weekly `ai_conversations` usage review cadence — not started

## Cost stage

Currently **Stage A** (Dify/n8n Community would be $0, Supabase Free,
Vercel Hobby, GitHub Free — only real cost is small Moonshot API usage).
Nothing yet has forced a move to Stage B (~$75–300/mo). Re-check before
upgrading anything — vendor pricing shifts.
