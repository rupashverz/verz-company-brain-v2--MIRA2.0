-- 0040 — keep what the live checks found.
--
-- `check-live-vs-records.mjs` prints its findings and writes a git-ignored JSON
-- file. That is fine for a one-off and useless as a standing capability: nobody
-- reads a file on somebody else's laptop, and "was this site down last week
-- too, or is this new?" has no answer.
--
-- Storing them turns three separate questions into one table:
--
--   is it down NOW                    -> latest row per domain
--   has it been down a while          -> first_seen_down
--   did somebody already look at it   -> acknowledged_at
--
-- The third is what stops this becoming another list everyone learns to
-- scroll past. A finding that cannot be dismissed is a finding that will be
-- ignored wholesale, along with the new ones underneath it.
--
-- HISTORY IS ONE ROW PER DOMAIN, NOT ONE PER RUN. A nightly sweep of 2,179
-- domains would add 800k rows a year to answer a question nobody asks ("what
-- was the HTTP status on 3 March"). What matters is the current state and how
-- long it has held, so the row is updated in place and `first_seen_down`
-- carries the duration.

create table if not exists site_checks (
  domain              text primary key,
  last_checked_at     timestamptz not null default now(),
  reachable           boolean,
  http_status         int,
  cert_valid_to       date,
  cert_days_remaining int,
  cert_issuer         text,
  -- What our own records claim, captured at check time so the disagreement is
  -- readable without re-joining to service_lines — those rows change.
  recorded_status     text,
  recorded_expiry     date,
  /*
   * live_but_expired  the site is up, every record says expired. A renewal
   *                   nobody wrote down. Mostly harmless, but it teaches
   *                   everyone to distrust the expiry column.
   * down_but_active   the site does not respond, our records say active. THE
   *                   ONE THAT MATTERS — a client's site is down and nothing
   *                   in the Brain was going to say so.
   * cert_expired      the certificate has already lapsed.
   * ok                checked, and nothing to report.
   */
  finding             text not null check (finding in ('ok', 'live_but_expired', 'down_but_active', 'cert_expired', 'cert_expiring')),
  first_seen_down     timestamptz,
  acknowledged_at     timestamptz,
  acknowledged_by     uuid references employees(id) on delete set null,
  note                text
);

create index if not exists idx_site_checks_finding
  on site_checks (finding, last_checked_at desc) where finding <> 'ok';

comment on table site_checks is
  'Latest live-vs-record result per domain. One row per domain, not per run — a nightly sweep of 2,179 domains would otherwise add 800k rows a year to answer a question nobody asks.';
comment on column site_checks.first_seen_down is
  'When this domain first failed and has failed since. Cleared when it comes back, so "down for three weeks" is distinguishable from "down since this morning".';
comment on column site_checks.acknowledged_at is
  'Somebody looked. Without this the list grows until it is ignored wholesale, taking the new findings with it.';
