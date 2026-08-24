-- 0121 — `lark_events.status` gains `refused`, because a refusal is not a failure.
--
-- ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
--
-- 16.B.1.6, found while wiring the injection guard. The Lark webhook did:
--
--     if (!askRes.ok || payload.error) throw new Error(payload.error ?? …)
--
-- and its catch replies *"Sorry — MIRA couldn't answer that just now. The error
-- has been logged."* So **every refusal this system writes arrives in Lark as
-- one generic apology**: not on the staff list, suspended, role does not reach
-- this assistant, the daily spend cap, and now the injection guard. The real
-- sentence went into `lark_events.error` where nobody reads it.
--
-- 15.0.8 spent a day making the web page and the API say the same words. Lark
-- is the door **60 of the human questions come from**, and the one where the
-- person cannot open a console to find out why. It was the only door those
-- words never reached.
--
-- ── WHY A NEW STATUS RATHER THAN REUSING `rejected` ─────────────────────────
--
-- `rejected` already means something precise, and this table's own comment says
-- what: a delivery refused at the door — bad or missing token, encrypted
-- payload, unparseable body — recorded so that *"Lark never called"* and *"we
-- refused the call"* are distinguishable. That is a fact about the REQUEST.
--
-- A refusal is a fact about the PERSON: the call was well-formed, the token was
-- good, we understood it and answered with a policy decision. Folding the two
-- together would make the count of malformed deliveries include every suspended
-- contractor who said hello, which is the diagnosis the table exists to support
-- pointed at its own foot.
--
-- `failed` is equally wrong in the other direction. A refusal is a correct
-- outcome, and counting it as a failure makes the failure rate a measure of how
-- many people are not on the staff list.
--
-- ── THE ORDER MATTERS AND IS THE WHOLE REASON THIS IS A MIGRATION ───────────
--
-- The code writing `status: 'refused'` and this constraint must land together,
-- and the constraint FIRST. The webhook does not check the error on that update
-- — few status writes do — so with the code deployed and the constraint not
-- widened, the row would silently keep `status = 'processing'` while the person
-- correctly received their refusal. A screen counting refusals would show none,
-- and the only evidence would be a stuck row.
--
-- Found by reading the constraint before trusting the write, which is the
-- lesson: `processing, answered, failed, ignored, rejected` is a closed set,
-- and nothing about `.update({ status: "refused" })` looks like it needs
-- checking.

alter table lark_events drop constraint if exists lark_events_status_check;

alter table lark_events
  add constraint lark_events_status_check
  check (status in ('processing', 'answered', 'failed', 'ignored', 'rejected', 'refused'));

comment on table lark_events is
  'One row per Lark event, claimed by INSERT so a retry cannot be processed twice. Lark retries after 3s and may redeliver anyway; answering a question twice in chat is the failure this prevents. THREE non-answers, kept apart on purpose: `rejected` is a delivery refused at the door (bad or missing token, encrypted payload, unparseable body) and is a fact about the REQUEST, keyed per minute so it cannot grow without bound - without it, "Lark never called" and "we refused the call" are indistinguishable. `refused` (0121) is a policy decision about the PERSON - not on the staff list, suspended, role does not reach this agent, spend cap, injection guard - where the call was well-formed and we answered with a refusal; before 0121 the webhook threw those away and replied with a generic apology, so 15.0.8''s shared refusal wording never reached the door 60 human questions arrive through. `failed` is neither: something broke.';
