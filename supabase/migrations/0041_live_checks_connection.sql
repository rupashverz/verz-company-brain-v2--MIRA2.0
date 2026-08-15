-- 0041 — the live-check sweep is a connection too.
--
-- Same reasoning as 0035 and the staff directory: it is not one of MIRA's data
-- SOURCES — it reads the public internet, not a Verz system — but it is a
-- scheduled job whose silence would be indistinguishable from a clean run, and
-- the console had nowhere to report it.
--
-- Deliberately NOT linked into assistant_sources. MIRA calls live_site_check
-- on demand for one domain; this sweep is a platform-wide reconciliation.
insert into connections (key, name, kind, status, schedule)
values (
  'live_checks',
  'Live site reconciliation',
  'https',
  'active',
  'manual — nightly once there is somewhere to run it'
)
on conflict (key) do update
  set name = excluded.name, schedule = excluded.schedule;
