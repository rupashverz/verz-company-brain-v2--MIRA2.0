-- 0075 — saved views: name a filtered list, come back to it, 2026-08-19.
--
-- Rupash asked for this alongside column visibility and atomic audit. The two
-- are easy to conflate and are opposites in one respect worth stating: column
-- visibility (0069's ColumnPicker) is a personal display preference with no
-- meaning to anyone else and lives in localStorage; a saved view names a real
-- slice of the data -- "suspended contractors", "certificates expiring this
-- month" -- and is exactly the kind of thing worth a database row, because a
-- second admin should be able to see it too.
--
-- WHY THIS NEEDED NO NEW STATE MODEL. Six screens already read their filters
-- from the URL rather than component state -- Clients, Websites, Knowledge,
-- Questions, Refusals, Site health -- precisely so a filtered view "has to be
-- a link" (lib/admin/list-controls.tsx's own words, written 2026-08-16 for
-- search/sort/paging, before saved views existed). A saved view is nothing
-- more than that link with a name on it: `params` stores the query string
-- verbatim and the UI is `router.push(pathname + "?" + params)`.
--
-- PEOPLE IS DELIBERATELY NOT ON THIS LIST. Its search/role/status filters are
-- plain React state, never round-tripped through the URL -- the one screen
-- where "save this view" would silently capture nothing. Converting it to
-- URL-driven state is a real, separate piece of work (tracked as R37) and
-- doing it as a side effect of this migration would be exactly the kind of
-- undocumented scope creep this repo's CLAUDE.md warns against.

create table if not exists public.saved_views (
  id          uuid primary key default gen_random_uuid(),
  -- Which screen this belongs to, e.g. 'clients', 'site-health'. Free text
  -- rather than an enum: a screen added later should not need a migration
  -- just to be allowed to have saved views, and the API route is the actual
  -- allowlist (it only accepts a screen name it knows a basePath for).
  screen      text not null,
  name        text not null,
  -- The query string exactly as the URL carried it, WITHOUT the leading "?".
  -- Not decomposed into columns per filter: the six screens this serves have
  -- five different filter shapes between them (search, sort, lifecycle,
  -- website status, finding type...), and a saved view existing to store
  -- "whatever this screen's URL looked like" is precisely why storing the
  -- URL rather than re-modelling each screen's filters is the right shape.
  params      text not null default '',
  created_by  uuid references public.employees(id) on delete set null,
  created_at  timestamptz not null default now()
);

-- The only query this table serves: one screen's views, newest first.
create index if not exists saved_views_screen_idx on public.saved_views (screen, created_at desc);

alter table public.saved_views enable row level security;

drop policy if exists saved_views_service_read on public.saved_views;
create policy saved_views_service_read
  on public.saved_views for select to service_role using (true);

comment on table public.saved_views is
  'A named URL for a filtered list screen (0075). Six screens are URL-driven and can have these; People is not (R37) and gets none.';
