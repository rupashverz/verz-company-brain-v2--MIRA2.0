-- Verz Company Brain — 0021: Lark event de-duplication
--
-- Lark retries a webhook if it does not receive a 200 within 3 SECONDS, and
-- may deliver the same event more than once regardless. A question to the
-- Maintenance Agent takes 20–40 seconds to answer (several tool calls plus
-- model time), so the old route — which awaited the full answer before
-- responding — was guaranteed to be retried, and would have answered the
-- same question two or three times in the chat.
--
-- The fix has two halves. The route now acks immediately and does the work
-- after responding. That closes the timeout, but not duplicate delivery: a
-- retry can still arrive before, during or after the first one finishes. So
-- this table is the actual guarantee.
--
-- `event_id` is the PRIMARY KEY, and the claim is an INSERT. Postgres
-- rejects the second insert with a unique violation, atomically, no matter
-- how close together the two deliveries are. Checking "have I seen this?"
-- and then writing would leave a race between the two statements — two
-- concurrent retries would both read "no" and both answer.
--
-- Rows are worth keeping rather than deleting on completion: `status` and
-- `error` turn this into a log of what the bot was asked and whether it
-- managed to answer, which is the first thing anyone will want when someone
-- says "I asked it something and got nothing back".

create table lark_events (
  event_id     text primary key,
  event_type   text,
  chat_id      text,
  message_id   text,
  sender_id    text,
  question     text,
  status       text not null default 'processing'
                 check (status in ('processing', 'answered', 'failed', 'ignored')),
  error        text,
  answered_at  timestamptz,
  created_at   timestamptz not null default now()
);

create index idx_lark_events_created on lark_events (created_at desc);

alter table lark_events enable row level security;

create policy "lark_events readable by authenticated"
  on lark_events for select to authenticated using (true);

comment on table lark_events is
  'One row per Lark event, claimed by INSERT so a retry cannot be processed twice. Lark retries after 3s and may redeliver anyway; answering a question twice in chat is the failure this prevents. Also serves as the record of what the bot was asked and whether it answered.';
