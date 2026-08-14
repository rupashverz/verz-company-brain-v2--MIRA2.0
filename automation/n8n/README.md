# n8n workflows

Importable workflow templates for n8n (Settings → Import from File, or the
`n8n import:workflow` CLI command). These are starting points, not
finished production workflows — read the caveats below before activating
any of them.

## Workflows in this folder

**`01-morning-expiry-check.json`** — Phase 9 (Proactive Maintenance). Runs
every morning, queries Supabase for domains/SSL/hosting expiring soon, and
posts a risk summary to a Lark chat. Caveats before activating:

- The three `Fetch ...` HTTP Request nodes fan into a single **Merge**
  node — n8n's Merge node defaults to 2 inputs; after import, open it and
  set "Number of Inputs" to 3.
- `LARK_TENANT_ACCESS_TOKEN` is referenced as a static env var for
  simplicity, but Lark tenant access tokens expire roughly every 2 hours.
  Before running this on a schedule, replace that with a node that calls
  `POST /open-apis/auth/v3/tenant_access_token/internal` with
  `LARK_APP_ID`/`LARK_APP_SECRET` first and feeds the token into the
  "Post alert to Lark" node's Authorization header.
- Set `LARK_MAINTENANCE_ALERTS_CHAT_ID` to the chat/group you want alerts
  posted into.

**`02-freshdesk-ticket-intake.json`** — Phase 5 (Freshdesk AI Assistant).
Triggered by the Brain API's Freshdesk webhook handler (see
`apps/web/app/api/integrations/freshdesk/webhook/route.ts`, which POSTs
here after syncing a new/updated ticket). Pulls client 360 context, asks
Dify to investigate, and adds the result as a **private internal note** —
never posts to the client directly. Requires `BRAIN_API_BASE_URL`,
`DIFY_API_BASE_URL`, `DIFY_APP_API_KEY`, and Freshdesk Basic Auth
credentials (API key as username, `X` as password) configured on the
"Add private note" node.

**`03-laravel-data-sync.json`** — an *alternative* to the primary Phase 1
sync design (where Laravel pushes to the Brain on its own schedule — see
`integrations/laravel/README.md`). Use this instead only if it's easier for
your team to expose one read-only Laravel export endpoint than to add a
scheduled push job. If you go this route, you still need to build the
`GET /company-brain/export` endpoint on the Laravel side, returning the
same `{ clients: [...], websites: [...] }` shape the sync endpoint expects
— it is not built for you here, since Laravel-push is the recommended
default. Don't run both the push and pull workflows against the same data
at once.

## Environment variables these workflows expect

Set these as n8n environment variables (or n8n credentials, for secrets):
`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `BRAIN_API_BASE_URL`,
`DIFY_API_BASE_URL`, `DIFY_APP_API_KEY`, `FRESHDESK_DOMAIN`,
`LARAVEL_API_BASE_URL`, `LARAVEL_API_TOKEN`, `LARK_APP_ID`,
`LARK_APP_SECRET`, `LARK_TENANT_ACCESS_TOKEN`,
`LARK_MAINTENANCE_ALERTS_CHAT_ID`. Prefer n8n's built-in credential store
over raw env vars for anything secret once you're past local testing —
these templates use env vars for simplicity in the Phase 1 scaffold.
