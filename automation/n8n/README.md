# n8n workflows

Three workflows, importable via **Workflows → Import from File** or
`n8n import:workflow --input=<file>`.

They were rewritten from scratch on 2026-08-15. The originals were written
against the scaffold's imagined schema and every one of them was broken
against the real system — see "What replaced what" at the bottom, because the
failures are the kind that repeat.

Every query, and the JavaScript in every Code node, was run against the live
database before being committed here. Where a workflow is described below as
producing something, that output was actually rendered, not imagined.

---

## 01 — Morning expiry digest

08:00 SGT daily. Posts one message to a Lark chat covering everything
expiring, and everything that has already lapsed, in the −7 to +30 day window
— domains, hosting, SSL and CDN lines from `v_service_expiry`, maintenance
contracts from `v_maintenance_expiry`.

Design decisions worth keeping:

- **−7, not 0.** Something that lapsed three days ago is more urgent than
  something lapsing in three weeks, and nothing else surfaces it.
- **Lines already marked `Renewed` / `Reply No Renew` are counted but not
  listed.** Chasing them wastes a morning and makes the digest look wrong.
  The count is still stated so the numbers reconcile.
- **Long lists are capped and say so** ("… and 116 more"). A silently
  truncated list reads as a complete one, and would contradict its own
  heading.
- **It posts even when there is nothing to report.** Silence is
  indistinguishable from a dead scheduler.

Rendered against real data on 2026-08-15 it produced: 4 already-expired
service lines still open, 2 expiring that day, 7 within the week, 121 within
the month, 7 maintenance contracts already ended, 48 ending within 30 days,
and 60 lines suppressed as already settled.

## 02 — Freshdesk ticket briefing

Triggered by `/api/integrations/freshdesk/webhook` after a ticket is stored.
Asks the Brain for an internal briefing and posts it to the ticket as a
**private note**. Nothing is ever client-visible and no ticket field is
modified.

- Calls **`/api/brain/ask`, not Dify.** The architectural rule in `CLAUDE.md`
  is that nothing external talks to anything else external. That route also
  already honours `BRAIN_REASONER`, so switching `direct` → `dify` changes who
  answers without touching this workflow.
- **Tickets with no resolved client stop early.** Roughly a quarter of
  Freshdesk tickets are internal or from senders not in the system; asking
  about a null client id costs a model call and returns nothing.
- **The answer is checked before it is posted.** The Brain can return 200
  with an `error` field; unchecked, that becomes a note reading "undefined".
- **The webhook requires header auth.** An n8n webhook path is public and
  guessable. Without it, anyone who learned the URL could make Verz's AI
  investigate an arbitrary ticket and write onto it.

## 03 — Sync freshness watchdog

09:00 SGT daily. Alerts to Lark only when a sync has not run inside its
window (default 36h each, override with `SYNC_STALE_HOURS_LARAVEL` /
`_LARK` / `_FRESHDESK`).

This exists because scheduling the syncs trades a loud failure for a silent
one. A manual sync that fails is noticed, because someone is watching it. A
scheduled sync that dies fails quietly, and the Brain carries on answering
renewal questions with month-old dates in a confident tone.

It reads **`audit_logs`, not `max(updated_at)` on the data tables.** Each
sync writes one audit row per run whether or not anything changed, and all
three are idempotent — so a healthy Laravel sync over unchanged data touches
no `updated_at` at all. Watching the data would have reported a working sync
as dead.

Unlike the digest, it is **silent when healthy**: workflow 01 already posts
daily and is its own proof of life, so a second daily "all fine" would only
train people to ignore it.

---

## Setting it up

### Environment variables

Set on the n8n container (see `infra/vps/`):

| Variable | Used by |
|---|---|
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | 01, 03 |
| `LARK_APP_ID`, `LARK_APP_SECRET` | 01, 03 |
| `LARK_MAINTENANCE_ALERTS_CHAT_ID` | 01, 03 |
| `BRAIN_API_BASE_URL`, `BRAIN_SERVICE_TOKEN` | 02 |
| `FRESHDESK_DOMAIN` | 02 |
| `SYNC_STALE_HOURS_LARAVEL` / `_LARK` / `_FRESHDESK` | 03 (optional) |

`N8N_BLOCK_ENV_ACCESS_IN_NODE=false` must be set or `$env` returns nothing in
expressions and every one of these silently resolves to `undefined`.

### Credentials (created in the n8n UI, not in these files)

| Credential | Type | Used by |
|---|---|---|
| `Brain webhook secret` | Header Auth — name `x-brain-webhook-secret`, value = `N8N_WEBHOOK_SECRET` | 02, on the Webhook node |
| `Freshdesk API` | Basic Auth — username = the Freshdesk API key, password = literally `X` | 02, on the note node |

Select them on the relevant nodes after import; credentials are deliberately
not exported into these JSON files.

### Lark chat id

`LARK_MAINTENANCE_ALERTS_CHAT_ID` is an `oc_...` chat id, not a chat name.
The bot must be a member of that chat, and the app needs `im:message` and
`im:message:send_as_bot` with a **released version** — scopes do not take
effect until a version is released.

---

## What replaced what, and why the originals could not have worked

| Was | Failure |
|---|---|
| `01-morning-expiry-check.json` | Queried `domains`, `ssl_certificates` and `hosting_plans`. Those tables were collapsed into `service_lines` by migration 0005 — every request would have 404'd. It also fanned three requests into a Merge node set to `mergeByPosition`, which pairs row 1 of one list with row 1 of an unrelated list, and needed a manual "set inputs to 3" step after every import. |
| `02-freshdesk-ticket-intake.json` | Read `$json.body.clientId`, which the calling route never sent — it would have fetched client `undefined` on every ticket. Also called Dify directly, breaking the no-tool-to-tool rule, and left the webhook unauthenticated. |
| `03-laravel-data-sync.json` | POSTed to `/api/integrations/laravel/sync`, deleted in migration 0010 as structurally broken, and pulled from a `GET /company-brain/export` endpoint on Laravel that was never built. Laravel is now pulled directly from read-only MySQL by `sync-laravel.mjs`, so nothing was left for this to do — the watchdog is a better use of the slot. |

All three also shared one bug: `LARK_TENANT_ACCESS_TOKEN` read from the
environment as though it were a static secret. Lark tenant tokens expire
after about two hours, so those workflows would have worked on the day
someone pasted a fresh one in and failed silently every morning after. The
new ones mint a token immediately before use, and check Lark's response
`code` — Lark answers HTTP 200 with a non-zero `code` on failure, so an
unchecked token surfaces later as a confusing error from a different API.
