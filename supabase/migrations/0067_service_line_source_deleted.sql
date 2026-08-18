-- 0067 — a Lark record deleted at source stops being a live renewal, 2026-08-18.
--
-- `sync-lark.mjs` only ever upserts. It has no concept of a record that used
-- to be in the Base and no longer is, so such a row keeps its last-known
-- values forever and is indistinguishable from a live one. Measured today:
--
--   19 consecutive sync runs, 2026-08-14 to 2026-08-17 01:33, each wrote
--   exactly 6,211 service lines (audit_logs.metadata.serviceLinesUpserted).
--   Both runs today wrote exactly 5,211. 1,000 rows kept synced_at 2026-08-17
--   and stayed live in the Brain.
--
-- WHAT ACTUALLY HAPPENED TO THOSE 1,000, established before writing any of
-- this, because "deleted" was only one of four candidate explanations:
--
--   NOT pagination.   `+record-list --offset 5211` returns 0 rows, has_more
--                     false, and every page of the real fetch terminated
--                     naturally.
--   NOT a moved table. `+table-list` shows the Base holds ONE table
--                     (tblXOwOgQnqtrMxs) and reports records_count 5211 —
--                     the table's own metadata, not a paginated tally.
--   NOT the bot's view. `+record-get` on sampled ids returns "Record not
--                     found" under the BOT identity *and* under Rupash's own
--                     user identity, which holds base:record:read directly.
--                     A view filter or a role restriction would hide rows
--                     from one identity, not from both.
--   DELETED at source, between 2026-08-17 01:33 and 2026-08-18 09:01.
--
-- And it was housekeeping, not an accident. Of the 1,000: zero are Active
-- (665 Expired, 335 with no status), zero carry an expiry later than 2024,
-- and 596 have a parent that also went — whole dead client families removed
-- together. Someone cleared out lines that had been dead for a year or more.
--
-- WHY `source_deleted_at` AND NOT THE 0062 `deleted_at` / `deleted_by` PAIR.
-- 0062's columns mean "a person used the console's delete button; it is in
-- the trash and they can restore it". None of that is true here. No employee
-- did this, so `deleted_by` would be permanently null; and a Restore button
-- would be a lie, because the next sync would re-tombstone the row within
-- hours. This is the same fact `tickets.source_updated_at` (0056) and
-- `knowledge_documents.source_synced_at` (0052) record: something the SOURCE
-- did, kept separate from anything we did. Same split, third table.
--
-- THE COLUMN IS THE EASY HALF. 0062's lesson was that a soft delete which
-- only hides rows from one screen is worse than the hard delete it replaced,
-- because the read paths keep serving them. Here the read paths are what the
-- bug is: `v_service_expiry` feeds BOTH MIRA's `expiring_services` tool and
-- the 08:00 morning digest (automation/n8n/workflows/01-morning-expiry-
-- digest.json queries the view over PostgREST). So the filter goes in the
-- view, once, and both callers inherit it — rather than each caller
-- remembering, which is how one question starts getting two answers.
--
-- NOTHING IS DELETED HERE. CP0 in docs/SYNC_RUNBOOK.md — history is never
-- collapsed — and a line that Verz billed for is history whatever Lark now
-- says. The row keeps every value it had; it stops counting as a renewal.
--
-- NO BACKFILL IN THIS MIGRATION. The 1,000 are marked by the next sync run,
-- which confirms each one absent against Lark individually before writing
-- (see the tombstone pass in sync-lark.mjs). Hardcoding a `synced_at` date
-- here would assert from a timestamp what that pass establishes by asking.

alter table public.service_lines
  add column if not exists source_deleted_at timestamptz;

comment on column public.service_lines.source_deleted_at is
  'When a full Lark sync first found this record absent from the Base, having confirmed the absence with a direct +record-get rather than inferring it from the row being missing off a paginated list. Non-null means the line no longer exists at source: excluded from v_service_expiry and from client_360''s renewal buckets, never deleted, and cleared automatically if the record reappears. Distinct from anything a person did — no console action sets this.';

-- The hot path is "live lines only", and tombstones are expected to stay a
-- small minority, so the partial index carries the same predicate the view
-- and client360 filter on. Mirrors knowledge_documents_live_idx (0062).
create index if not exists service_lines_live_expiry_idx
  on public.service_lines (expires_at)
  where source_deleted_at is null;

-- ---------------------------------------------------------------------------
-- The read path, redefined with the tombstone filter in it
-- ---------------------------------------------------------------------------
--
-- Body is 0025's verbatim plus one predicate. Kept identical otherwise on
-- purpose: the Asia/Singapore pinning of "today" is load-bearing and has its
-- own migration explaining why, and rewriting a view while adding a filter is
-- how such a thing quietly disappears.
drop view if exists v_service_expiry;

create view v_service_expiry with (security_invoker = true) as
select
  sl.id,
  sl.client_id,
  c.name                                   as client_name,
  sl.line_type,
  sl.description,
  sl.provider,
  coalesce(w.domain, sl.domain_linked, sl.domain_from_description) as domain,
  sl.start_date,
  sl.expires_at,
  -- now() is timestamptz, so "at time zone 'Asia/Singapore'" converts the
  -- instant into Singapore wall-clock time; the ::date then takes Singapore's
  -- calendar day. Not current_date, which is the session's.
  (sl.expires_at - (now() at time zone 'Asia/Singapore')::date) as days_until_expiry,
  sl.status,
  sl.renew_note,
  sl.price,
  sl.currency,
  sl.years_purchased
from service_lines sl
left join clients c  on c.id = sl.client_id
left join websites w on w.id = sl.website_id
where sl.expires_at is not null
  and sl.source_deleted_at is null;

comment on view v_service_expiry is
  'One row per dated, STILL-PRESENT-IN-LARK domain/hosting/SSL/CDN line with client name, domain and days_until_expiry, where "today" is Singapore''s date, not the database session''s. Lines deleted at source are excluded (0067) — the single filter both MIRA''s expiring_services tool and the 08:00 digest inherit, so a renewal cannot be reported by one and not the other. Lark''s reminder columns are not surfaced — ten were deleted at source (0019) and the remaining three are unused by the business. renew_note is the signal of where a renewal conversation stands.';
