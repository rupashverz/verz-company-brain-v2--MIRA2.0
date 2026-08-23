-- 0098 — §15.1.7 / ROADMAP 16.0.2.7. Say what a turn WAS, instead of inferring
-- it from which door it came through.
--
-- ── WHAT IS ALREADY RIGHT, AND MUST STAY RIGHT ──────────────────────────────
--
-- The spend cap sums `cost_usd` across every conversation in the Singapore day
-- with no filter at all, so **eval cost already reaches the cap**. That is
-- correct and this migration does not touch it: an eval run spends real money
-- at a real provider, and a cap that ignored it would be a cap you could walk
-- straight past by running the suite.
--
-- ── WHAT IS INFERRED, AND SHOULD NOT BE ─────────────────────────────────────
--
-- The adoption figures on `/admin` separate people from machines with
-- `channel !== 'api'`. That was a good call — the first version reported 289
-- questions when real human usage was 37, and *"a dashboard that overstates its
-- own success is worse than no dashboard"* is written beside it.
--
-- But the door is a PROXY for the thing, and the two come apart in both
-- directions:
--
--   * a future integration serving real staff over the API is counted as a
--     machine, understating adoption
--   * an eval pointed at the `web` channel is counted as a person, overstating
--     it — in the flattering direction, on the one figure the programme plan
--     says decides whether this project succeeded
--
-- 522 of 586 conversations are on `api` today, so nearly the entire dataset
-- rests on that inference.
--
-- ── THE THREE VALUES ────────────────────────────────────────────────────────
--
--   human    a person asked. The only thing adoption counts.
--   eval     a test suite. Costs money, proves nothing about usage.
--   machine  our own infrastructure asking on nobody's behalf — a scheduled
--            job, a verification curl, an integration with no person behind it.
--
-- `eval` and `machine` are kept apart rather than lumped as "not human",
-- because they answer different questions: eval spend is a development cost
-- that should fall as suites are tuned, machine spend is a running cost that
-- should scale with the business. One number for both hides whichever is
-- growing.
--
-- ── NOT NULL, NO DEFAULT — AND WHICH WAY IT FAILS ───────────────────────────
--
-- Same reasoning as `models.supports_tools` in 0093. A default of `'human'`
-- fails OPEN in the one direction that matters here: any future insert that
-- forgets to state a source silently becomes adoption, and the headline number
-- starts overstating itself again with nothing on screen to say so. With no
-- default, an unstamped insert fails loudly at write time — a bug somebody
-- fixes in minutes rather than a figure nobody can trust.
--
-- ── THE BACKFILL IS AN INFERENCE, AND SAYS SO ───────────────────────────────
--
-- Existing rows carry no source and it cannot be recovered: an `api` turn from
-- 2026-08-18 might have been the eval suite or a verification call, and nothing
-- distinguishes them now. They are backfilled from EXACTLY the proxy the
-- dashboard already used — `api` -> machine, everything else -> human — so the
-- numbers do not jump on the day this lands, and the honest reading of a
-- pre-0098 row is "this is what we used to guess", not "this is what it was".

alter table ai_conversations
  add column if not exists source text
    check (source is null or source in ('human', 'eval', 'machine'));

-- Backfill from the old proxy before the NOT NULL, so the constraint can be
-- added without a default.
update ai_conversations
set source = case when channel = 'api' then 'machine' else 'human' end
where source is null;

alter table ai_conversations alter column source set not null;

comment on column ai_conversations.source is
  '15.1.7. human | eval | machine. What the turn WAS, not which door it came through. Adoption counts human only; the spend cap counts everything, because an eval spends real money. NOT NULL with no default on purpose - a default of human fails open, and any insert that forgot to state a source would silently become adoption. Rows before 0098 were backfilled from the old channel proxy (api -> machine) and are a guess, not a recovered fact.';

-- Adoption reads (source, created_at); the cap reads created_at alone and is
-- unaffected. Not partial: every row carries a value from this migration on.
create index if not exists idx_ai_conversations_source
  on ai_conversations (source, created_at desc);
