-- 0043 — separate "this domain does not exist" from "this host did not answer me".
--
-- The corrected sweep still reported 509 sites down while recorded active, 229
-- of them belonging to clients with a live maintenance contract. That number
-- was not believable either, so it was checked before being repeated.
--
-- Sampling 120 of the "down" domains and resolving them:
--
--   * only 55 had an A record at all. The other 65 do not resolve — genuinely
--     dead domains, and that finding is solid.
--   * of the 55 that DO resolve, 28 sit on 23.106.x.x and 12 on 23.108.x.x.
--     23.106.x.x appears NOWHERE in a matching sample of sites that answered
--     fine.
--
-- A whole hosting block failing for us and nobody else is far better explained
-- by that host dropping our probes than by forty simultaneous outages. So "did
-- not answer" is not evidence a client's site is down, and reporting it as such
-- would send somebody chasing outages that do not exist — the same mistake as
-- counting an expired certificate as an outage, one layer further down.
--
--   down_no_dns       does not resolve. HIGH confidence: nothing at our end
--                     changes whether a domain has an A record.
--   down_no_response  resolves but did not answer. Could be down, could be us
--                     being firewalled. Worth looking at, not worth alarming
--                     about.

alter table site_checks
  add column if not exists dns_resolves boolean;

-- Drop the old constraint BEFORE rewriting the rows: 0042 only permitted
-- (up, down, bad_cert, unknown), so the update below violates it while it is
-- still in force. Constraint first, data second, new constraint third.
alter table site_checks drop constraint if exists site_checks_verdict_check;

-- Existing rows predate the distinction and cannot be reclassified after the
-- fact — we did not record whether they resolved. Move them to the weaker
-- claim, which is the honest one: down_no_response says "did not answer", and
-- that is all those rows actually established.
update site_checks set verdict = 'down_no_response' where verdict = 'down';
alter table site_checks add constraint site_checks_verdict_check
  check (verdict in ('up', 'down_no_dns', 'down_no_response', 'bad_cert', 'unknown'));

alter table site_checks drop constraint if exists site_checks_finding_check;
alter table site_checks add constraint site_checks_finding_check
  check (finding in ('ok', 'live_but_expired', 'down_but_active', 'no_dns_but_active', 'cert_expired', 'cert_expiring'));

comment on column site_checks.dns_resolves is
  'Whether the domain has an A record. The one signal our own network conditions cannot fake: a domain that does not resolve is dead regardless of who is asking.';
