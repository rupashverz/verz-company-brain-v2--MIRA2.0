-- 0084_site_check_runs.sql
--
-- HISTORY, WHICH site_checks DELIBERATELY DOES NOT KEEP.
--
-- `site_checks` holds ONE row per site — the latest result — and 0040's own
-- header explains why: the old sweep covered 2,179 domains nightly, and a row
-- per run would have added ~800k rows a year to answer a question nobody was
-- asking. That reasoning was right for a broad shallow sweep and is wrong for
-- a watchlist. Rupash, 2026-08-19: *"should save the results history inside
-- the watch list detail page of that particular website"*.
--
-- The arithmetic has changed with the shape of the check. A watchlist of even
-- fifty sites is ~18,000 rows a year, which is nothing, and the questions it
-- answers are ones the single-row table cannot:
--
--   "has this form been failing all week, or only since this morning?"
--   "when did the certificate warning first appear?"
--   "did that outage last night recover on its own?"
--
-- A single latest-result row can only ever say what is true now, so an
-- intermittent fault and a permanent one look identical — and intermittent is
-- the one that is hardest to catch by hand.
--
-- NO FOREIGN KEY TO site_watchlist, on purpose. "Check a site now" accepts any
-- address, watched or not — checking a domain a client has just phoned about
-- is most of that box's value — and those results are worth keeping too. A key
-- would reject exactly the check somebody ran because they were worried.
--
-- site_checks STAYS. It is what every list, count and digest reads, and
-- replacing it with a max(checked_at) lookup would make the common query the
-- expensive one to serve a screen that is opened occasionally.

create table if not exists public.site_check_runs (
  id                  uuid primary key default gen_random_uuid(),
  domain              text not null,
  checked_at          timestamptz not null default now(),
  -- 'watchlist' for the nightly run, 'manual' for the console box, so a
  -- history can distinguish "the sweep found it" from "somebody was worried
  -- about this at 11:04" — the same split checked_scope already records on
  -- site_checks.
  checked_scope       text,
  finding             text,
  reachable           boolean,
  http_status         int,
  ns_ok               boolean,
  a_ok                boolean,
  mx_ok               boolean,
  cert_days_remaining int,
  cert_valid_to       date,
  forms_ok            boolean,
  form_results        jsonb,
  check_error         text
);

comment on table public.site_check_runs is
  'Append-only history: one row per site per check. site_checks keeps only the latest result and is what the lists and digest read; this answers "since when" and "how often", which a single row cannot.';

-- Every read of this table is "the history for one site, newest first".
create index if not exists idx_site_check_runs_domain_time
  on public.site_check_runs (domain, checked_at desc);

alter table public.site_check_runs enable row level security;

create policy "site_check_runs readable by authenticated"
  on public.site_check_runs
  for select
  to authenticated
  using (true);
