-- 0065 — every sync run is kept, not just the latest, 2026-08-18. §2.12.4.
--
-- `connections` carries `last_run_at` / `last_run_status` / `last_run_summary`,
-- written by `recordRun()` at the end of each sync. Three columns, overwritten
-- every run. So the console can answer "how did the Lark sync go?" and cannot
-- answer any of the questions actually asked when something is wrong:
--
--   Has this been failing for a week, or did it fail once at 02:00 today?
--   Did the row count drop suddenly, or has it been drifting for a month?
--   The nightly Freshdesk sync last said 'degraded' — how often does it?
--
-- A single mutable status column can only ever say what is true right now, and
-- "right now" is the one thing you can already see. **The history is where the
-- diagnosis lives**, and it was being thrown away twice a day.
--
-- WHY NOT JUST READ `audit_logs`? Because the syncs already write one row each,
-- with real counts in `metadata` — and using them would have been the cheap
-- answer that quietly loses the important half. An audit row is written by the
-- sync itself, near the end, AFTER the work succeeded. A sync that dies on a
-- connection timeout writes no audit row at all. So the history assembled from
-- `audit_logs` would contain every successful run and none of the failures,
-- which is precisely backwards: it would look complete, it would look healthy,
-- and it would be missing exactly the runs somebody went looking for.
--
-- `recordRun()` is the right place because it ALREADY handles the failure path
-- — `main().catch()` calls it with status 'failed', which is the design note at
-- the top of that file. It is the one point that observes both outcomes.
--
-- APPEND-ONLY, on the 0060 pattern and for a weaker version of the same reason.
-- This is not an audit trail of what a person did; it is a record of what the
-- machine did. But the failure mode is identical — a history that can be edited
-- to look clean is a history nobody can lean on — and the cost of the revoke is
-- nil, since nothing has any reason to update a run that already finished.
--
-- `last_run_*` ON `connections` STAYS. It is denormalised and it is now
-- derivable, which normally argues for dropping it, and the argument loses
-- here: the digest and the Platform list read it once per page, where the
-- alternative is a per-connection lateral join for a value that changes twice
-- a day. Both are written in the same call, so they cannot drift.

create table if not exists public.connection_runs (
  id           uuid primary key default gen_random_uuid(),
  -- Deliberately NOT a foreign key. A run is a historical fact; deleting or
  -- renaming a connection later must not be blocked by, or silently delete,
  -- the record of what it once did. Same reasoning as tool_calls having no FK
  -- to ai_conversations (0049).
  connection_key text not null,
  status       text not null check (status in ('ok', 'degraded', 'failed')),
  summary      text,
  -- Whatever the sync counted, for callers that pass an object. Free-form on
  -- purpose: each sync counts different things, and a fixed column set would
  -- either be mostly null or stop new counts being recorded at all.
  --
  -- TODAY EVERY CALLER PASSES A STRING, and the structured counts already live
  -- in `audit_logs.metadata` — written by the syncs themselves, with real
  -- numbers (serviceLinesUpserted: 6211, flaggedForReview: 10). That is not
  -- worth copying into this table: two places holding the same counts is the
  -- duplication this repo keeps re-learning, and they would drift the first
  -- time one caller was updated and the other was not. The split is
  -- deliberate — **this table is the complete list of runs INCLUDING the ones
  -- that died, and audit_logs is the detail of the ones that finished.** The
  -- console reads both and says which is which.
  details      jsonb,
  -- How long it took. A sync that starts taking four times as long is a
  -- problem before it is a failure, and nothing was measuring it.
  duration_ms  integer,
  created_at   timestamptz not null default now()
);

-- The only query this table serves: one connection, newest first.
create index if not exists connection_runs_key_time_idx
  on public.connection_runs (connection_key, created_at desc);

alter table public.connection_runs enable row level security;

-- Same posture as every other operational table here: reachable through the
-- service role from our own API layer, and not directly by a browser session.
drop policy if exists connection_runs_service_read on public.connection_runs;
create policy connection_runs_service_read
  on public.connection_runs for select
  to service_role
  using (true);

-- Append-only: the boundary, then the explanation. See 0060.
revoke update, delete, truncate on table public.connection_runs from anon, authenticated, service_role;

create or replace function public.connection_runs_are_append_only()
returns trigger
language plpgsql
as $$
begin
  raise exception
    'connection_runs is append-only (migration 0065): % is not permitted. A run that already happened does not change. If a run was recorded wrongly, INSERT a corrected one — the point of this table is that the record of a bad night survives.',
    tg_op;
end;
$$;

drop trigger if exists trg_connection_runs_append_only on public.connection_runs;
create trigger trg_connection_runs_append_only
  before update or delete on public.connection_runs
  for each row execute function public.connection_runs_are_append_only();

comment on table public.connection_runs is
  'One row per sync run, written by scripts/record-run.mjs on both the success and the failure path. Append-only since 0065. connections.last_run_* is the same data denormalised for the list and the digest.';
