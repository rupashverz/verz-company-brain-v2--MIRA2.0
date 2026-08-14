# Freshdesk integration

Freshdesk stays Freshdesk — the Brain does not replace it, it sits on top of
it. Two directions of integration, built in this order:

## 1. Freshdesk → Brain (Phase 1–2, build first)

A Freshdesk **Automation Rule** (Admin → Automations → Ticket Creation /
Ticket Updates) calls the Brain's webhook whenever a ticket is created or
its status changes:

```
POST https://<your-brain-host>/api/integrations/freshdesk/webhook
Header: X-Freshdesk-Webhook-Secret: <FRESHDESK_WEBHOOK_SECRET>
Body: {
  "ticket_id": "{{ticket.id}}",
  "subject": "{{ticket.subject}}",
  "status": "{{ticket.status}}",
  "priority": "{{ticket.priority}}",
  "requester_email": "{{ticket.requester.email}}",
  "client_laravel_id": "{{ticket.custom_field.cf_verz_client_id}}"
}
```

`client_laravel_id` requires a Freshdesk custom ticket field
(`cf_verz_client_id`) populated per-company, ideally auto-filled via a
Freshdesk Company custom field so agents don't type it by hand — set this up
in Phase 2, not Phase 1 (start by syncing tickets without a client match and
backfill once the field exists).

Set the same secret as `FRESHDESK_WEBHOOK_SECRET` in the Brain's environment
and in the Freshdesk automation rule's custom header — this is how the
webhook route authenticates the caller.

## 2. Brain → Freshdesk (Phase 5+)

Once the AI drafts ticket analysis and suggested replies (Phase 5 of the
roadmap), an n8n workflow calls the Freshdesk API
(`POST /api/v2/tickets/{id}/notes`) to add the AI's analysis as a **private
note** — never posts directly to the client until a human has reviewed and
explicitly sent it. See `automation/n8n/workflows/02-freshdesk-ticket-intake.json`.

Freshdesk API docs: https://developers.freshdesk.com/api/ (confirm current
auth method — API key + `X` as password over Basic Auth, per Freshdesk's
docs — before building against it, since Freshdesk occasionally revises
rate limits and field names).

## What NOT to do in Phase 1

- Don't let the AI send anything to a client directly yet — every phase-1/2
  interaction is Freshdesk → Brain only (read/log), nothing writes back to a
  client-visible field.
