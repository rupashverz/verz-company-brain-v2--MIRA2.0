-- Verz Company Brain — 0168: claim_job returns NO ROW when there is no work,
-- instead of a row of NULLs.
--
-- 0167 declared `claim_job(...) returns jobs` in plpgsql. When the UPDATE
-- matches nothing, `v_job` is never assigned, and `return v_job` hands back a
-- COMPOSITE OF NULLS rather than nothing. Over PostgREST that arrives as:
--
--   {"id":null,"kind":null,"status":null, ...}
--
-- which is a truthy JavaScript object. A worker written the obvious way —
--
--   const job = await claim();
--   if (job) { run(job); }
--
-- would take that as work and try to run a job with a null id, forever, as
-- fast as it could poll. An idle queue would look like a busy one.
--
-- THIS IS THE FAILURE THE 0167 HEADER ITSELF PREACHES AGAINST, in the file
-- that introduced it: "absence of a result is always visible as its own state,
-- never silently equivalent to zero results existing". The same shape as
-- PostgREST answering a bad column list with nothing, and as `tool_calls`
-- needing `result_rows` to tell an erroring tool from an empty one. Writing it
-- down did not prevent it; running the suite did.
--
-- FOUND BY THE EVAL, ON ITS FIRST RUN AGAINST A REAL DATABASE, in three
-- separate assertions that all looked like different problems:
--   "a second worker finds nothing"                    (section 1)
--   "a dead job is never handed out again"             (section 6)
--   "a job backed off by an hour is not claimable now" (section 7)
-- One cause, three symptoms — which is itself the argument for asserting the
-- ABSENCE explicitly in three places rather than trusting it once.
--
-- THE FIX IS `returns setof jobs`, so "nothing to do" is ZERO ROWS: `[]` over
-- PostgREST, falsy after `data[0] ?? null`, and impossible to mistake for a
-- job. `reap_expired_jobs()` was already `setof` and never had this problem,
-- which is the consistency argument as well as the correctness one.
--
-- `complete_job` and `fail_job` keep `returns jobs`: both RAISE when they match
-- no row, so neither can reach the return with an unassigned record. That is
-- deliberate and different — for those two, "no row" means a worker is
-- reporting on a job it no longer holds, which must be loud rather than empty.

drop function if exists public.claim_job(text, integer, text[]);

create or replace function public.claim_job(
  p_worker        text,
  p_lease_seconds integer default 300,
  p_kinds         text[] default null
)
returns setof jobs
language plpgsql
volatile
as $$
begin
  if p_worker is null or length(trim(p_worker)) = 0 then
    raise exception 'claim_job: p_worker is required — an unattributed lease cannot be reaped or debugged';
  end if;
  if p_lease_seconds < 1 then
    raise exception 'claim_job: p_lease_seconds must be >= 1, got %', p_lease_seconds;
  end if;

  return query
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
  returning j.*;
end;
$$;

comment on function public.claim_job(text, integer, text[]) is
  'Atomically take the next due job. for-update-skip-locked, so concurrent workers never take the same row and never block on each other. Returns ZERO ROWS when nothing is due - never a row of nulls, which a caller would read as work (0168). Increments attempts; see the jobs table comment for why at claim.';

do $$
begin
  if to_regprocedure('public.claim_job(text, integer, text[])') is null then
    raise exception '0168: claim_job did not reattach.';
  end if;

  -- It must be SET-RETURNING now. `proretset` is the column that says so, and
  -- checking it is the difference between asserting the function exists and
  -- asserting the thing that was actually wrong with it.
  if not exists (
    select 1 from pg_proc
     where oid = to_regprocedure('public.claim_job(text, integer, text[])')
       and proretset
  ) then
    raise exception '0168: claim_job is still scalar-returning — the row-of-nulls bug is not fixed.';
  end if;

  -- And it must answer with NOTHING on an empty queue, proven rather than
  -- assumed: no job can be pending for a kind that cannot exist.
  if exists (
    select 1 from public.claim_job('migration-0168-selftest', 60, array['__no_such_kind__'])
  ) then
    raise exception '0168: claim_job returned a row for a kind with no work.';
  end if;
end
$$;
