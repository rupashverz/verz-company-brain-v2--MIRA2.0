-- 0081_site_monitor_keys.sql
--
-- ONE SECRET PER SITE, replacing the single shared one.
--
-- THE HOLE THIS CLOSES. `SITE_CHECK_FORM_SECRET` was one value pasted into
-- every client's wp-config.php, in plaintext, on servers Verz does not
-- exclusively control. The client can read it. So can their next developer,
-- their host, and anyone who is ever handed a copy of that file. And that one
-- value opened the CAPTCHA exemption on EVERY other Verz client site — a leak
-- from the least careful client compromises the most careful one.
--
-- Per-site keys contain the blast radius to the site the key came from, and
-- cost nothing extra to deploy: wp-config.php is already being edited per
-- site, so it is the same single paste either way.
--
-- IT ALSO REMOVES THE "THREE PLACES" PROBLEM. A key in this table is read
-- straight from Postgres, and all three runtimes that need it — the console on
-- Vercel, the nightly job on GitHub Actions, and a local run — already hold
-- Supabase credentials. Nothing needs adding to Vercel's environment, to the
-- repository's Actions secrets, or to .env.local. Generating a key becomes one
-- button rather than a terminal command followed by three copy-pastes into
-- three separate systems, two of which take effect at different times.
--
-- WHY ITS OWN TABLE RATHER THAN A COLUMN ON site_watchlist. The nightly backup
-- (scripts/backup-database.mjs) DISCOVERS TABLES rather than listing them, on
-- purpose, so a table added later is covered without anyone remembering. That
-- is right for business data and wrong for a credential: it would write these
-- keys into an ndjson file committed to git, permanently, in history. A
-- separate table can be excluded by name in one place; a column on a table
-- full of data that must be backed up cannot.
--
-- These keys are REGENERABLE, which is what makes excluding them from the
-- backup safe rather than a gap: losing one means pressing the button again
-- and pasting the new value into that site's wp-config.

create table if not exists public.site_monitor_keys (
  domain      text primary key references public.site_watchlist(domain) on delete cascade,
  secret      text not null,
  created_at  timestamptz not null default now(),
  created_by  uuid references public.employees(id),
  rotated_at  timestamptz
);

comment on table public.site_monitor_keys is
  'Per-site CAPTCHA-exemption keys for the health monitor. Deliberately EXCLUDED from the nightly backup (see backup-database.mjs) because these are credentials and are regenerable. One key per site so a leak cannot cross sites.';

comment on column public.site_monitor_keys.secret is
  'Plaintext, and it has to be: the checker SENDS this value as a header, so a hash would be unusable. Protected by being service-role-only, never rendered in the console after the moment it is created, and never backed up.';

-- ON DELETE CASCADE from site_watchlist is deliberate: a site that is no
-- longer watched has no reason to keep a key that opens its CAPTCHA.

alter table public.site_monitor_keys enable row level security;

-- No `authenticated` read policy, unlike every other table in this schema.
-- Signed-in staff can read business data; nobody reads this but the service
-- role, which is what the checker and the console's own API run as.
create policy "site_monitor_keys service role only"
  on public.site_monitor_keys
  for select
  to service_role
  using (true);
