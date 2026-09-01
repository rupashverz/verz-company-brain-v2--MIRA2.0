-- Verz Company Brain — 0195: drop the second thing 0193 left behind.
--
-- 0194 removed the unique index 0193 added to 0075's table. This removes the
-- other statement that did not skip: an `updated_at` trigger.
--
-- ── A LANDMINE RATHER THAN A BREAK, WHICH IS WHY IT NEEDED LOOKING FOR ───
--
-- 0193 assumed a table it had written itself, with an `updated_at` column.
-- The real table — 0075's — has `id, screen, name, params, created_by,
-- created_at` and no `updated_at`, because it was created after 0001's loop
-- and nothing has ever updated a saved view. So the trigger was attached for a
-- column that does not exist:
--
--   UPDATE saved_views ... -> 42703: record "new" has no field "updated_at"
--
-- **Nothing is broken today.** 0075's route inserts and deletes and never
-- updates, so no user path reaches it. That is exactly what makes it worth
-- removing now rather than later: the first person to add "rename this view" —
-- an obvious, small, entirely reasonable change — would have met an error
-- about a column they never mentioned, in a table they did not write, from a
-- trigger no migration they were reading had put there.
--
-- Found by asking what ELSE 0193 ran, after the index turned up. One
-- unnoticed statement in a mistaken migration is rarely the only one.

drop trigger if exists trg_set_updated_at on public.saved_views;

do $$
declare
  v_id uuid;
begin
  if exists (
    select 1 from pg_trigger
     where tgrelid = 'public.saved_views'::regclass
       and tgname = 'trg_set_updated_at'
       and not tgisinternal
  ) then
    raise exception '0195: the trigger is still attached.';
  end if;

  -- PROVE IT, rather than trusting the catalogue: insert, update, delete.
  -- The UPDATE is the statement that failed before this migration, and a check
  -- that only read pg_trigger would pass against a trigger recreated under
  -- another name.
  insert into public.saved_views (screen, name, params)
       values ('__0195_probe__', 'probe', 'a=1')
    returning id into v_id;
  update public.saved_views set name = 'probe2' where id = v_id;
  delete from public.saved_views where id = v_id;
end
$$;
