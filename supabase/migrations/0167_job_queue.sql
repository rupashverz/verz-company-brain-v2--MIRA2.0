-- Verz Company Brain — 0167: jobs — the async work queue for 16.D.5.
--
-- WHY THIS EXISTS. Vercel's ceiling is 120s (measured 2026-08-20 from a real
-- `Vercel Runtime Timeout Error`, §3.5.1), and the task lane is defined as
-- "multi-step · async · minutes acceptable". Two real jobs need a home off
-- serverless: long multi-agent work, and the Laravel sync, which cannot run on
-- a GitHub runner because that MySQL host whitelists source IPs and a runner
-- gets a fresh one every run.
--
-- WHY A TABLE AND NOT pgmq / BullMQ / Temporal. The ADR's own line: "jobs are
-- rows; the consumer is small". Redis is a second datastore to run, secure and
-- back up for a queue that will carry tens of jobs a day; Temporal is a
-- cluster. Postgres is already here, already in the nightly backup, and
-- already the system of record — the same reasoning that kept the answer cache
-- and tool_calls in it.
--
-- THE QUESTION LANE NEVER TOUCHES THIS TABLE. ADR §15.2 rejected "everything
-- on one VPS" because it would move the ~95% of traffic that is questions off
-- serverless onto one box that is a single point of failure. This queue is the
-- task lane only. If the worker host dies, queued work stalls and MIRA keeps
-- answering. That property is what makes it safe to share the host with an
-- unrelated project, so it is a rule about what may be enqueued rather than an
-- observation about today's two jobs.
--
-- ── FOUR STATES, AND WHY NOT FIVE ───────────────────────────────────────────
--
--   pending → running → succeeded
--                    ↘  pending (retry, with backoff)
--                    ↘  dead    (attempts exhausted)
--
-- There is deliberately NO separate 'failed' resting state. A failure is
-- either going to be retried, in which case the row is `pending` and the claim
-- query must see it, or it is not, in which case it is `dead`. A third name
-- for "failed, but we mean it this time" is a state two readers would
-- eventually disagree about — the same reason `hasGaps` was split in 16.F.23
-- rather than given one more meaning.
--
-- ── HOW TWO WORKERS ARE STOPPED FROM TAKING ONE JOB ─────────────────────────
--
-- `for update skip locked` inside the sub-select, with the UPDATE that sets
-- `running` in the SAME statement. The lock is taken and the status changed
-- atomically; a second worker arriving mid-transaction does not block waiting
-- on the row — which would serialise every worker behind the slowest claim —
-- it skips it and takes the next one.
--
-- The naive version — SELECT a pending row, then UPDATE it — is two round
-- trips with a window in between, and two workers reading in that window both
-- proceed. `evals/job-queue.mjs` implements that naive claim alongside this one
-- and demonstrates it double-claiming under concurrency, so the concurrency
-- assertion is proven able to FAIL. A check that cannot fail is worse than no
-- check.
--
-- ── ATTEMPTS ARE COUNTED AT CLAIM, NOT AT FAILURE ───────────────────────────
--
-- Deliberate, and the more important of the two options. A worker that is
-- OOM-killed or loses power never reports anything, so counting at failure
-- would let a job that reliably kills its worker retry forever. On a box shared
-- with another project, "a container died" is a case to design for rather than
-- an edge case. Counting at claim puts every delivery on the record whether or
-- not anyone lived to describe it.
--
-- ── THE LEASE IS WHAT MAKES A DEAD WORKER RECOVERABLE ───────────────────────
--
-- A claimed row is hidden from other workers only until `lease_expires_at`.
-- `reap_expired_jobs()` returns anything past it. Without a lease, a worker
-- dying mid-job strands that job in `running` forever — silently, because
-- nothing errors. The lease is set per claim rather than by a column default
-- because the Laravel sync and a multi-agent task are minutes apart in shape.

