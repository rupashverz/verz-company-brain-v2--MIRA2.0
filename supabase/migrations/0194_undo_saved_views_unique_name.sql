-- Verz Company Brain — 0194: undo the unique index 0193 should never have added.
--
-- ── WHAT HAPPENED, BECAUSE THE SHAPE IS THE LESSON ───────────────────────
--
-- Saved views (roadmap 2.11.4.9) were already built, in migration 0075 on
-- 2026-08-19: the table, the API route with its own screen allowlist and audit
-- logging, a `SavedViews` component, and six screens already using it. The
-- roadmap row still said not-started, so on 2026-09-01 I set out to build it
-- again.
--
-- **`create table if not exists` is what hid it.** 0193 declared a table with
-- `query` and `employee_id` columns; the name was taken, so Postgres skipped
-- the CREATE, reported success, and left 0075's table — with `params` and
-- `created_by` — in place. A bare `create table` would have failed loudly and
-- ended the mistake in one line.
--
-- Everything after that inherited the false premise. The one part of 0193 that
-- did NOT skip was its unique index on `(screen, lower(name))`, which landed
-- on the real table and **broke the working feature**: 0075's route INSERTs,
-- so two views with the same name on one screen were legal, and afterwards the
-- second one failed with a raw constraint error. Verified before and after
-- rather than reasoned about.
--
-- ── WHY THE INDEX GOES RATHER THAN THE ROUTE CHANGING ────────────────────
--
-- A unique name per screen is defensible in the abstract — two views called
-- "Unrenewed" is a list nobody can use. It is not defensible as a constraint
-- added underneath a route written to insert, by a migration whose author had
-- not read that route. If the rule is wanted it belongs in a change that also
-- updates the route to upsert and says so; arriving as a surprise 23505 in
-- front of somebody naming a filter is the opposite of that.
--
-- ── AND 0193 IS LEFT APPLIED ─────────────────────────────────────────────
--
-- It ran. Deleting the file would leave the history naming a migration that
-- does not exist, and rewriting its SQL would make the record disagree with
-- what the database did. Its header now carries a correction saying it created
-- no table — the same way CLAUDE.md corrects itself in place, and for the same
-- reason: the wrong version is what the next person needs to know was there.

drop index if exists public.saved_views_screen_name_key;

do $$
begin
  if exists (
    select 1 from pg_indexes
     where schemaname = 'public' and indexname = 'saved_views_screen_name_key'
  ) then
    raise exception '0194: the unique index is still present.';
  end if;

  -- The columns 0075 actually created, asserted — so a future migration that
  -- "adds" this table again fails here rather than silently handing itself
  -- somebody else's schema, which is exactly what went wrong.
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'saved_views' and column_name = 'params'
  ) then
    raise exception '0194: saved_views.params is missing - this is not 0075 table.';
  end if;
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'saved_views' and column_name = 'created_by'
  ) then
    raise exception '0194: saved_views.created_by is missing - this is not 0075 table.';
  end if;
end
$$;
