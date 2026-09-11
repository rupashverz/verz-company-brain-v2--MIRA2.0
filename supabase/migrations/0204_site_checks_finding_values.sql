-- THE TWO FINDINGS ADDED ON 6 AND 7 SEPTEMBER WERE NEVER ALLOWED BY THE
-- CONSTRAINT, AND THE NIGHTLY RUN HAS BEEN FAILING SINCE.
--
-- `form_not_seen` (0202-era work, added 2026-09-06) and `form_after_click`
-- (added 2026-09-07) are both written by full-check.mjs. Neither was added
-- here. The insert therefore raised
--
--   new row for relation "site_checks" violates check constraint
--   "site_checks_finding_check"
--
-- and the whole run stored nothing, which is a worse outcome than the false
-- alarms both findings were introduced to prevent: site health simply stopped
-- being recorded.
--
-- ── WHAT ACTUALLY WENT WRONG, WHICH IS NOT "I FORGOT" ──────────────────────
--
-- Both findings were added to fix a check that cried wolf, both were covered
-- by assertions in `eval:form-selection`, and both were verified against live
-- sites. None of that could catch this, because every one of those checks runs
-- against the CODE and the constraint lives in the DATABASE. The gate has no
-- database, by design.
--
-- So the class fix is in `evals/site-findings.mjs`, which reads the findings
-- full-check.mjs can emit and the values this constraint permits, and fails
-- when the code can produce something the table would reject. That runs
-- offline, in the same gate, and would have stopped this before the push.
--
-- The alarm did work: `send-sync-report.mjs` reported it in the 06:30 message
-- with the constraint name in it, which is how it was found.

alter table public.site_checks drop constraint if exists site_checks_finding_check;
alter table public.site_checks add constraint site_checks_finding_check
  check (finding in (
    'ok',
    'live_but_expired',
    'down_but_active',
    'cert_expired',
    'cert_expiring',
    -- From 0043, still written by the old broad sweep script:
    'no_dns_but_active',
    'no_ns',
    'no_mx',
    'form_broken',
    -- 2026-09-06. The page answered 200 and carried no form markup at all:
    -- on the night this was added, a 12 KB interstitial served to the GitHub
    -- runner had two client sites reported as having broken contact forms.
    -- Says only that we could not see the form, never that it is broken.
    'form_not_seen',
    -- 2026-09-07. No <form> in the HTML, but the page is plainly running a
    -- form plugin: the markup is built when a visitor clicks something, so
    -- reading the page can never reach it. Confirmed on a live client site.
    'form_after_click'
  ));
