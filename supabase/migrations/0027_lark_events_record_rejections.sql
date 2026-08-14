-- Verz Company Brain — 0027: record REJECTED Lark deliveries, not just accepted ones
--
-- MIRA went live, Rupash @-mentioned it, and nothing happened. Diagnosing that
-- turned out to be impossible with what the system recorded, and the reason is
-- worth fixing permanently rather than working around once.
--
-- `lark_events` only ever gets a row AFTER authentication succeeds — the claim
-- INSERT happens well past the token check. So every failure mode before that
-- point is completely invisible:
--
--   * Lark never sent anything            -> no row
--   * Lark sent it with a token we reject -> no row
--   * Lark sent an ENCRYPTED payload      -> no row (parses as JSON, but has
--                                            no `type` and no header token)
--   * something else posted garbage       -> no row
--
-- All four look identical from the outside: silence. That is the worst
-- possible property for the one table whose stated job is answering "I asked
-- it something and got nothing back".
--
-- So rejections are recorded too, with the reason. The security posture does
-- not change — a rejected delivery is still rejected, nothing is answered —
-- this only makes the rejection observable.
--
-- THE ABUSE QUESTION, SINCE THIS IS AN UNAUTHENTICATED WRITE PATH
--
-- Recording unauthenticated requests means anyone who finds the URL could
-- write rows. That is handled by the primary key rather than by a rate
-- limiter: rejected rows are keyed on the MINUTE they arrived
-- ("rejected:bad_token:2026-08-15T03:04"), so a flood of a million requests
-- collapses into at most one row per minute per reason. The second insert in
-- any minute loses the same unique-violation race that already makes event
-- dedupe work, and is discarded. No unbounded growth, no new code path.

alter table lark_events drop constraint if exists lark_events_status_check;

alter table lark_events
  add constraint lark_events_status_check
  check (status in ('processing', 'answered', 'failed', 'ignored', 'rejected'));

comment on table lark_events is
  'One row per Lark event, claimed by INSERT so a retry cannot be processed twice. Lark retries after 3s and may redeliver anyway; answering a question twice in chat is the failure this prevents. Rejected deliveries (bad or missing token, encrypted payload, unparseable body) are recorded too with status=rejected, keyed per minute so they cannot grow without bound — without them, "Lark never called" and "we refused the call" are indistinguishable, which is exactly the diagnosis this table exists to support.';
