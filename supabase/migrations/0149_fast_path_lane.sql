-- 0149 — ROADMAP 16.A.6. THE FAST-PATH ROUTER SHIPS ITS FIRST REAL ANSWER,
-- widening the lane CHECK constraint exactly the way migration 0148's own
-- header said to: "one `ALTER TABLE ... DROP CONSTRAINT ... ADD CONSTRAINT
-- ...`". Confirmed against the live database before writing this, not
-- assumed: the constraint 0148 added is auto-named
-- `ai_conversations_lane_check` (Postgres's default for an unnamed CHECK
-- added inline with `add column ... check (...)`), and its definition is
-- exactly `lane IS NULL OR lane = ANY (ARRAY['static_answer', 'cache_hit',
-- 'model'])`.
--
-- ── WHAT 'fast_path' MEANS, so this migration reads standalone ─────────────
--
-- `lib/brain/fast-path.ts` (16.A.6): a small, fixed set of question SHAPES —
-- not a classifier, a regex — resolved by calling the ONE real tool
-- (search_clients/find_client/website_360) through the SAME
-- executeBrainTool() the model's own tool dispatch uses, so capability
-- gating and `stripDeep`/`redactMoney` run unchanged. If the match is not
-- unambiguous once the real data comes back — 0 or 2+ resolved entities, 0
-- or 2+ live lines of the requested type, 0 or 2+ active maintenance
-- contracts — it returns null and the question falls through to the
-- ordinary model lane with no side effect. Answered by a template, not a
-- model, which is what makes this a FOURTH lane rather than a faster path
-- through the third.
--
-- ── NO BACKFILL, UNLIKE 0148's ──────────────────────────────────────────────
--
-- Nothing has ever produced `lane = 'fast_path'` before this code deploys —
-- the whole point of 0148 leaving it out of the constraint was that no
-- writer existed yet. So this is purely a widening: every row written before
-- today keeps whatever one of the original three values it already has, and
-- `lane` stays NOT NULL throughout (untouched by this migration).
--
-- ── STILL NOT NAMED, DELIBERATELY (0096's reasoning, unchanged) ────────────
--
-- `lane` remains the closed, code-owned vocabulary 0148 described (like
-- `tier`, unlike `routing_label`) — this is the second time it has changed,
-- and it changes by the same mechanism each time: the code ships the new
-- branch, then the schema admits what the code can now produce. Never the
-- other way round.

alter table ai_conversations drop constraint ai_conversations_lane_check;

alter table ai_conversations
  add constraint ai_conversations_lane_check
    check (lane is null or lane in ('static_answer', 'cache_hit', 'model', 'fast_path'));

comment on column ai_conversations.lane is
  '16.A.11 / 16.A.6. static_answer | cache_hit | model | fast_path. Which of the four did-a-model-run paths answered this turn - decided once in app/api/brain/ask/route.ts at the same points model_used is set, never inferred after the fact. fast_path (16.A.6, migration 0149): lib/brain/fast-path.ts answered from one real tool call and a template, no model in the path. Distinct from routing_label (0096), which answers WHICH TIER and stays null for static_answer/cache_hit/fast_path because none of the three picks one. deadline:exceeded is lane=model: a model genuinely ran and spent its wall-clock budget, which is a model-lane OUTCOME, not an absence of one. NOT NULL, no default, on purpose - a default of model fails open exactly where this column exists to tell the difference.';
