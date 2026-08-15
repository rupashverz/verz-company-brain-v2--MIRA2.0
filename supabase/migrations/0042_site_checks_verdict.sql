-- 0042 — record HOW we concluded the site was up, not just that it was.
--
-- The first sweep called any https failure "down" and produced 179 supposedly
-- offline client sites. Spot-checking found several were live: an expired
-- certificate makes fetch() throw, a self-signed one does the same, and one
-- site returned 429 because the sweep itself hit it too hard.
--
-- `reachable` alone cannot carry that distinction, and a boolean that means
-- four different things is how the wrong number got produced in the first
-- place. So the verdict is stored:
--
--   up        something answered, certificate fine
--   bad_cert  something answered, certificate expired / self-signed / wrong
--             host — a real problem, but NOT an outage
--   unknown   rate-limited by our own sweep; we know nothing about this site
--   down      https, http and www all failed to answer
alter table site_checks
  add column if not exists verdict text check (verdict in ('up', 'down', 'bad_cert', 'unknown'));

comment on column site_checks.verdict is
  'How the reachability conclusion was reached. bad_cert and unknown both used to be misreported as down — a certificate error is not an outage, and a 429 from our own sweep is not the client''s problem.';
