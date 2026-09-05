-- WHICH FORM WAS SUBMITTED, and out of how many.
--
-- ── THE NIGHT THIS BECAME NECESSARY (2026-09-03) ───────────────────────────
--
-- One form on seo.verzdesign.com was switched from the POST method to the
-- browser method. The two produced OPPOSITE verdicts on the same URL, on the
-- same night: POST reported the site sent the enquiry, with the site's own
-- plugin naming wp_mail / PHPMailer / contact_form_7; the browser reported
-- that the submission was accepted but no send was observed.
--
-- Neither was wrong. That homepage carries TWO Contact Form 7 forms and
-- /contact-us/ carries THREE, so the two methods can each have filled a
-- DIFFERENT form -- and nothing recorded which. A watchlist entry names a
-- URL; a URL is not a form.
--
-- These four columns are what makes a disagreement mean something. Adding a
-- selector to the watchlist without them would only move the guess: you would
-- still be trusting that both methods honoured it.
--
-- check_ref is the fifth, and it is R40's precondition rather than R39's:
-- every test submission already writes "Check ref: <8 hex>" into the message
-- body, and that reference was then DISCARDED. An email arriving in the
-- monitoring mailbox carrying it could not be matched back to the run that
-- sent it, which is the whole of what "prove the email arrived" needs.

alter table public.form_check_runs
  add column if not exists form_ref        text,
  add column if not exists form_ref_source text,
  add column if not exists forms_on_page   integer,
  -- 'selector' when the watchlist entry named this form, 'marker' when the
  -- contact-form heuristic chose it, 'first' when nothing identified itself.
  -- Kept separate from form_ref because a ref chosen by heuristic and a ref
  -- chosen by instruction carry different weight, and collapsing them would
  -- make a lucky guess read like a decision.
  add column if not exists form_chosen_by  text,
  -- TRUE when the entry named a form and that form was NOT on the page. The
  -- check still ran against the heuristic's pick, so the verdict is real --
  -- but it is a verdict about a form nobody asked for, and it must not read
  -- as a clean pass.
  add column if not exists form_ref_missed boolean,
  add column if not exists check_ref       text;

comment on column public.form_check_runs.form_ref is
  'Which form was submitted: cf7:21580, gform:3, id:contact, action:/x, or index:N when nothing in the markup identifies it.';
comment on column public.form_check_runs.forms_on_page is
  'How many <form> elements the page carried. 1 makes form_ref uninteresting; 3 makes it the difference between a comparable verdict and an uninterpretable one.';
comment on column public.form_check_runs.check_ref is
  'The reference printed into the test message body. What an arrived email is matched back on (R40).';

-- Finding a run by the reference an email quotes is the ONLY query R40 makes,
-- and it runs against a table that grows by every form on every site nightly.
create index if not exists idx_form_check_runs_check_ref
  on public.form_check_runs (check_ref)
  where check_ref is not null;
