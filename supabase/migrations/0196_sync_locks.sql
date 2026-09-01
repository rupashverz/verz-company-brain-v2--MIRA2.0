-- Verz Company Brain — 0196: one run of a sync at a time, whoever started it.
--
-- Roadmap 2.4.5.3 / 2.5.1.3 / 2.10.4.1 — "run a sync from the UI" — needs this
-- BEFORE the button exists, and the reason is already written down twice.
--
-- ── THE HAZARD IS NOT TWO BUTTON PRESSES, IT IS THE BUTTON AND CRON ────────
--
-- `/api/admin/connections` already dedupes repeat presses inside a minute, so
-- the queue cannot fill with forty identical jobs. What it cannot see is the
-- host's crontab: `docker compose run --rm brain-sync node scripts/sync-
-- laravel.mjs` at 02:15, a different process in a different container with no
-- row in `jobs` at all. Somebody pressing "run now" at 02:16 gets two Laravel
-- syncs writing the same tables at once.
--
-- Migration 0029's own header says what that costs, about a different cause:
--
--   "Two assistants each running their own Laravel sync would query the same
--    rows twice a night into the same tables and race on the same read-then-
--    write client resolution — a bug this project has already fixed once and
--    should not reintroduce for tidiness."
--
-- The read-then-write is real and CLAUDE.md records it: both syncs read the
-- existing clients, decide which are missing, and insert. Two readers that
-- each see a client absent each create it, and the duplicate that results is
-- the exact shape the merge scripts spent two days undoing.
--
-- ── WHY A LEASE ROW AND NOT `pg_advisory_lock` ────────────────────────────
--
-- An advisory lock is held by a SESSION. Every caller here reaches Postgres
-- through PostgREST, which pools and reuses connections and gives no caller a
-- session it owns — so an advisory lock would either be released under the
-- holder's feet or leak onto a pooled connection serving somebody else. A row
-- with an expiry is the same shape `claim_job` (0167) already uses for exactly
-- this reason, and it recovers from a crashed holder with nobody intervening.
--
-- ── IT FAILS OPEN, DELIBERATELY, AND THAT IS THE WHOLE RISK BUDGET ────────
--
-- The callers treat an ERROR from this function as permission to proceed. A
-- sync that silently stops running because its bookkeeping table was
-- unreachable is worse than a rare double-run: the double-run is visible in
-- the data and repairable, and the silence is neither. Same rule as
-- `recordRun` never throwing. What it does NOT fail open on is a lock that is
-- genuinely held — that answer is `acquired: false`, and the caller stops.

create table if not exists public.sync_locks (
  connection_key text primary key references public.connections(key) on delete cascade,
  holder         text not null,
  acquired_at    timestamptz not null default now(),
  -- The backstop, not the mechanism: holders release explicitly. This is what
  -- unblocks the next scheduled run after a SIGKILL, so it must exceed the
  -- worst real run rather than the typical one. MEASURED from
  -- `connection_runs`, 80 runs: freshdesk max 452s, lark 67s, lark_directory
  -- 64s, laravel 15s. Thirty minutes is four times the worst observed, and a
  -- caller may ask for longer when it knows it needs it — a first Freshdesk
  -- backfill is hours, not minutes, and is not the nightly shape.
  expires_at     timestamptz not null
);

comment on table public.sync_locks is
  'One in-flight run per connection, shared by the console button and the host crontab (roadmap 2.4.5.3). A lease row rather than pg_advisory_lock because every caller reaches Postgres through PostgREST and owns no session.';

-- RLS on with no policy: reachable only through the service role, like every
-- other console-owned table here. A new table shipping with RLS off and an
-- anon key in the browser is the gap the Supabase RLS sweeps record.
alter table public.sync_locks enable row level security;

-- Take the lock, or report who holds it. Returns
-- { acquired, holder, since, expires_at }.
--
-- ATOMIC IN ONE STATEMENT. The obvious implementation — select, decide,
-- insert — is the read-then-write race this function exists to prevent,
-- recreated inside the thing preventing it. `on conflict do update ... where`
-- lets Postgres do the deciding: the update fires only for an expired row, and
-- `returning` then says whether the row is ours.
create or replace function public.acquire_sync_lock(
  p_key           text,
  p_holder        text,
  p_lease_seconds int default 1800
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.sync_locks;
begin
  if p_holder is null or btrim(p_holder) = '' then
    raise exception 'acquire_sync_lock needs a holder: a lease nobody can be traced to cannot be released or debugged';
  end if;

  insert into public.sync_locks (connection_key, holder, acquired_at, expires_at)
       values (p_key, p_holder, now(), now() + make_interval(secs => greatest(p_lease_seconds, 30)))
  on conflict (connection_key) do update
          set holder      = excluded.holder,
              acquired_at = excluded.acquired_at,
              expires_at  = excluded.expires_at
        where public.sync_locks.expires_at < now()
    returning * into v_row;

  -- No row came back: the ON CONFLICT ... WHERE did not fire, so somebody
  -- else's lease is still live. Read it to say WHO, because "another run is in
  -- progress" without a name is the kind of message that sends a person
  -- looking in the wrong place.
  if v_row.connection_key is null then
    select * into v_row from public.sync_locks where connection_key = p_key;
    return jsonb_build_object(
      'acquired', false,
      'holder', v_row.holder,
      'since', v_row.acquired_at,
      'expires_at', v_row.expires_at
    );
  end if;

  return jsonb_build_object(
    'acquired', true,
    'holder', v_row.holder,
    'since', v_row.acquired_at,
    'expires_at', v_row.expires_at
  );
end
$$;

-- Give it back.
--
-- ONLY THE HOLDER MAY RELEASE, which is why this takes p_holder as well as the
-- key. A stale process finishing late must not delete the lease of the run
-- that took over after its own expired — that would hand the connection to a
-- third caller while the second is still writing.
create or replace function public.release_sync_lock(p_key text, p_holder text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted int;
begin
  delete from public.sync_locks
   where connection_key = p_key
     and holder = p_holder;
  get diagnostics v_deleted = row_count;
  return v_deleted > 0;
end
$$;

revoke all on function public.acquire_sync_lock(text, text, int) from public, anon, authenticated;
revoke all on function public.release_sync_lock(text, text)      from public, anon, authenticated;
grant execute on function public.acquire_sync_lock(text, text, int) to service_role;
grant execute on function public.release_sync_lock(text, text)      to service_role;

-- PROVE IT, rather than trusting that it reads correctly. Four properties, and
-- the second is the whole reason the migration exists.
do $$
declare
  v_a jsonb;
  v_b jsonb;
begin
  perform public.release_sync_lock('laravel', '__probe_a__');
  perform public.release_sync_lock('laravel', '__probe_b__');
  delete from public.sync_locks where connection_key = 'laravel' and holder like '__probe%';

  v_a := public.acquire_sync_lock('laravel', '__probe_a__', 300);
  if not (v_a->>'acquired')::boolean then
    raise exception '0196: a free connection refused the lock (holder %)', v_a->>'holder';
  end if;

  v_b := public.acquire_sync_lock('laravel', '__probe_b__', 300);
  if (v_b->>'acquired')::boolean then
    raise exception '0196: a SECOND holder took a live lock — the whole point of this migration';
  end if;
  if v_b->>'holder' is distinct from '__probe_a__' then
    raise exception '0196: the refusal did not name the real holder (said %)', v_b->>'holder';
  end if;

  if public.release_sync_lock('laravel', '__probe_b__') then
    raise exception '0196: a non-holder released somebody else''s lock';
  end if;
  if not public.release_sync_lock('laravel', '__probe_a__') then
    raise exception '0196: the holder could not release its own lock';
  end if;

  -- And an EXPIRED lease must be takeable, or the first crash blocks that
  -- connection until a person notices. Written directly, because waiting
  -- thirty minutes inside a migration is not an option.
  insert into public.sync_locks (connection_key, holder, acquired_at, expires_at)
       values ('laravel', '__probe_dead__', now() - interval '2 hours', now() - interval '1 hour');
  v_a := public.acquire_sync_lock('laravel', '__probe_a__', 300);
  if not (v_a->>'acquired')::boolean then
    raise exception '0196: an EXPIRED lease still blocked a new run';
  end if;
  perform public.release_sync_lock('laravel', '__probe_a__');
end
$$;
