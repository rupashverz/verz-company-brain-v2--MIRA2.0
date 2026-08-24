-- 0140 — ROADMAP 16.E.13. The unit of work, which had no home in the schema.
--
-- `tool_calls` (0049) records a STEP: "searched clients, 3 rows, 540ms". An
-- EPISODE is the JOB that step belonged to: what was asked, what was done,
-- how it ended, and what a human changed afterward. Stages 3-5 of the
-- apprenticeship Rupash described on 2026-08-21 — doing, being corrected,
-- teaching the next person — have no object to attach to without this one,
-- and every learning item below it in Phase E (16.E.14 mistake register,
-- 16.E.15 procedure store, 16.E.16 synthesis-generalised) reads it.
--
-- ── EVERY NUMBER THIS ITEM OR CLAUDE.md TOUCHES, RE-MEASURED LIVE 2026-08-24,
--    NOT TRUSTED FROM EITHER ──────────────────────────────────────────────────
--
-- `scripts/episodes-measure.mjs`, run against v2 before this file was written:
--
--   921    ai_conversations rows today. 0119's header quoted 751 the SAME DAY
--          — the ledger grew ~170 rows between that migration and this one,
--          which is the point of re-measuring rather than reusing a sibling
--          migration's number.
--   550 machine / 64 human / 307 eval — the eval share is large because this
--          wave's siblings (16.E.9, 16.E.10) and this lane's own probing both
--          write real rows.
--   632    conversations with >=1 tool_calls row. 289 have none at all — MIRA
--          answered without calling a tool, which is a legitimate episode
--          with an empty "what was done", not a gap in either table.
--   0 of 921 ever rated, 0 of 921 ever triaged. HELD from 0119's 0-of-751 —
--          neither existing human-decision mechanism has fired since, so the
--          correction socket below starts genuinely empty, not under-measured.
--
-- Previewed against `lib/brain/episodes.ts`'s `buildEpisodes()` before this
-- table existed (the function needs no database): 862 would land 'answered',
-- 59 'no_match' — 45 of those 59 are eval traffic re-asking one fixture
-- question, not a real failure rate. The report script splits by source for
-- exactly this reason.
--
-- ── WHY `conversation_id` IS A HARD FOREIGN KEY, UNLIKE `tool_calls` AND
--    `learning_signals` ──────────────────────────────────────────────────────
--
-- Both of those tables deliberately have none, because either can be written
-- for a question that never got an answer — 0049's whole argument is that a
-- trace surviving a mid-loop death is the trace most worth keeping. Confirmed
-- directly against `app/api/brain/ask/route.ts` rather than assumed: its
-- `catch` block writes a trace on a `ReasonerError` and explicitly does NOT
-- insert an `ai_conversations` row (the comment there reads "no
-- `ai_conversations` row is written here"). So there is no such thing as an
-- episode for a question that died mid-loop, only ever a `tool_calls` trace,
-- which 0049 already provides. An episode is built FROM a completed
-- conversation, which makes the FK a correct constraint, not a limitation —
-- and `on delete cascade` because an episode describing a conversation that no
-- longer exists describes nothing.
--
-- ── ONE ROW PER CONVERSATION, BY CONSTRUCTION — NO SEPARATE DEDUPE KEY ───────
--
-- `learning_signals` needed `dedupe_key` because one conversation can produce
-- several signals (a re-ask AND a dead end on the same question). An episode
-- cannot: it IS the conversation, not an observation about it, so
-- `conversation_id unique` is already the idempotency key a re-run of the
-- sweep upserts against. Copying 0119's separate key here would be the same
-- mistake as copying its columns without checking whether this table's shape
-- needs them.
--
-- ── OUTCOME IS AN OBSERVABLE FACT, NEVER A STORED VERDICT ────────────────────
--
-- "How it ended" for a QUESTION is not success/failure the way a task's would
-- be — the item's own text says so. The two values are exactly what
-- `lib/brain/signal-detect.ts` already established for a dead end, reused
-- rather than reimplemented: `answered` (nothing claims a lookup came back
-- empty) or `no_match` (the answer said it could not find something, or a
-- LOOKUP_TOOLS call returned zero rows). `no_match` is not a claim the episode
-- went badly — 0119 measured that most zero-row lookups are CORRECT (35 of
-- 44 named something genuinely absent) — and whether THIS episode's no_match
-- was warranted is computed by a reader against today's corpus, never stored,
-- for the identical reason 0119 never stores its corpus-gap/search-gap
-- verdict: a needle unfindable when asked (`CareCorner`) can become findable
-- later (0057), and a stored verdict would then be a wrong answer arriving as
-- a right one.
--
-- Neither `refused` nor `errored` is in the vocabulary, and that is structural
-- rather than an oversight: a refusal (`access_refusals`, 0097) never becomes
-- a conversation, and neither does a reasoner death (see above). Both are
-- real endings and both are already captured — a refusal by `access_refusals`,
-- a mid-loop death by `tool_calls` alone — just never by this table. An
-- episode can only describe an ending that produced an answer.
--
-- ── THE CORRECTION COLUMNS ARE A SOCKET, NOT A FEATURE ───────────────────────
--
-- "What a human changed afterward" has no mechanism yet. 16.E.9 (human
-- teaching interface) is being built this exact wave, in parallel, by a
-- sibling lane, and is explicitly not this migration's to build. So
-- `correction_source` / `correction_ref` / `corrected_at` are nullable and, as
-- measured above, empty on every row today.
--
-- This is deliberately NOT the `laravel_client_id` shape — a column named as
-- a join key while structurally unable to ever hold one, dropped in 0010 for
-- exactly that reason, and the same failure 0086 names for
-- `requested_by_client_contact_id`. 0086's own test is three conditions, and
-- this fails all three the way a dead column would need to pass: it is named
-- by an OPEN roadmap item actively being built this wave (16.E.9), not a
-- closed or invented one; it has a READER (`scripts/episodes-report.mjs`
-- reports the count honestly, as zero, rather than omitting the line); and it
-- is documented here as empty BY MEASUREMENT, not claimed as populated.
--
-- POINTER, NEVER A COPY — 0119's rule for `access_refusals`, applied again.
-- `correction_ref` is kept as text rather than uuid for the same reason
-- `learning_signals.source_ref` is: a future mechanism keyed on something
-- other than a uuid needs no column change. `corrected_at` is copied from
-- THAT mechanism's own row, never `now()` — the identical occurred-vs-detected
-- split this table already applies to itself below.

create table if not exists episodes (
  id              uuid primary key default gen_random_uuid(),

  /* WHAT WAS ASKED. Hard FK — see header for why this table can afford one
     where tool_calls and learning_signals deliberately cannot. WHAT WAS DONE
     is deliberately not a column: it is every tool_calls row sharing this id,
     read by joining, never restated here as a count or a list. */
  conversation_id uuid not null unique references ai_conversations(id) on delete cascade,

  /* WHEN THE WORK HAPPENED, copied from ai_conversations.created_at. Never
     now() — same split 0119 and 0112 both made so a backfill cannot look like
     it all happened this morning. */
  occurred_at     timestamptz not null,
  /* WHEN WE WROTE THIS ROW DOWN. Always now() at insert time. */
  detected_at     timestamptz not null default now(),

  /* Which pass produced this row. Identical meaning to learning_signals.origin
     (0119): backfill = the first sweep over existing history; sweep = every
     run after it. */
  origin          text not null default 'sweep'
    check (origin in ('backfill', 'sweep')),

  /* HOW IT ENDED. Two values, both observable facts about the conversation
     that already exists, never a correctness judgement. See header. */
  outcome         text not null
    check (outcome in ('answered', 'no_match')),
  /* SUMMARY, NEVER A PAYLOAD — 0049's rule, applied again. Small and
     structural: { not_found_text: bool, dead_end_tool_calls: int }, exactly
     what lib/brain/episodes.ts's deriveOutcome() computed it from. */
  outcome_detail  jsonb not null default '{}'::jsonb,

  /* WHAT A HUMAN CHANGED AFTERWARD — a socket, not a feature. See header for
     why these three are nullable and empty by measurement rather than a
     laravel_client_id-shaped promise. Populated by whichever correction
     mechanism ships first (16.E.9 or otherwise): correction_source names it,
     correction_ref is that mechanism's own row id, corrected_at is copied
     from that row, never now(). */
  correction_source text,
  correction_ref     text,
  corrected_at        timestamptz
);

-- The two queries this table exists to answer: newest first, and "how many
-- episodes ended which way, most recent first" — same shape as
-- idx_learning_signals_recent / idx_learning_signals_type (0119).
create index if not exists idx_episodes_recent
  on episodes (occurred_at desc);
create index if not exists idx_episodes_outcome
  on episodes (outcome, occurred_at desc);
-- Partial: the query is "which episodes were later corrected", and almost
-- every row will have corrected_at null until 16.E.9 ships a writer — an
-- index over mostly-null rows helps nobody, same reasoning as
-- idx_conversations_rated (0051) and idx_ai_conversations_assistant (0092).
create index if not exists idx_episodes_corrected
  on episodes (corrected_at desc)
  where corrected_at is not null;

comment on table episodes is
  '16.E.13. One row per completed conversation: the unit of work tool_calls steps belong to. Thin wrapper by design - who asked and what was done are one join to ai_conversations/tool_calls away, never copied here. conversation_id is a hard FK (unlike tool_calls/learning_signals) because a conversation that died mid-loop never gets an ai_conversations row at all (confirmed against app/api/brain/ask/route.ts), so there is no orphan case to protect against.';

comment on column episodes.conversation_id is
  'The one column that answers "what was asked". Unique + hard FK + on delete cascade: an episode describing a conversation that no longer exists describes nothing. Also the natural idempotency key for a re-run of the sweep - no separate dedupe_key needed, unlike learning_signals, because this table is 1:1 with a conversation rather than 1:many.';

comment on column episodes.outcome is
  'answered | no_match. An OBSERVABLE fact - reused from lib/brain/signal-detect.ts''s existing dead-end rule, not reinvented - never a correctness verdict. Whether a no_match was the RIGHT ending is computed by a reader against today''s corpus, same as 0119''s corpus-gap/search-gap split: a needle unfindable when asked can become findable later, and a stored verdict would be a wrong answer arriving as a right one. refused and errored are absent from the vocabulary because neither ending ever produces an ai_conversations row to attach an episode to - see the migration header.';

comment on column episodes.correction_source is
  'A socket, not yet a feature. Which mechanism recorded a human correction of this episode - null on every row as of 2026-08-24 because nothing produces one yet. 16.E.9 (human teaching interface, in progress the same wave as this migration) is the most likely first writer, but this column does not assume it: any future correction mechanism can claim it. See the migration header for why this is not the laravel_client_id anti-pattern.';

comment on column episodes.correction_ref is
  'POINTER, NEVER A COPY - 0119''s rule for access_refusals, applied here. The correction''s own row id in whatever table correction_source names. Text, not uuid, so a future mechanism keyed on something else needs no column change.';

comment on column episodes.corrected_at is
  'When the correction happened, copied from the correction''s own row - never now(). Null today on every row, by measurement, not by omission.';

comment on column episodes.origin is
  'backfill = the first sweep over existing ai_conversations history; sweep = every run after it. Identical meaning to learning_signals.origin (0119) - a backfilled episode stays marked as archaeology forever, so a report over this table cannot mistake ten days of history for ten days of live capture.';

-- ---------------------------------------------------------------------------
-- RLS: THE SAME SHAPE AS EVERY OTHER TABLE IN THIS SCHEMA (0004 / 0029 / 0080
-- / 0097 / 0119 / 0124). On, one select policy for `authenticated`, no
-- insert/update/delete policy; writes stay with the service role.
--
-- NOT OPTIONAL AND EASY TO FORGET: 0080 exists because seven tables shipped
-- without it and sat readable through the anon key. RLS on with NO policy
-- returns `[]` with `error: null`, which reads as an empty table rather than
-- a refusal — silent in the direction that hides it.
-- ---------------------------------------------------------------------------
alter table episodes enable row level security;

create policy "episodes readable by authenticated"
  on episodes for select to authenticated using (true);

-- ---------------------------------------------------------------------------
-- ONE VIEW, so a future reader (16.E.14, 16.E.15, 16.E.16, or an eventual
-- /admin/episodes) and this lane's own report script count the same thing —
-- same reasoning as v_service_expiry, v_learning_signal_summary and
-- v_synthesis_progress. asked_by_source is in the group key rather than
-- filtered out, matching v_learning_signal_summary's own argument: eval and
-- machine traffic is most of the ledger (307 + 550 of 921, measured above),
-- and a summary that hid them would report fixture runs as staff behaviour.
-- ---------------------------------------------------------------------------
create or replace view v_episode_summary with (security_invoker = true) as
  select
    ac.source                    as asked_by_source,
    e.outcome,
    e.origin,
    (e.corrected_at is not null) as corrected,
    count(*)                     as episodes,
    min(e.occurred_at)           as first_seen,
    max(e.occurred_at)           as last_seen
  from episodes e
  join ai_conversations ac on ac.id = e.conversation_id
  group by 1, 2, 3, 4;

-- A VIEW DOES NOT INHERIT THE BASE TABLE'S RLS, AND SUPABASE GRANTS SELECT ON
-- IT BY NAME — 0116's note for functions, 0119's and 0124's for views,
-- repeated a fourth time because the failure is silent: `security_invoker`
-- closes the first half (the view now runs as the caller, so RLS on
-- `episodes` and `ai_conversations` actually applies), the revoke closes the
-- second (Supabase's default privileges on `public` would otherwise hand
-- `anon` the SELECT regardless).
revoke all on table public.v_episode_summary from anon;

comment on view v_episode_summary is
  '16.E.13. Episode counts split by who asked, how it ended, whether it was backfilled, and whether it was later corrected. security_invoker plus a revoke from anon: a view does not inherit the base tables RLS and Supabase grants SELECT on it by name regardless.';
