# Permissions and audit

Designed in from Phase 1, per the roadmap's Section 8 — not retrofitted
once the AI starts taking actions.

## The check every AI action goes through

```
AI Action → Who requested it? → What permissions? → Which website?
   → Risk level? → Approval required? → Execute → Verify → Audit
```

Modeled as the `ai_actions` table (`supabase/migrations/0003_ai_ops_audit.sql`):
`action_type`, `risk_tier`, `requires_approval`, `approved_by_employee_id`,
`status` (pending → approved/rejected → executed → verified), plus
`parameters` and `result` as JSON for the specifics of what was done.

## Risk tiers (from the roadmap's Phase 8)

**Low** — clear cache, check DNS/SSL/uptime, update a ticket, add an
internal note, notify Lark. Default `requires_approval = false` once the
system has a track record; still logged to `ai_actions` and `audit_logs`
every time.

**Medium** — update DNS, modify Cloudflare settings, restart a service.
Default `requires_approval = true` until there's enough history to
reconsider case by case.

**High** — production deployment, database modification, server
configuration, deleting files. Always `requires_approval = true`, no
exceptions, regardless of AI confidence.

## Enforcement

This is application-layer, not a database constraint (Postgres can't know
what a Freshdesk API call "means"). The contract:

1. Anything that calls an external system on the AI's behalf must insert an
   `ai_actions` row with the correct `risk_tier` *before* attempting the
   call — see `apps/web/lib/audit.ts` for the logging helper and follow the
   same pattern for actions.
2. Medium/high risk actions check `requires_approval` and block on a human
   setting `status = 'approved'` (with `approved_by_employee_id`) before
   executing — Phase 1–5 of this scaffold don't implement any actions yet
   (see `ai/dify/apps/maintenance-brain-agent.yml`'s pre_prompt, which
   explicitly tells the agent not to take actions), so this is a contract
   for Phase 8 code to follow, not something already wired up.
3. Every table write gets a matching `audit_logs` row via
   `writeAuditLog()` — `actor_type`/`actor_id` identify whether a human,
   the AI, or an automation made the change.

## What "approval" means in practice

Phase 5 ships approval as a Freshdesk private note a human reviews before
sending (Section 6 of the roadmap, Phase 5) — no separate approval UI needed yet.
A dedicated approval UI/inbox only becomes necessary once Phase 8's
medium/high-risk actions need a faster human review loop than "read a
private note."
