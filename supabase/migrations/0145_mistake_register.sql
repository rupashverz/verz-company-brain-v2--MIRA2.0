-- 0145 — ROADMAP 16.E.14. Mistake register: "a wrong outcome recorded WITH
-- what should have happened." Not a list of failures — a negative example
-- carrying its correction, checked before similar work is attempted again.
-- "A recorded failure with no correction attached teaches avoidance, not
-- skill, which is why this is a distinct object from a low rating."
--
-- ── THE QUESTION THIS MIGRATION ANSWERS FIRST, BEFORE ANY SCHEMA ────────────
--
-- Is a mistake register a NEW table, or is it already representable by
-- `episodes` (0140) plus `teaching_corrections` (0141), both of which shipped
-- the wave immediately before this one? Measured live 2026-08-25, not
-- assumed from either migration's own header:
--
--   episodes                921 total, all origin='backfill'. 862 answered /
--                            59 no_match. correction_source / correction_ref /
--                            corrected_at: 0 of 921 populated — the socket
--                            0140 built is EXACTLY as empty as its own header
--                            measured it, one full wave later.
--   teaching_corrections     0 rows. Real, live (confirmed: a `select`
--                            against it succeeds), simply unused so far —
--                            nobody has captured a real correction through
--                            `/api/admin/teaching` yet.
--
-- ── THE CASE FOR A NEW TABLE, TESTED AND NOT FOUND ───────────────────────────
--
-- This item's own brief raises the one shape that would justify a third
-- table: a mistake recorded WITHOUT a traced conversation at all — Rupash
-- telling someone directly "MIRA got this wrong, here's what should have
-- happened," with no `ai_conversations` row behind it. Checked against
-- `teaching_corrections`' actual, already-shipped shape rather than assumed:
-- `conversation_id`, `original_question` and `original_answer` are ALL
-- nullable, and 0141's own header designed it that way on purpose — quoting
-- Rupash's reframing verbatim: "it is not just about the maintenance ticket,
-- it is for anything that agents do." The standalone-observation case is not
-- a gap; it is the exact case that column nullability was built for, one
-- wave ago, and never exercised.
--
-- The second thing a new table might buy is the roadmap's own definitional
-- test: "a negative example carrying its correction... distinct from a low
-- rating." `teaching_corrections.correction_text` is `not null` AND
-- constrained non-blank (`teaching_corrections_correction_text_not_blank`,
-- 0141). No row can exist without carrying a correction — the table enforces
-- the item's own definition BY CONSTRUCTION, which is a stronger property
-- than a view could add on top. A bare `episodes.outcome = 'no_match'` is
-- deliberately NOT read as a mistake here, for the same reason 0119 and 0140
-- both refuse to: most zero-row lookups are correct (35 of 44, measured by
-- 0119), so an uncorrected no_match is not evidence of a mistake — a low
-- rating with nothing attached, exactly what this item says is a different
-- object.
--
-- No concrete case survives this check. **No new table.** What is actually
-- missing is not an object; it is that the object 0140 already built a
-- socket for was never connected to the mechanism 0141 already built to fill
-- it — see below — and that there was no single, queryable READ surface
-- naming "the mistake register" as a thing, which is what this migration
-- adds.
--
-- ── THE REAL GAP: 0140's SOCKET WAS BUILT AND NEVER WIRED ───────────────────
--
-- `episodes.correction_source` / `correction_ref` / `corrected_at` exist
-- specifically so "whichever correction mechanism ships first" could fill
-- them (0140's own comment). 16.E.9 shipped the very next migration and is
-- exactly that mechanism — and grepped live across this whole tree,
-- `correction_source` is referenced in exactly three places: `episodes.ts`'s
-- own comment, `episodes-report.mjs` (which reads it, honestly, as always
-- zero), and `evals/episodes.mjs`. `lib/brain/teaching.ts`'s
-- `captureCorrection()` never once touches `episodes`. The socket was built,
-- the mechanism to fill it shipped, and the two were never connected — the
-- same half-wired shape CLAUDE.md already names for `channels.config` and
-- `client.money`: a control that looks configured and is not. Closed in
-- `lib/brain/mistakes.ts`'s `linkCorrectionToEpisode()`, called from
-- `captureCorrection()` itself (not from its one caller today) so every
-- future caller of the correction channel gets it automatically rather than
-- having to remember a second step.
--
-- ── WHAT THIS MIGRATION ACTUALLY ADDS: ONE VIEW, NO TABLE, NO NEW COLUMN ────
--
-- `v_mistake_register` — every `teaching_corrections` row (which, by the
-- constraint above, is definitionally eligible) left-joined to its matching
-- `episodes` row when one exists, carrying an `anchor` that names which of
-- the three real shapes a row is:
--
--   'standalone'                    conversation_id is null — a correction
--                                    about a pattern, not one traced turn.
--   'traced'                        conversation_id is set AND a completed
--                                    episode exists for it.
--   'conversation_without_episode'  conversation_id is set but no episode
--                                    exists yet (the sweep has not run since,
--                                    or the conversation died mid-loop and —
--                                    per 0140's own header — can structurally
--                                    never have an episode at all).
--
-- No new table, no new column, no RLS decision to make: both base tables
-- already enable RLS with an `authenticated`-only select policy (0140,
-- 0141), so this view exposes nothing to any caller who could not already
-- read the same rows directly by querying `teaching_corrections` and
-- `episodes` separately and joining client-side — it is a read convenience,
-- not a new exposure. `security_invoker = true` plus the revoke from `anon`
-- below is the same two-part requirement 0116/0119/0124/0140 each restate,
-- because a view does not inherit the base tables' RLS and Supabase grants
-- SELECT on a new view to `anon` by default regardless.
--
-- ── "CHECKED BEFORE SIMILAR WORK IS ATTEMPTED AGAIN" — A READER, NOT A LOG ──
--
-- The roadmap item's own phrase implies a real lookup, not a table nothing
-- queries. `lib/brain/mistakes.ts`'s `findSimilarMistakes()` answers "has
-- something like this happened before" by reusing `signal-detect.ts`'s
-- `similarity()` (token-containment over question text) against a query's
-- text — the SAME primitive 16.E.1's re-ask detector already validated
-- against real data, not a fourth definition of "these two questions are
-- about the same thing" invented for this table. Not wired into the live
-- reasoner path (no autonomous procedure store exists yet — that is 16.E.15,
-- explicitly gated on this item), but proven, live, against real
-- infrastructure by `scripts/mistakes-lookup.mjs` and `evals/mistakes.mjs`.
--
-- ── HONEST STATE ON THE DAY THIS LANDS ───────────────────────────────────────
--
-- `v_mistake_register` holds 0 rows today, because `teaching_corrections`
-- holds 0 rows today — not a bug in this view, the same honest starting
-- point `renewal_outcome_links` (0142) shipped at. `scripts/mistakes-measure.mjs`
-- reports this directly rather than a view that returns nothing looking like
-- a view that was never checked.

create or replace view v_mistake_register with (security_invoker = true) as
select
  tc.id,
  tc.corrected_at,
  tc.destination,
  tc.status,
  tc.correction_text,
  tc.original_question,
  tc.original_answer,
  tc.corrected_by_employee_id,
  tc.corrected_by_hint,
  tc.channel_key,
  tc.conversation_id,
  e.outcome                    as episode_outcome,
  e.outcome_detail              as episode_outcome_detail,
  e.occurred_at                 as episode_occurred_at,
  case
    when tc.conversation_id is null then 'standalone'
    when e.conversation_id is not null then 'traced'
    else 'conversation_without_episode'
  end                            as anchor
from teaching_corrections tc
left join episodes e on e.conversation_id = tc.conversation_id;

-- A view does not inherit the base tables' RLS, and Supabase grants SELECT on
-- a new view to `anon` by default regardless — 0116/0119/0124/0140's note,
-- repeated because the failure is silent. `security_invoker` above closes the
-- first half; this revoke closes the second.
revoke all on table public.v_mistake_register from anon;

comment on view v_mistake_register is
  '16.E.14. The mistake register: every teaching_corrections row (which by that table''s own NOT NULL + non-blank constraint on correction_text can only exist carrying a correction) left-joined to its matching episode when one exists. No new table — investigated live 2026-08-25 and found no case episodes+teaching_corrections could not already represent; see this migration''s header. anchor distinguishes standalone (no conversation_id), traced (conversation_id with a completed episode) and conversation_without_episode (conversation_id set, no episode yet — sweep has not run, or the conversation died mid-loop and per 0140 can never have one). 0 rows on the day this landed: teaching_corrections itself held 0 rows, honestly, not a defect in this view.';

comment on column v_mistake_register.anchor is
  'standalone | traced | conversation_without_episode. A correction is not required to be anchored to one conversation at all (0141''s own design, for corrections about a pattern of behaviour) - this column names which of the three real shapes a given row is rather than leaving a reader to infer it from two nullable columns.';

-- ---------------------------------------------------------------------------
-- Self-check: the migration is not decorative on the day it lands.
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from information_schema.views
     where table_schema = 'public' and table_name = 'v_mistake_register'
  ) then
    raise exception '0145: v_mistake_register view did not attach.';
  end if;
end $$;
