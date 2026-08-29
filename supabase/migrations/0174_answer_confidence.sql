-- Verz Company Brain — 0174: `ai_conversations.confidence`, and what it means.
-- 16.E.11, uncertainty escalation. Built on Rupash's instruction to start the
-- gated Phase E items.
--
-- ── THE ROADMAP DESCRIBED A COLUMN THAT DOES NOT EXIST ──────────────────────
--
-- 16.E.11 reads: *"`escalation_routes` has 7 rows naming who handles what;
-- `ai_conversations.confidence` is 0 of 472 populated. Both halves exist,
-- nothing connects them."*
--
-- The first half is true. The second is not: **there is no `confidence` column
-- on `ai_conversations`.** Checked against the live table before writing this.
-- "0 of 472 populated" reads as *a column exists and nothing writes to it*,
-- which is a wiring job; the truth was *there is nothing to write to*, which is
-- a schema job. Same family as `laravel_client_id`, which this repo's own
-- conventions list called "the join key back to Laravel" while it was 0%
-- populated and structurally impossible to populate.
--
-- ── DERIVED FROM THE TRACE, NEVER SELF-REPORTED ─────────────────────────────
--
-- The obvious implementation is to ask the model how confident it is. This repo
-- already has the phrase for why that fails, from `provenance.ts`: *"an
-- inference wearing a citation."* A model asked to rate itself produces a number
-- that is fluent, stable and evidence-free — and worse, it is systematically
-- confident when confabulating, because confabulation and recall feel identical
-- from the inside.
--
-- So this is derived from `tool_calls`, the record of what actually executed,
-- which cannot flatter. Every signal is a fact about the run:
--
--   * no tool ran at all       — answered from the prompt, nothing checked
--   * every tool returned zero — looked, found nothing, answered anyway
--   * a tool errored           — part of the picture is missing
--
-- The ceiling this imposes is real and worth stating: it measures whether the
-- answer had EVIDENCE, not whether the answer is CORRECT. A well-sourced wrong
-- answer scores high. That is narrower than "confidence" usually implies, and
-- narrowing it is what makes it trustworthy — the column comment says so,
-- because a number with this name invites the broader reading.
--
-- ── NULLABLE, DELIBERATELY ──────────────────────────────────────────────────
--
-- 1,822 existing rows have no trace-derived score and backfilling one would be
-- inventing it. NULL means "not scored", which is honestly different from
-- "scored low" — the distinction 0051 insisted on for feedback, where
-- *"unrated is never folded into neutral, because treating silence as approval
-- is how a feedback system lies."*

alter table ai_conversations
  add column confidence numeric(3, 2)
    check (confidence is null or (confidence >= 0 and confidence <= 1));

comment on column ai_conversations.confidence is
  '16.E.11. DERIVED FROM THE TOOL TRACE, never self-reported by the model — 0 = nothing was checked, 1 = every tool that ran succeeded and returned rows. It measures whether the answer had EVIDENCE, not whether it is CORRECT: a well-sourced wrong answer scores high. NULL means not scored (a row predating this column, or a turn whose trace was lost), which is deliberately different from scored-low.';

-- Why it scored what it scored. Without this the number is unauditable, and an
-- unauditable score is one nobody can act on or argue with — the same reason
-- 16.E.2 specifies that `learning_candidates` carries its signal and its
-- decider rather than just its verdict.
alter table ai_conversations
  add column confidence_reasons text[];

comment on column ai_conversations.confidence_reasons is
  'The named facts behind `confidence` — e.g. {no_tools_ran}, or {tool_errored,all_tools_empty}. Stored rather than recomputed because `tool_calls` can be pruned, and because a score whose reasoning cannot be read is one nobody can challenge.';

-- Only the rows anybody actually queries: those scored low enough to be worth a
-- person's attention. A full index over a mostly-null column would be larger
-- and less useful than a partial one.
create index ai_conversations_low_confidence_idx
  on ai_conversations (created_at desc)
  where confidence is not null and confidence < 0.5;

do $$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_name = 'ai_conversations' and column_name = 'confidence'
  ) then
    raise exception '0174: the confidence column was not created.';
  end if;

  -- THE CONSTRAINT IS THE POINT, so it is checked rather than trusted.
  --
  -- The first version of this block probed it by INSERTING a row with
  -- confidence 1.5 and expecting a check_violation. It never got that far:
  -- `ai_conversations.source` is NOT NULL, so the insert failed on a different
  -- constraint and the migration aborted having proven nothing about this one.
  -- A test that fails before reaching its subject is worse than no test — it
  -- reads as coverage.
  --
  -- Rewritten as a catalog assertion rather than fixed by supplying `source`,
  -- because the fixed version would write a probe row into the LIVE logging
  -- table that feeds the spend cap and the admin dashboards. This repo has been
  -- bitten by exactly that: Phase G's trigger monitor counted the day-one seed
  -- fixture as a real document. A migration should not add a row to production
  -- to prove a constraint it can read directly.
  if not exists (
    select 1
      from pg_constraint c
      join pg_class t on t.oid = c.conrelid
     where t.relname = 'ai_conversations'
       and c.contype = 'c'
       -- MATCHED ON THE OPERATORS, NOT ON THE LITERAL TEXT. The first version
       -- looked for '<= 1' and found nothing: Postgres normalises a stored
       -- constraint, so what is actually recorded is
       -- `((confidence >= (0)::numeric) AND (confidence <= (1)::numeric))`.
       -- Asserting against source text you did not read back is how a check
       -- ends up testing your memory of a format rather than the database.
       and pg_get_constraintdef(c.oid) like '%confidence%'
       and pg_get_constraintdef(c.oid) like '%>=%'
       and pg_get_constraintdef(c.oid) like '%<=%'
  ) then
    raise exception '0174: no CHECK constraint bounding confidence to 0..1 was found on ai_conversations.';
  end if;
end
$$;
