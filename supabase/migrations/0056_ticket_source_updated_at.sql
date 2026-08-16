-- 0056 — `tickets.updated_at` has never meant what the sync thinks it means.
--
-- `sync-freshdesk.mjs` writes `updated_at: t.updated_at`, intending to mirror
-- when Freshdesk last touched the ticket. It never landed. `trg_set_updated_at`
-- (0001, re-applied to tickets in 0002) fires BEFORE UPDATE and overwrites it
-- with `now()`, so the column has always meant "when we last wrote this row"
-- and Freshdesk's real update time was discarded on arrival.
--
-- Two consequences, and the second is the one that showed up first.
--
-- 1. NOBODY CAN ASK WHEN A TICKET LAST CHANGED. Every row says "last night",
--    because that is when the sync ran. The one question the column exists to
--    answer is the one it cannot.
--
-- 2. EVERY ROW DIFFERS EVERY NIGHT. Comparing two backups a day apart, 29,966
--    of 30,005 tickets had changed and `updated_at` was the ONLY field that
--    differed on any of them. The sync rewrites ~15,000 rows a night without
--    changing a single piece of ticket data — write load, WAL, and a backup
--    diff that makes the largest table look completely rewritten daily.
--
-- The trigger is not the bug and stays. "When did WE last write this row" is a
-- reasonable thing for `updated_at` to mean, and it is what it means on every
-- other table here. What was missing is somewhere to put the SOURCE's timestamp
-- — the same split already made for `knowledge_documents.source_synced_at` in
-- 0052, for the same reason.
--
-- NOT BACKFILLABLE. The original values were overwritten as each row arrived
-- and exist only in Freshdesk. New and re-synced tickets will carry it; older
-- rows stay NULL, which is honest — a wrong timestamp would be worse than a
-- missing one, and this is a column people will use to decide whether a ticket
-- is stale.

alter table tickets
  add column if not exists source_updated_at timestamptz;

create index if not exists idx_tickets_source_updated
  on tickets (source_updated_at desc nulls last);

comment on column tickets.source_updated_at is
  'When FRESHDESK last updated this ticket. Distinct from updated_at, which the set_updated_at trigger sets to now() on every write and therefore means "when we last synced it". NULL on rows that predate 2026-08-16 — the original values were overwritten on arrival and only exist in Freshdesk.';
