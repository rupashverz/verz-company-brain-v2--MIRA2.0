-- Verz Company Brain — 0191: the console can pause a door and rename an agent.
--
-- Roadmap 2.4.3.2 and 2.4.1.1.
--
-- ── THIS MIGRATION EXISTS BECAUSE I SHIPPED A BUTTON THAT DID NOT WORK ────
--
-- 16.F.59 added a Pause/Resume control for channels, built on
-- `admin_audited_write` like every other write in the console, and it was
-- committed and deployed without ever being invoked. `npm run build` passed,
-- `eval:admin-auth` passed 95/95, CI passed, the deploy went green — and the
-- first real press would have returned:
--
--   admin_audited_write: status is not a writable field on channels
--
-- **The allowlist was right and the button was wrong.** Nothing was written,
-- which is the allowlist doing precisely the job 0076 built it for. It was
-- found by going to build the NEXT feature and reading
-- `admin_writable_fields` for a different reason.
--
-- The lesson is the one this repository already records about the Lark mention
-- gate: **test the case the control is supposed to LET THROUGH.** Every check
-- that ran tested that the route refuses the wrong caller. None tested that it
-- accepts the right one, and a control that refuses everybody looks identical
-- to a working one until somebody tries.
--
-- ── WHAT IS ADDED, AND WHAT IS DELIBERATELY NOT ───────────────────────────
--
-- `channels.status`       — enforced since 16.0.5. `resolveChannel` refuses a
--                           paused door with `channel_paused`, so this is a
--                           real control with a real reader; only the write
--                           path was missing.
-- `assistants.status`     — enforced in the same function, as
--                           `assistant_paused` / `assistant_retired`.
-- `assistants.name`       — display only, and the thing staff see. Renaming an
-- `assistants.description`  agent is an ordinary console act, not a schema one.
--
-- **`assistants.key` IS NOT ADDED, and never should be.** 0154 made this
-- argument for `models` and it holds identically here: a row's own identity
-- cannot become SETtable through the generic update path, because
-- `admin_audited_write` matches on a `p_where` and then applies `p_set` — a
-- writable `key` would let one row be renamed onto another's identity, and
-- every foreign key pointing at the old value would follow or break. Creating
-- an assistant has its own dedicated function for exactly this reason.
--
-- `department_key` is also left out. Moving an agent between departments
-- changes which grants and sources apply to it; that is a migration of
-- meaning, not an edit of a field, and it should not arrive by way of a text
-- box added for renaming.

insert into public.admin_writable_fields (table_name, column_name) values
  ('channels',   'status'),
  ('assistants', 'status'),
  ('assistants', 'name'),
  ('assistants', 'description')
on conflict do nothing;

do $$
declare
  v_missing text;
begin
  -- Asserted, because the whole point of this migration is that a control
  -- which cannot write looks exactly like one that can until it is tried.
  select string_agg(want.t || '.' || want.c, ', ')
    into v_missing
    from (values
      ('channels','status'),
      ('assistants','status'),
      ('assistants','name'),
      ('assistants','description')
    ) as want(t, c)
   where not exists (
     select 1 from public.admin_writable_fields f
      where f.table_name = want.t and f.column_name = want.c
   );
  if v_missing is not null then
    raise exception '0191: still not writable: %', v_missing;
  end if;

  -- And the one that must NOT be writable. A future migration adding
  -- `assistants.key` here would silently make an agent's identity editable
  -- through the generic path; this fails the moment that happens.
  if exists (
    select 1 from public.admin_writable_fields
     where table_name = 'assistants' and column_name = 'key'
  ) then
    raise exception '0191: assistants.key must never be writable through admin_audited_write.';
  end if;
end
$$;
