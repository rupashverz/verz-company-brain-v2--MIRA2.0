-- ⚠️ CORRECTED 2026-09-01, THE SAME DAY: THIS MIGRATION CREATED NO TABLE.
--
-- Everything below was written without noticing that saved views ALREADY
-- EXISTED — migration 0075, 2026-08-19, with the table, an API route, a
-- component and six screens using it. The roadmap row said not-started, and
-- that was the only thing consulted.
--
-- `create table if not exists` is what hid it: the name was taken, Postgres
-- skipped the CREATE and reported success, so the columns described below
-- (`query`, `employee_id`) were never created. The real table has `params`
-- and `created_by`. A bare `create table` would have failed loudly and ended
-- this in one line.
--
-- The one statement that DID run was the unique index, which landed on the
-- real table and broke the working feature — 0075 inserts, so duplicate names
-- were legal and afterwards failed with a raw 23505. **0194 drops it.**
--
-- Left applied and unedited below, because it ran and a migration is a record
-- of what ran. Read the rest as the mistake it was, not as a description of
-- the schema.
--
-- ═════════════════════════════════════════════════════════════════════════

-- Verz Company Brain — 0193: saved views on the list screens.
--
-- Roadmap 2.11.4.9, whose own text is the design: *"the list state is already
-- in the URL on most screens, so 'my filter' is a bookmark away from being a
-- feature."*
--
-- ── WHY A TABLE RATHER THAN A BOOKMARK, GIVEN THAT SENTENCE ───────────────
--
-- A bookmark already works and is free. What it does not do is show the filter
-- to the person who needs it while they are looking at the screen it belongs
-- to. The gap this closes is not storage, it is DISCOVERY: a saved view
-- appears beside the filters on the page it filters, so the next person to
-- open Renewals sees "expiring, unrenewed" without having to know it exists or
-- have it in their own browser.
--
-- That is also why it is not `localStorage`. A per-browser copy is a bookmark
-- with extra steps — it does not survive a laptop change and nobody else can
-- see it. Rows in Postgres do both.
--
-- ── THE QUERY STRING IS STORED, NOT A PARSED SET OF FILTERS ──────────────
--
-- The list screens already agree on how to read their own state
-- (`readListState`, plus each screen's own `extra` params), so a decomposed
-- copy would be a SECOND definition of what a filter is, and the two would
-- drift the first time a screen gained a parameter. Storing the string means a
-- saved view is exactly the URL that produced it, and a screen that grows a
-- new filter keeps working with no migration here.
--
-- The consequence, stated now rather than discovered later: **a saved view can
-- go stale.** If a filter value stops existing — a status renamed, a
-- department removed — the view still loads and simply matches nothing. That
-- is the same failure a bookmark has, it is visible the moment it is used, and
-- the alternative — validating stored filters against each screen's current
-- vocabulary — would need this table to know every screen's parameters, which
-- is exactly the coupling the string avoids.
--
-- ── OWNERSHIP RECORDED, VISIBILITY SHARED ────────────────────────────────
--
-- `employee_id` records WHO saved it and there is no private flag. This
-- console has one administrator today and a handful later; the useful views
-- are operational ("unrenewed, expiring soon"), not personal, and
-- private-by-default would mean the person who most needs a view is the one
-- who cannot see it. Ownership is kept so a view can be attributed, and so
-- deleting a person does not delete the view the team relies on — hence
-- `on delete set null` rather than cascade.

create table if not exists public.saved_views (
  id          uuid primary key default gen_random_uuid(),
  -- The screen this belongs to, as its base path ("/admin/clients"). A path
  -- rather than an invented screen id: the path is what the view has to be
  -- applied to, so anything else needs a lookup that can be wrong.
  screen      text not null,
  name        text not null,
  -- The query string WITHOUT its leading "?" — "status=lapsed&sort=name".
  -- Empty is legal and means the unfiltered default, which is occasionally
  -- exactly the view somebody wants back.
  query       text not null default '',
  employee_id uuid references public.employees(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- One name per screen, case-insensitively. Saving over an existing name
-- REPLACES that view rather than silently creating a second one with the same
-- label: two rows called "Unrenewed" on one screen is a list nobody can use.
create unique index if not exists saved_views_screen_name_key
  on public.saved_views (screen, lower(name));

create index if not exists saved_views_screen_idx on public.saved_views (screen);

comment on table public.saved_views is
  'Named list-screen filters (roadmap 2.11.4.9). Stores the query string verbatim so a screen that gains a parameter needs no migration here; a view whose filter value no longer exists still loads and matches nothing, exactly as a bookmark would.';

-- The same trigger every other table here uses, so "when did we last write
-- this row" means one thing across the schema.
drop trigger if exists trg_set_updated_at on public.saved_views;
create trigger trg_set_updated_at
  before update on public.saved_views
  for each row execute function public.set_updated_at();

-- RLS on with no policy: reachable only through the service role, which is how
-- every console-owned table here works. A new table shipping with RLS off and
-- an anon key in the browser is the gap recorded in the Supabase RLS sweeps,
-- so it is enabled here and asserted below rather than assumed.
alter table public.saved_views enable row level security;

do $$
begin
  if not exists (select 1 from pg_tables where schemaname = 'public' and tablename = 'saved_views') then
    raise exception '0193: saved_views was not created.';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.saved_views'::regclass) then
    raise exception '0193: RLS is not enabled on saved_views.';
  end if;
end
$$;