create table jobs (
  id uuid primary key default gen_random_uuid(),

  -- What to run. A plain string, not an enum: a new job kind should be a new
  -- worker branch and a row, never a migration.
  kind    text  not null,
  payload jsonb not null default '{}'::jsonb,

  status text not null default 'pending'
    check (status in ('pending', 'running', 'succeeded', 'dead')),

  attempts     integer not null default 0,
  max_attempts integer not null default 5 check (max_attempts >= 1),

  -- When this becomes claimable. Also the retry-backoff mechanism: a failed
  -- job returns to `pending` with run_after in the future.
  run_after timestamptz not null default now(),

  -- The lease. All three move together or not at all — see the constraint.
  locked_by        text,
  locked_at        timestamptz,
  lease_expires_at timestamptz,

  last_error text,
  result     jsonb,

  -- Idempotency. Unique only while the job is OUTSTANDING (see the partial
  -- index below), so "sync Laravel" can be enqueued again tomorrow but not
  -- twice while one is already waiting or running.
  dedupe_key text,

  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  finished_at timestamptz,

  -- A running row holds a complete lease; a row that is not running holds
  -- none. Half a lease is the state that makes a reaper ambiguous.
  constraint jobs_lease_matches_status check (
    (status = 'running'
      and locked_by is not null
      and locked_at is not null
      and lease_expires_at is not null)
    or (status <> 'running'
      and locked_by is null
      and locked_at is null
      and lease_expires_at is null)
  ),

  -- A finished row says when; an unfinished one must not claim to have.
  constraint jobs_finished_matches_status check (
    (status in ('succeeded', 'dead') and finished_at is not null)
    or (status in ('pending', 'running') and finished_at is null)
  )
);

comment on table jobs is
  '16.D.5 - the async work queue. Task lane only: nothing that answers a question may be enqueued here, because the worker host is a single point of failure and the question lane deliberately is not. Claim with claim_job(), never by hand.';
comment on column jobs.attempts is
  'Incremented at CLAIM, not at failure, so a job that kills its worker without reporting still exhausts max_attempts instead of retrying forever.';
comment on column jobs.lease_expires_at is
  'A claimed row is hidden from other workers only until this instant. reap_expired_jobs() returns anything past it; without it a dead worker strands a job in running forever, silently.';

-- The claim path. Partial, because only pending rows are ever claimed and this
-- table will be mostly finished rows.
create index jobs_claimable_idx on jobs (run_after, created_at) where status = 'pending';

-- The reaper's path.
create index jobs_lease_idx on jobs (lease_expires_at) where status = 'running';

-- Idempotency, scoped to outstanding work only.
create unique index jobs_dedupe_outstanding_idx
  on jobs (dedupe_key)
  where dedupe_key is not null and status in ('pending', 'running');

-- SAME POLICY SHAPE AS EVERY OTHER TABLE IN THIS SCHEMA (0004/0029, restated
-- at 0080, and the reason 0080 had to exist at all): RLS on, one select policy
-- for authenticated, NO insert/update/delete policy — writes go through the
-- service role only, which is what the worker and the API layer already use.
alter table jobs enable row level security;

create policy "jobs readable by authenticated"
  on jobs for select
  to authenticated
  using (true);


-- ── THE ONLY SUPPORTED WAY TO TAKE WORK ─────────────────────────────────────
--
-- These four functions are the queue's entire write surface. They exist as
-- functions rather than as SQL the worker composes so that the claim semantics
-- live in exactly ONE place. A second copy of "which row is next, and how is it
-- locked" in a worker written six months from now is the two-places-that-
-- disagree failure this codebase keeps re-learning.

create or replace function public.claim_job(
  p_worker        text,
  p_lease_seconds integer default 300,
  p_kinds         text[] default null
)
returns jobs
language plpgsql
volatile
as $$
declare
  v_job jobs;
begin
  if p_worker is null or length(trim(p_worker)) = 0 then
    raise exception 'claim_job: p_worker is required — an unattributed lease cannot be reaped or debugged';
  end if;
  if p_lease_seconds < 1 then
    raise exception 'claim_job: p_lease_seconds must be >= 1, got %', p_lease_seconds;
  end if;

  update jobs j
     set status           = 'running',
         attempts         = j.attempts + 1,
         locked_by        = p_worker,
         locked_at        = now(),
         lease_expires_at = now() + make_interval(secs => p_lease_seconds),
         updated_at       = now()
   where j.id = (
           select c.id
             from jobs c
            where c.status = 'pending'
              and c.run_after <= now()
              and (p_kinds is null or c.kind = any (p_kinds))
            order by c.run_after, c.created_at
            for update skip locked
            limit 1
         )
  returning j.* into v_job;

  -- NULL means "nothing to do", which is the common case and not an error.
  return v_job;
end;
$$;

comment on function public.claim_job(text, integer, text[]) is
  'Atomically take the next due job. for-update-skip-locked, so concurrent workers never take the same row and never block on each other. Returns NULL when nothing is due. Increments attempts - see the table comment for why at claim.';


