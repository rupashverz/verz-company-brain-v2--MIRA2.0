-- 0068 — site health becomes a watchlist with a real check, 2026-08-18.
--
-- Rupash, 2026-08-18: *"we don't really need site health to run every website
-- and should only do those websites that I will give the list from backend and
-- then for those website, system will do the full health check including
-- website down or not, SSL intact, NS and A Record okay, MX is okay and then
-- few forms (list I will give) also okay"*, plus a box to check one URL on
-- demand.
--
-- THE SWEEP WAS BROAD AND SHALLOW, AND THAT IS THE WRONG WAY ROUND. It checked
-- 2,179 domains and asked two questions of each — does it resolve, does it
-- answer — and produced 520 findings nobody could work through, of which 376
-- were the same kind. Breadth without depth generates a list; depth on the
-- sites that matter generates an ACTION. A client whose MX record has gone is
-- not receiving email, and the old sweep had no way to notice that on any of
-- the 2,179.
--
-- THE OLD SWEEP'S ROWS ARE CLEARED BY 0069, not by this migration. They
-- survive this one so that the new columns exist before anything is deleted,
-- and because the decision to drop them was Rupash's and came after this file
-- was written: the first version argued for keeping them, on the grounds that
-- "we stopped looking at 2,179 sites" should be visible rather than quietly
-- dropped. He overruled it, which is his call — they were noise from a check
-- that no longer runs.

-- ---------------------------------------------------------------------------
-- 1. The list
-- ---------------------------------------------------------------------------
create table if not exists public.site_watchlist (
  domain      text primary key,
  -- Optional: a watched site does not have to be a client we hold records for
  -- (staging hosts, Verz's own sites), so this is a link rather than a
  -- requirement. `on delete set null` because losing the client record must
  -- not silently stop the monitoring.
  client_id   uuid references public.clients(id) on delete set null,
  label       text,
  -- The forms to check on this site.
  --
  -- `[{"url": "https://x.com/contact", "label": "Contact form"}]`. Free-form
  -- JSON rather than a child table on purpose: it is a short list per site,
  -- read and written whole, and never queried across sites — a table would buy
  -- referential integrity nobody needs and cost a join on every check.
  --
  -- NULL means "the default", which the checker reads as the one contact form
  -- it can find. An empty array means "check no forms", and those two must stay
  -- distinguishable: a site with no form is a real configuration, not an
  -- oversight to be helpfully filled in.
  forms       jsonb,
  active      boolean not null default true,
  note        text,
  added_by    uuid references public.employees(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists site_watchlist_active_idx on public.site_watchlist (active) where active;

alter table public.site_watchlist enable row level security;

drop policy if exists site_watchlist_service_read on public.site_watchlist;
create policy site_watchlist_service_read
  on public.site_watchlist for select to service_role using (true);

drop trigger if exists trg_site_watchlist_updated_at on public.site_watchlist;
create trigger trg_site_watchlist_updated_at
  before update on public.site_watchlist
  for each row execute function public.set_updated_at();

comment on table public.site_watchlist is
  'The sites the nightly health check actually runs against (0068). Everything else in websites is data, not something we watch.';

-- ---------------------------------------------------------------------------
-- 2. What a full check now records
-- ---------------------------------------------------------------------------
--
-- Each layer gets its own nullable boolean rather than being folded into the
-- single `finding` verdict, because they fail INDEPENDENTLY and for different
-- people: a missing MX is an email outage the support team must chase, an
-- expiring certificate is a renewal, a broken contact form is a lost enquiry
-- nobody will ever hear about. One column cannot say "site up, mail down".
--
-- NULL means NOT CHECKED, and that is load-bearing. False means checked and
-- wrong. Collapsing the two is how a check that silently stopped running looks
-- like a site that is fine — the same equivalence that has cost this project
-- four bugs (an erroring tool reading as an empty one, unrated feedback
-- folding into neutral, an empty row corroborating a merge).
alter table public.site_checks add column if not exists ns_ok boolean;
alter table public.site_checks add column if not exists ns_records text[];
alter table public.site_checks add column if not exists a_ok boolean;
alter table public.site_checks add column if not exists a_records text[];
alter table public.site_checks add column if not exists mx_ok boolean;
alter table public.site_checks add column if not exists mx_records text[];
alter table public.site_checks add column if not exists forms_ok boolean;
-- Per form: url, whether it loaded, whether a form element was found, and what
-- went wrong. Kept as a summary, never the page body — the same rule as
-- tool_calls: a stored HTML page is megabytes nobody reads twice.
alter table public.site_checks add column if not exists form_results jsonb;
alter table public.site_checks add column if not exists checked_scope text;
alter table public.site_checks add column if not exists check_error text;

-- The headline verdict gains the new failure modes. Dropped and recreated
-- because a check constraint cannot be extended in place.
--
-- THE FIRST VERSION OF THIS STATEMENT FAILED ON REAL DATA, and the mistake is
-- worth keeping written down. It was built from the constraint as 0040 CREATED
-- it, and 0040 is not where the constraint currently comes from: 0043 widened
-- it to admit 'no_dns_but_active' when DNS checking was added. 35 rows carry
-- that value, so the ALTER was rejected — correctly — by the database.
--
-- Read the CURRENT definition, not the original one. A schema is the sum of
-- every migration, and reading only the create-table is the same class of
-- error as reading a function's first version and assuming the fix never
-- happened.
--
-- 'no_dns_but_active' STAYS ALLOWED rather than being renamed to 'no_ns'.
-- check-live-vs-records.mjs still exists, still runs on demand for the broad
-- sweep it is good at, and still writes that value — so removing it would
-- break a script that works. They are also not quite synonyms:
-- 'no_dns_but_active' means no A record while OUR RECORDS say the service is
-- active, which is a claim about our data as much as about the domain; 'no_ns'
-- means the name is not delegated at all, which is a fact about the domain
-- alone.
alter table public.site_checks drop constraint if exists site_checks_finding_check;
alter table public.site_checks add constraint site_checks_finding_check
  check (finding in (
    'ok',
    'live_but_expired',
    'down_but_active',
    'cert_expired',
    'cert_expiring',
    -- From 0043, and still written by the old sweep script:
    'no_dns_but_active',
    -- New in 0068:
    'no_ns',        -- the domain has no nameservers: it is not delegated at all
    'no_mx',        -- no mail exchanger: the client is not receiving email
    'form_broken'   -- a form we were told to watch did not load or had no form
  ));

comment on column public.site_checks.checked_scope is
  'watchlist | manual | sweep — which run produced this row. A one-off check somebody ran by hand and a nightly result are different evidence and were about to be stored identically.';
