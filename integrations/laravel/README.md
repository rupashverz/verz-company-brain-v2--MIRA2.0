# Laravel integration

Laravel stays the operational system of record for clients, projects and
maintenance plans. The Company Brain does **not** query Laravel's database
directly — it receives a synced, read-optimized copy over HTTP, so the Brain
can be down, slow, or wrong without ever putting Laravel at risk.

## Direction of sync

```
Laravel  --push-->  POST /api/integrations/laravel/sync  -->  Supabase (Company Brain)
```

Laravel pushes rather than Company Brain pulling, because Laravel already
has reliable model events (`Client::created`, `Client::updated`, etc.) to
hang a sync job off, and it avoids exposing Laravel's database to another
service.

## What to build in Laravel

1. **`VerzBrainSyncController`** (stub in this folder) — a controller/command
   that batches active clients + their websites and POSTs them to the Brain's
   `/api/integrations/laravel/sync` endpoint. Start with a scheduled job
   (e.g. every 15 minutes via Laravel's scheduler) rather than real-time
   events — simpler, and Phase 1 doesn't need sub-minute freshness.
2. **A service token** — generate a long random token, set it as
   `LARAVEL_API_TOKEN` in the Brain's environment, and send it as
   `Authorization: Bearer <token>` on every sync request.
3. **A stable external id** — the Brain matches records by
   `laravel_client_id` / `laravel_project_id`. Use Laravel's own primary key
   (or a UUID column if you have one) — whatever it is, it must never change
   for a given record.

## What NOT to do in Phase 1

- Don't build write-back (Brain → Laravel) yet. Phase 1 is read-only sync;
  write-back is a deliberate, later decision once the schema has proven
  itself, since Laravel remains the source of truth.
- Don't sync historical/archived clients on day one — start with active
  maintenance clients only, to keep the first sync small and easy to verify
  by hand.

## Fields to include in the sync payload

At minimum, matching `apps/web/app/api/integrations/laravel/sync/route.ts`:

- Clients: `laravel_client_id`, `name`, `company_registration`, `status`
- Websites: `laravel_project_id`, `laravel_client_id`, `name`, `primary_url`,
  `technology`, `status`

Extend the payload (and the corresponding Supabase upsert) as more fields —
domains, hosting, maintenance plans — get their own Laravel-side source of
truth confirmed.
