-- R40 — DID THE TEST EMAIL ACTUALLY ARRIVE?
--
-- ── WHAT A PASS PROVES TODAY, AND WHERE IT STOPS ───────────────────────────
--
-- A form check passes when the site's own plugin observed the real wp_mail /
-- PHPMailer call. That is a genuinely strong signal and much better than an
-- HTTP 200 -- it is the site saying "I handed this message to my mail layer".
--
-- Between that and a person reading the enquiry sit four things this system
-- has never been able to see: an SMTP relay that may be down, SPF/DKIM
-- alignment that may fail, a spam folder, and a mailbox nobody opens. A site
-- can pass every check here and have been dropping its enquiries into spam
-- for a month.
--
-- ── WHY THIS IS THREE OUTCOMES AND NOT TWO ─────────────────────────────────
--
-- "Arrived in the inbox", "arrived in spam" and "never arrived" are three
-- different problems with three different fixes, and collapsing the middle one
-- into either neighbour is the whole reason a deliverability check is worth
-- building. Landing in spam is the failure most likely to be silently true
-- right now, and the only one a person cannot discover by looking at the site.
--
-- ── AND WHY IT IS CHECKED THE NEXT NIGHT, NOT DURING THE RUN ───────────────
--
-- Mail is asynchronous. Ten minutes is a normal delivery delay and blocking
-- the site check on it would multiply the run's wall-clock by the number of
-- forms, for a signal that reads just as well twenty-four hours later.
-- `mail_checked_at` is what makes the deferral honest: a row that has not been
-- looked at yet and a row that was looked at and found nothing must never
-- render the same, which is the rule the whole checker is built on.

alter table public.form_check_runs
  -- 'inbox' | 'spam' | null when nothing carrying the reference was found.
  add column if not exists mail_folder     text,
  add column if not exists mail_arrived_at timestamptz,
  -- WHEN THE MAILBOX WAS LOOKED IN. Null means not yet looked, which is the
  -- state every row spends its first night in.
  add column if not exists mail_checked_at timestamptz,
  -- The IMAP UID, so a disputed result can be opened in the mailbox by hand
  -- rather than argued about.
  add column if not exists mail_uid        text;

comment on column public.form_check_runs.mail_folder is
  'Where the test message carrying check_ref was found: inbox, spam, or null for not found. Null with mail_checked_at set means it genuinely did not arrive.';
comment on column public.form_check_runs.mail_checked_at is
  'When the monitoring mailbox was searched for this run. Null = not looked yet, which is not the same as not arrived.';

-- The one query the mail checker makes: runs that were submitted, carry a
-- reference, and have not been looked for yet.
create index if not exists idx_form_check_runs_mail_pending
  on public.form_check_runs (checked_at desc)
  where check_ref is not null and mail_checked_at is null;
