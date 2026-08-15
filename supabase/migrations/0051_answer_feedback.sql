-- 0051 — was that answer any good?
--
-- The system currently measures everything about an answer except whether it
-- was right. Latency, tokens, cost, which model, which tools, how many rows
-- each returned — all recorded. Whether the person who asked got what they
-- needed: nothing.
--
-- The eval suite (nine v1 questions, migration 0050) covers a fixture client
-- with known-correct answers. That is a regression detector, not a quality
-- measure. It cannot tell us anything about the real questions people ask about
-- real clients, which is every question that actually matters.
--
-- Without this signal the whole programme is flying on assertion. "MIRA is
-- working well" is currently an opinion held by whoever last tried it, and the
-- pending decision Rupash owes the project -- "define what a good answer looks
-- like" -- is impossible to answer in the abstract. A hundred rated answers
-- turns it into a review exercise instead of a philosophy question.
--
-- COLUMNS, NOT A TABLE. One rating per conversation, overwritten if the same
-- person changes their mind. A feedback TABLE would allow several people to
-- rate one answer, which sounds richer and is not: a Lark answer is addressed
-- to one asker, and the second rater would be someone reacting to a
-- conversation they were not part of. If group answers ever need several
-- ratings, that is the migration to write then.
--
-- NULL MEANS UNRATED AND MUST STAY DISTINGUISHABLE FROM NEUTRAL. Most answers
-- will never be rated -- people do not rate things -- so any report over this
-- column has to say "of the 41 answers that were rated" rather than treating
-- silence as approval. That is the single easiest way to make a feedback system
-- lie.

alter table ai_conversations
  -- -1 or 1, not a 1-5 scale. Nobody agrees what a 3 means, and the only
  -- decision this drives is "look at this answer" or "don't".
  add column if not exists rating smallint check (rating in (-1, 1)),
  add column if not exists rated_by uuid references employees(id) on delete set null,
  add column if not exists rated_at timestamptz,
  /* Optional, and the most valuable column here when it is filled in. "Wrong"
     is a data point; "it gave me the paid credits when I asked about the free
     ones" is a fix. */
  add column if not exists rating_note text;

-- The query this exists to serve: show me the bad answers, newest first.
-- Partial, because the overwhelming majority of rows will have rating NULL and
-- there is no reason to carry them in the index.
create index if not exists idx_conversations_rated
  on ai_conversations (rated_at desc)
  where rating is not null;

comment on column ai_conversations.rating is
  '-1 unhelpful, 1 helpful, NULL never rated. NULL is NOT neutral: any report over this column must state how many answers were rated at all, or silence starts reading as approval.';
comment on column ai_conversations.rating_note is
  'What was wrong, in the asker''s words. Worth more than the rating itself — "wrong" is a data point, "it quoted paid credits when I asked about free ones" is a fix.';
