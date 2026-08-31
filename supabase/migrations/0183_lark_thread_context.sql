-- Verz Company Brain — 0183: a Lark thread can find its own previous answer.
--
-- Rupash, 2026-08-31: *"when we asked the question from MIRA and MIRA replied
-- and then when we again reply in the same thread than MIRA lost the context
-- so we need you to check and see how to fix it."*
--
-- ── THE MACHINERY ALREADY EXISTED. THE DOOR NEVER USED IT. ────────────────
--
-- 16.E.17 built session memory in full: `resolveSessionMemory()` takes an
-- `explicitPreviousConversationId`, looks that exact turn up, runs it through
-- the identity gate, and hands the reasoner a context line. `/api/brain/ask`
-- accepts `previousConversationId` in its body and passes it straight through.
--
-- The Lark webhook posts `{question, channel, employeeExternalId}` and has
-- never sent it. So every Lark follow-up fell back to the IMPLICIT lookup —
-- most recent turn by the same person on the same channel WITHIN 15 MINUTES
-- (`SESSION_WINDOW_MINUTES`). In a chat app people reply to a thread an hour
-- later, or the next morning, and that is not a slow follow-up, it is the
-- normal way threads are used. Past the window MIRA answered cold, which from
-- the outside is indistinguishable from having forgotten.
--
-- Two columns close it, because the thread is a BETTER signal than a timer:
-- replying inside a thread is the person stating explicitly that this
-- continues that. The 15-minute window exists to guess at what a follow-up
-- is; a thread does not need guessing.
--
-- ── WHY NOT JUST WIDEN THE WINDOW ─────────────────────────────────────────
--
-- Because it would apply to every channel and every message, not to threads.
-- A wider implicit window means an UNRELATED question typed forty minutes
-- later inherits the earlier subject and gets quietly answered about the
-- wrong client — the failure mode that looks like an answer. Narrow mechanism
-- over blast radius, the same call as `pii_scan_exceptions` over flipping
-- `BRAIN_PII_SCAN` globally.
--
-- ── NO FOREIGN KEY ON conversation_id, DELIBERATELY ───────────────────────
--
-- Same reasoning as `tool_calls` (0049) and `ai_conversations.assistant_key`
-- (0092). The conversation row is written AFTER the answer completes, and a
-- question that dies mid-loop still has a Lark event worth keeping. An FK
-- would make the logging table refuse exactly the rows most worth having.
--
-- ── THIS ONLY HELPS THREADS STARTED FROM NOW ON ───────────────────────────
--
-- Stated rather than left to be discovered. Existing rows have no
-- conversation_id and cannot be backfilled — nothing ever recorded which
-- answer belonged to which Lark message, which is the whole gap. A thread
-- already running when this deploys keeps behaving as it does today.

alter table lark_events
  add column if not exists conversation_id uuid,
  add column if not exists thread_root_id  text;

comment on column lark_events.conversation_id is
  'The ai_conversations row this message produced, when it produced one. No FK on purpose: the conversation is written after the answer, and an event that failed mid-answer is still worth keeping. Read by the webhook to give a threaded follow-up its predecessor.';

comment on column lark_events.thread_root_id is
  'Lark root_id/parent_id: the message that STARTED this thread. Lets the most recent answered turn in a thread be found, rather than only the thread opener - a third question in a thread must continue the second answer, not the first.';

-- The lookup this exists for: newest answered turn in one thread, in one
-- chat, that actually produced a conversation. Partial, because a row with no
-- conversation_id can never satisfy it and indexing those is dead weight.
create index if not exists idx_lark_events_thread
  on lark_events (chat_id, thread_root_id, created_at desc)
  where conversation_id is not null;

-- Same lookup by the OTHER key: the first question in a thread is its own
-- root, so it is found by message_id, not by thread_root_id (which is null on
-- the opener). Both paths are needed and neither covers the other.
create index if not exists idx_lark_events_message_conv
  on lark_events (message_id, created_at desc)
  where conversation_id is not null;

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_name = 'lark_events' and column_name = 'conversation_id'
  ) then
    raise exception '0183: conversation_id was not added.';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_name = 'lark_events' and column_name = 'thread_root_id'
  ) then
    raise exception '0183: thread_root_id was not added.';
  end if;

  -- BOTH COLUMNS MUST BE NULLABLE. A Lark event is claimed by INSERT and that
  -- insert is the concurrency lock; a NOT NULL here would make the claim fail
  -- for every non-threaded message and take the whole bot down.
  if exists (
    select 1 from information_schema.columns
    where table_name = 'lark_events'
      and column_name in ('conversation_id', 'thread_root_id')
      and is_nullable = 'NO'
  ) then
    raise exception '0183: these columns must be nullable - the claim insert cannot supply them.';
  end if;
end
$$;
