-- 0085_form_check_runs.sql
--
-- PER-FORM HISTORY. Rupash, 2026-08-19: *"the history of testing you are
-- showing is showing both forms (or multiple forms) but if I wanted the
-- history per form then its not there"*.
--
-- `site_check_runs` (0084) keeps `form_results` as a jsonb blob — every form
-- on that site, in one column, for one run. That is the right shape for "what
-- happened on this check" and the wrong one for the question actually being
-- asked: *has THIS form been failing, and since when*. Answering it from the
-- blob means reading every run for the site and digging a specific URL out of
-- each array, which cannot be indexed, cannot be counted, and gets slower as
-- the history it exists to serve grows.
--
-- One row per form per check instead. A form is the thing that breaks, the
-- thing somebody fixes, and the thing worth a history of its own — a site with
-- a healthy contact page and a dead careers form is a site whose blob-level
-- history reads "mixed" forever.
--
-- THE FORM URL IS THE IDENTITY, not a foreign key into site_watchlist.forms.
-- That column is jsonb and its entries are edited freely: a row keyed on an
-- array position would silently re-point at a different form the moment
-- somebody reordered the list, and a row keyed on a generated id would be
-- orphaned the moment somebody re-pasted the same URL. The URL is what a
-- person means by "that form", and it survives both.

create table if not exists public.form_check_runs (
  id               uuid primary key default gen_random_uuid(),
  domain           text not null,
  form_url         text not null,
  form_label       text,
  checked_at       timestamptz not null default now(),
  -- 'watchlist' nightly, 'manual' for the whole-site button, 'form' for a
  -- single form tested on its own from the detail page.
  checked_scope    text,

  -- Rendering and submission are two facts and stay two columns. A form that
  -- renders but cannot be submitted is a different problem to one that does
  -- not render at all, and collapsing them loses which.
  loaded           boolean,
  has_form         boolean,
  error            text,

  submit_attempted boolean,
  submit_accepted  boolean,
  submit_detail    text,
  -- Null when nothing was submitted. NOT false — "not attempted" and "refused"
  -- must never render the same, which is the rule the whole checker is built
  -- on.
  confident        boolean,
  recipient        text,
  via              text,
  confirmed_by     text,
  method           text
);

comment on table public.form_check_runs is
  'One row per form per check. site_check_runs holds the whole-site result; this answers "has THIS form been failing, and since when", which a jsonb blob cannot be indexed or counted for.';

create index if not exists idx_form_check_runs_form_time
  on public.form_check_runs (domain, form_url, checked_at desc);

alter table public.form_check_runs enable row level security;

create policy "form_check_runs readable by authenticated"
  on public.form_check_runs
  for select
  to authenticated
  using (true);
