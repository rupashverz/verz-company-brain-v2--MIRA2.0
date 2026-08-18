-- 0064 — a bad answer can be marked handled, 2026-08-18. Roadmap §2.10.4.7.
--
-- 0051 gave people a way to say an answer was wrong. Nothing gave anybody a way
-- to say what was done about it, so every thumbs-down stayed on the Answer
-- quality screen forever: the list only grew, the same three answers were
-- re-read every time somebody opened it, and there was no way to tell a
-- complaint nobody had looked at from one already fixed a week ago.
--
-- A LIST THAT ONLY GROWS STOPS BEING READ. That is the same failure the site
-- health page had before `acknowledged_at` was wired up (0040, fixed today),
-- and it is worth naming as a pattern: any screen that surfaces problems needs
-- a way to record that a human dealt with one, or it decays into wallpaper.
--
-- HANDLED IS NOT FIXED, and the note is where the difference lives. Most of
-- these end in one of three states — the prompt was changed, the data was
-- wrong and has been corrected, or MIRA was right and the asker was mistaken —
-- and only the note can carry which. That is why it is required by the console
-- rather than optional: "handled" with no explanation is indistinguishable
-- from "dismissed because I was tired of seeing it".

alter table public.ai_conversations
  add column if not exists triaged_at   timestamptz,
  add column if not exists triaged_by   uuid references public.employees(id) on delete set null,
  add column if not exists triage_note  text;

comment on column public.ai_conversations.triaged_at is
  'When somebody recorded that they dealt with this feedback. Not "fixed" — the note says what was actually done, and a triaged answer drops off the Answer quality working list.';

-- Partial index: the query this exists for is "unhandled negative feedback",
-- which is a small slice of a table that grows with every question asked.
create index if not exists ai_conversations_untriaged_negative_idx
  on public.ai_conversations (created_at desc)
  where rating = -1 and triaged_at is null;
