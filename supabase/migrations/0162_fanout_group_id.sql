-- 0162 — wiring 16.F.19 (agent-level fan-out) into /api/brain/ask.
--
-- A fanned-out turn writes one `ai_conversations` row PER PARTICIPATING
-- AGENT, correctly attributed (real cost, real usage, real trace) — not one
-- combined row credited to the door's gate agent. Decided directly with
-- Rupash, weighing both: the alternative would mean a specialist that only
-- ever answers through fan-out reads "0 questions this week" on its own
-- `/admin/assistants/[key]` dashboard (16.F.18) — the SAME "looks complete,
-- silently is not" shape this page's own existing unattributed-turns banner
-- already exists to name, not repeat. The cost is a raw "questions
-- answered" count inflating by participant-count on the rare turns that
-- fan out (2 of 56 real questions in a live sweep the day this was built) —
-- a visible, explainable imprecision, never a silent gap.
--
-- `fanout_group_id` correlates those N rows back into one user-facing
-- exchange. Nullable, and every existing row is NULL — this changes nothing
-- for a request that does not fan out, the same behaviour-preserving
-- default every column in this codebase ships with (15.2.2's rule, applied
-- again). NOT YET READ by anything — no rollup UI is built this wave — the
-- same shape `reasoner_key` (0110) shipped in: the WRITER exists in this
-- change: a future "distinct exchanges, not raw rows" view is additive on
-- top of it, not a migration this table would need again.

alter table ai_conversations
  add column if not exists fanout_group_id uuid;

comment on column ai_conversations.fanout_group_id is
  '16.F.19 wiring. NULL for an ordinary single-agent turn (every row before this migration, and most after it). Set to the SAME value on every row a single fan-out turn wrote — one per participating agent, each correctly attributed via assistant_key — so a future rollup can group them back into one user-facing exchange. Not read by anything yet.';

create index if not exists idx_ai_conversations_fanout_group
  on ai_conversations(fanout_group_id)
  where fanout_group_id is not null;