create or replace function public.complete_job(
  p_id     uuid,
  p_result jsonb default null
)
returns jobs
language plpgsql
volatile
as $$
declare
  v_job jobs;
begin
  update jobs
     set status           = 'succeeded',
         result           = p_result,
         locked_by        = null,
         locked_at        = null,
         lease_expires_at = null,
         last_error       = null,
         finished_at      = now(),
         updated_at       = now()
   where id = p_id
     and status = 'running'
  returning * into v_job;

  -- Refusing rather than silently doing nothing. A worker completing a job it
  -- no longer holds means its lease expired and someone else may already be
  -- running it - the one case where "no rows updated" must not look like
  -- success.
  if v_job.id is null then
    raise exception 'complete_job: % is not running (already finished, reaped, or never claimed)', p_id;
  end if;

  return v_job;
end;
$$;


create or replace function public.fail_job(
  p_id              uuid,
  p_error           text,
  p_retry_in_seconds integer default 60
)
returns jobs
language plpgsql
volatile
as $$
declare
  v_job jobs;
begin
  update jobs j
     set status = case
                    when j.attempts >= j.max_attempts then 'dead'
                    else 'pending'
                  end,
         run_after = case
                       when j.attempts >= j.max_attempts then j.run_after
                       else now() + make_interval(secs => greatest(p_retry_in_seconds, 0))
                     end,
         finished_at = case
                         when j.attempts >= j.max_attempts then now()
                         else null
                       end,
         last_error       = p_error,
         locked_by        = null,
         locked_at        = null,
         lease_expires_at = null,
         updated_at       = now()
   where j.id = p_id
     and j.status = 'running'
  returning j.* into v_job;

  if v_job.id is null then
    raise exception 'fail_job: % is not running (already finished, reaped, or never claimed)', p_id;
  end if;

  return v_job;
end;
$$;

comment on function public.fail_job(uuid, text, integer) is
  'Report a failure. Retries with backoff until attempts reaches max_attempts, then dead. There is no separate failed state - see the table header.';


create or replace function public.reap_expired_jobs()
returns setof jobs
language sql
volatile
as $$
  update jobs j
     set status = case
                    when j.attempts >= j.max_attempts then 'dead'
                    else 'pending'
                  end,
         finished_at = case
                         when j.attempts >= j.max_attempts then now()
                         else null
                       end,
         last_error = coalesce(j.last_error, '')
                      || case when j.last_error is null then '' else ' | ' end
                      || 'lease expired at ' || j.lease_expires_at::text
                      || ' (worker ' || coalesce(j.locked_by, 'unknown') || ' never reported)',
         locked_by        = null,
         locked_at        = null,
         lease_expires_at = null,
         updated_at       = now()
   where j.status = 'running'
     and j.lease_expires_at < now()
  returning j.*;
$$;

comment on function public.reap_expired_jobs() is
  'Return jobs whose worker died mid-run. Without this a crashed worker strands a job in running forever and nothing errors. Records WHY on last_error so an expired lease is distinguishable from a reported failure.';


do $$
begin
  if not exists (
    select 1 from information_schema.tables where table_name = 'jobs'
  ) then
    raise exception '0167: jobs did not attach.';
  end if;

  if not exists (
    select 1 from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where c.relname = 'jobs' and n.nspname = 'public' and c.relrowsecurity
  ) then
    raise exception '0167: RLS did not enable on jobs.';
  end if;

  if not exists (
    select 1 from information_schema.check_constraints
     where constraint_name = 'jobs_lease_matches_status'
  ) then
    raise exception '0167: jobs_lease_matches_status constraint did not attach.';
  end if;

  if not exists (
    select 1 from pg_indexes
     where indexname = 'jobs_dedupe_outstanding_idx'
  ) then
    raise exception '0167: jobs_dedupe_outstanding_idx did not attach — double-enqueue would be possible.';
  end if;

  -- Each of the four, by name and argument list, so a rename cannot pass.
  if to_regprocedure('public.claim_job(text, integer, text[])') is null
     or to_regprocedure('public.complete_job(uuid, jsonb)') is null
     or to_regprocedure('public.fail_job(uuid, text, integer)') is null
     or to_regprocedure('public.reap_expired_jobs()') is null
  then
    raise exception '0167: one or more queue functions did not attach.';
  end if;
end
$$;
