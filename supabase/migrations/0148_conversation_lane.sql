-- 0148 — ROADMAP 16.A.11. THE LANE, decided once per request and logged on
-- the conversation — not inferred afterwards from which sentinel happens to
-- sit in model_used.
--
-- ── THE ITEM'S OWN PREMISE WAS BACKWARDS, CHECKED BEFORE BUILDING ANYTHING ──
--
-- 16.A.11's header says 16.A.5 and 16.A.6 "already BUILD the third lane," past
-- tense. Checked against the live code and ROADMAP.md, not assumed: 16.A.5
-- (answer cache, 0115) really is done. 16.A.6 (fast-path router) is not —
-- five unstruck sub-items, and 16.A.6.5 is written EXPECTING this migration's
-- mechanism to already exist ("16.A.11.2 logs which lane served each
-- request"). So the dependency runs from 16.A.6 to 16.A.11, not the reverse.
--
-- And there is a THIRD real no-model path that neither 16.A.11's own header
-- nor the ADR's "Fast lane" row named: the identity fast path
-- (`isIdentityQuestion`, model_used = 'static:introduction') has been
-- answering with no model call since before either 16.A.5 or 16.A.6 existed.
-- Measured 2026-08-25 (`node scripts/lane-split-measure.mjs`): it is 14.1% of
-- HUMAN traffic (9 of 64) — a bigger share than the cache, which has served
-- **zero** hits in production because BRAIN_ANSWER_CACHE defaults off.
--
-- ── WHY A NEW COLUMN, HAVING CHECKED DERIVABILITY FIRST ─────────────────────
--
-- model_used already distinguishes every branch uniquely today:
-- 'static:introduction' (this fast path), 'cache:hit' (CACHE_HIT_MODEL,
-- lib/brain/answer-cache.ts), else a model ran. So the SPLIT is technically
-- readable from an existing column with two known literals — and a script
-- that does exactly that (scripts/lane-split-measure.mjs) ships alongside
-- this migration and runs whether or not this column exists yet.
--
-- What a script deriving it after the fact cannot do is satisfy 16.A.11.2's
-- own text: "the lane is CHOSEN... and LOGGED on the conversation." A value
-- reverse-engineered from a sentinel string is an inference an analyst makes;
-- it is not something the system itself decided. `model_used`'s job is to
-- record WHICH MODEL answered (or the sentinel standing in for "none did"),
-- not to double as an undocumented lane encoding that every future reader has
-- to know two magic strings to decode. That is the same shape 0096 rejected
-- for `routing_label` sitting inside `tier` — a second fact does not belong
-- folded into a column whose name describes the first one.
--
-- So: a new column, but not a decorative one. It is written by the request
-- path (an effect: four call sites in app/api/brain/ask/route.ts, mirroring
-- exactly where `modelUsed` is already set) and read by a measurement script
-- and an eval (real readers) — the opposite shape from `client.money` or
-- `model_providers.status`, which existed and were read/enforced by nothing.
--
-- ── STRUCTURAL, LIKE `tier` — NOT DESCRIPTIVE, LIKE `routing_label` ─────────
--
-- 0096 chose NO CHECK constraint for `routing_label` because its vocabulary
-- lives in router.ts and can change with a deploy — a write refused at 3am to
-- protect a column read only by dashboards is the wrong trade for a
-- classifier's free-form verdict. `lane` is a different shape: its values ARE
-- the branches of this one route's control flow, closed and owned entirely by
-- this repo, changing only when a wave deliberately adds a lane. That is
-- `tier`'s shape (cheap|medium|strong, constrained since 0092), not
-- `routing_label`'s — so this column is constrained the same way `tier` and
-- `source` (0098) are.
--
-- `fast_path` (16.A.6, not yet built) is DELIBERATELY NOT in the constraint
-- below. Reserving a value nothing can write yet is the exact placeholder
-- shape this item was told to avoid — a control that LOOKS like it already
-- covers the fast-path router and covers nothing, because nothing can ever
-- produce that value today. Widening this constraint when 16.A.6 ships its
-- first real no-model answer is one `ALTER TABLE ... DROP CONSTRAINT ... ADD
-- CONSTRAINT ...` — cheap, and the honest order: the code changes, then the
-- schema admits what the code can now produce, never the other way round.
--
-- ── NOT NULL, NO DEFAULT — AND WHICH WAY IT FAILS (0098's own reasoning) ────
--
-- A default of 'model' would fail OPEN: any future insert site that forgets
-- to set `lane` silently reports "a model answered this", which is false for
-- exactly the two cases this column exists to distinguish. With no default,
-- an unstamped insert fails loudly at write time — caught in minutes, not
-- quietly overstating "no model" or "model" traffic in a dashboard nobody
-- re-derives from first principles.
--
-- ── THE BACKFILL IS NOT A GUESS, UNLIKE 0098's ──────────────────────────────
--
-- 0098's `source` backfill inferred from a proxy (`channel = 'api'`) and said
-- so plainly — the honest reading of a pre-0098 row is "what we used to
-- guess". This backfill is different in kind: `model_used` has held exactly
-- two sentinel literals plus real model ids since the columns it reads were
-- introduced, and the mapping below is EXACT, not inferred. Checked against
-- every one of the 975 real rows on record before writing this migration
-- (`node scripts/lane-split-measure.mjs`): zero rows have a null model_used,
-- exactly four distinct model_used values exist ('static:introduction',
-- 'kimi-k3', 'kimi-k2.6', 'deadline:exceeded'), and every one of them maps
-- unambiguously through the CASE below. Zero backfill mismatches.
--
-- ── SHIPPED WITH ITS WRITER AND ITS READERS, PER §13 ────────────────────────
--
--   app/api/brain/ask/route.ts        sets `lane` at the same four points it
--                                     already sets `model_used`
--   lib/brain/lane.ts                 the type, the live value list, and the
--                                     one sentinel this file's own comment
--                                     needs to name in prose
--   scripts/lane-split-measure.mjs    the measurement — reads the real column
--                                     when present, derives identically when
--                                     not (so it runs unchanged before and
--                                     after this migration is applied)
--   evals/lane.mjs                    proves the wiring and the constraint
--                                     parity; proves the cache_hit and model
--                                     cases against real history; cannot prove
--                                     fast_path because nothing produces it

alter table ai_conversations
  add column if not exists lane text
    check (lane is null or lane in ('static_answer', 'cache_hit', 'model'));

-- Backfill BEFORE the NOT NULL, same order 0098 used, for the same reason:
-- the constraint can then be added without a default.
update ai_conversations
set lane = case
  when model_used = 'static:introduction' then 'static_answer'
  when model_used = 'cache:hit' then 'cache_hit'
  else 'model'
end
where lane is null;

alter table ai_conversations alter column lane set not null;

comment on column ai_conversations.lane is
  '16.A.11. static_answer | cache_hit | model. Which of the three did-a-model-run paths answered this turn - decided once in app/api/brain/ask/route.ts at the same four points model_used is set, never inferred after the fact. Distinct from routing_label (0096), which answers WHICH TIER and stays null for static_answer/cache_hit because neither picks one. deadline:exceeded is lane=model: a model genuinely ran and spent its wall-clock budget, which is a model-lane OUTCOME, not an absence of one. NOT NULL, no default, on purpose - a default of model fails open exactly where this column exists to tell the difference. fast_path (16.A.6) is deliberately not a legal value yet; widening the CHECK constraint when that lane ships its first answer is a one-line ALTER.';

-- Reporting reads (lane, created_at) for the split, and (lane, source) for
-- the human-vs-machine-vs-eval cut lane-split-measure.mjs prints. Not
-- partial: every row carries a value from this migration on, the same as
-- 0098's source index.
create index if not exists idx_ai_conversations_lane
  on ai_conversations (lane, created_at desc);
