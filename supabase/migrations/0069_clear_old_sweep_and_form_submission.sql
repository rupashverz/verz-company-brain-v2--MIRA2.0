-- 0069 — clear the old sweep, and configure real form submission, 2026-08-18.
--
-- Two instructions from Rupash on 2026-08-18, both following 0068:
--   "You can delete them" — the 520 findings the whole-database sweep left.
--   "I want to check if not just rendered but also check if the form
--    submission working or not as well".

-- ---------------------------------------------------------------------------
-- 1. The old sweep goes
-- ---------------------------------------------------------------------------
--
-- 2,179 rows, of which 520 were unacknowledged findings against domains nobody
-- had chosen to watch. Keeping them was defensible while the watchlist was
-- empty — "we stopped looking at 2,179 sites" being visible rather than
-- quietly dropped — and Rupash has now made that call the other way, which is
-- his to make: it was noise from a check that no longer runs.
--
-- IDENTIFIED BY checked_scope IS NULL, NOT BY DATE. Every row written since
-- 0068 carries 'watchlist' or 'manual', so a null is exactly and only a row
-- from the old sweep. A date cutoff would have been a guess that quietly took
-- a manual check somebody ran this morning along with it.
delete from public.site_checks where checked_scope is null;

-- ---------------------------------------------------------------------------
-- 2. Submitting the form, not just finding it
-- ---------------------------------------------------------------------------
--
-- The render check catches a moved URL and a plugin that stopped rendering. It
-- cannot catch the failure that actually costs money: a form that looks
-- perfect and silently drops every enquiry. Rupash wants the submission
-- tested, so it is — with limits, because this posts real data to a real
-- client's site.
--
-- WHAT "WORKING" CAN AND CANNOT MEAN HERE, stated plainly because the
-- difference matters. This verifies the site's own handler ACCEPTED the
-- submission — Contact Form 7 answering mail_sent, or a 2xx with a success
-- response. It does NOT verify the email arrived, because that means reading
-- the destination mailbox and this system has no mail access at all (R26: Lark
-- is the only channel). A handler that accepts and then fails to deliver would
-- still pass. That is a real gap, and it is a smaller one than today's, where
-- a form nobody can submit reads as healthy.
--
-- OFF BY DEFAULT, AND PER FORM. SITE_CHECK_SUBMIT_FORMS is the master switch;
-- each form entry on the watchlist also carries its own submit flag. Both must
-- be on. A nightly job that starts posting to every client contact form the
-- moment a migration lands is not something a schema change should be able to
-- switch on by itself.
--
-- THE TEST MESSAGE IDENTIFIES ITSELF. Whoever opens the resulting email must
-- be able to tell immediately that it is automated and not a lost customer.

-- value_type is 'string', not 'text'. 0061 constrains it to
-- ('string','boolean','enum','csv'), and 'text' would have been rejected the
-- same way the finding constraint above was — a second instance of the same
-- mistake in the same migration pair: writing against the column as imagined
-- rather than as defined. Checked against 0061 before this shipped rather than
-- after somebody ran it.
insert into public.settings
  (key, value, value_type, allowed_values, category, label, description, is_security, sort_order)
values
  ('SITE_CHECK_SUBMIT_FORMS', 'off', 'enum', array['off', 'on'], 'access',
   'Test form submissions',
   'off: the nightly check confirms a form renders and stops there. on: it also submits a clearly-labelled test message to each form marked for submission, and reports whether the site accepted it. This posts real data to a real client site on every run, so each form must ALSO be marked individually — the switch alone does nothing.',
   false, 60),

  ('SITE_CHECK_TEST_EMAIL', null, 'string', null, 'access',
   'Address used in test submissions',
   'The email address the health check puts in a test form submission. Use a real Verz address somebody watches: it is where the test messages arrive, and it is the only way to find out whether a form that ACCEPTS a submission actually delivers it. Empty means submission is skipped even when the switch above is on.',
   false, 70),

  ('SITE_CHECK_TEST_MESSAGE', null, 'string', null, 'access',
   'Body of a test submission',
   'What the test message says. Defaults to a line stating it is an automated check from Verz and asking the recipient to ignore it. Whoever opens it must be able to tell at a glance that it is not a lost enquiry.',
   false, 80)
on conflict (key) do nothing;
