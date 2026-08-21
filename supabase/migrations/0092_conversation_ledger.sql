-- 0092 — §15.1.3 / ROADMAP 16.0.2.3. The ledger.
--
-- WHAT IT IS FOR. `ai_conversations` records what was asked and what came back
-- and almost nothing about HOW. Which agent answered, over which channel, at
-- which tier, through which reasoner, on which provider, under which prompt —
-- none of it is stored. So every question about the system's own behaviour is
-- currently answered by inference:
--
--   "is the cheap tier hurting quality?"    unanswerable — tier is not recorded
--   "which agent produced this?"            unanswerable — and Phase F builds
--                                           a second agent, at which point
--                                           per-agent attribution stops being
--                                           optional
--   "did that prompt version help?"         unanswerable — the route resolves
--                                           a version, uses it, and forgets it
--
-- Every column below is a value the route ALREADY HAS in hand and throws away.
-- None of them requires new work to produce, which is the difference between a
-- ledger and a wish.
--
-- SHIPPED WITH ITS WRITER, per §13. The same commit populates all six at the
-- insert site. A column that describes an intention is one a future reader
-- trusts — `laravel_client_id` was named "the join key" in two documents while
-- being 0% populated, and two code paths came to depend on it.
--
-- `prompt_version_id` WAS NOT IN ANY ITEM until 2026-08-21, and the
-- conformance suite is what found it. Guarantee 5 of the Reasoner interface
-- says the prompt version that ran must be recorded; the route resolves one on
-- request and there was nowhere to put it. It sits beside `reasoner_key` and
-- `provider_key` because it answers the same question — which configuration
-- produced this answer.
--
-- NO FOREIGN KEYS ON THE TEXT KEYS, deliberately. `assistant_key` and
-- `channel_key` are recorded as they were AT THE TIME. An FK would cascade or
-- block when an assistant is retired, and the honest history of "mira answered
-- this in August" must survive mira being renamed or removed. Same reasoning
-- that keeps `tool_calls` free of an FK to `ai_conversations`.
--
-- `prompt_version_id` DOES get one, with `on delete set null`: it points at a
-- real row that is meant to be resolvable, and a dangling uuid would be worse
-- than a null.
--
-- ── THE DROP ────────────────────────────────────────────────────────────────
--
-- `ai_conversations.confidence` goes. Zero writers since migration 0003, 0 of
-- 473 rows populated, and every screen that reads it would be reporting a
-- number nobody computes.
--
-- §16 wants confidence back, for the agent registry's `confidence_threshold`
-- and for uncertainty escalation. The drop still happens, and §16 owns
-- DEFINING WHAT CONFIDENCE MEANS before anything re-adds it — what produces
-- it, on what scale, validated against what. A confidence number with no
-- definition is worse than no column: it invites false precision, and a reader
-- will believe it.

alter table ai_conversations
  add column if not exists assistant_key     text,
  add column if not exists channel_key       text,
  add column if not exists tier              text
    check (tier is null or tier in ('cheap', 'medium', 'strong')),
  add column if not exists reasoner_key      text,
  add column if not exists provider_key      text,
  add column if not exists prompt_version_id uuid
    references assistant_prompt_versions(id) on delete set null;

alter table ai_conversations drop column if exists confidence;

alter table tool_calls
  add column if not exists assistant_key text,
  add column if not exists employee_id   uuid references employees(id) on delete set null;

-- The per-agent screens filter on these two, and Phase F multiplies the number
-- of agents. Partial indexes: rows written before this migration are null, and
-- an index over 473 nulls helps nobody.
create index if not exists idx_ai_conversations_assistant
  on ai_conversations (assistant_key, created_at desc)
  where assistant_key is not null;

create index if not exists idx_tool_calls_assistant
  on tool_calls (assistant_key)
  where assistant_key is not null;

comment on column ai_conversations.assistant_key is
  '15.1.3. Which agent answered, as it was AT THE TIME - no FK, so the history survives an agent being renamed or retired. Null on rows written before 0092.';
comment on column ai_conversations.tier is
  '15.1.3. Which tier answered. Persisted rather than only logged, so "is the cheap tier hurting quality" becomes a query instead of an inference.';
comment on column ai_conversations.prompt_version_id is
  '15.1.3, scope widened 2026-08-21 by the reasoner conformance suite. Guarantee 5: the prompt version that ran must be recorded. The route already resolves one and used to forget it.';
