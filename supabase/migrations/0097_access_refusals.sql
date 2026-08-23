-- 0097 — §15.1.6 / ROADMAP 16.0.2.6. Every request the access rules turned
-- away, from every channel.
--
-- ── THE SCREEN ALREADY CLAIMS THIS ──────────────────────────────────────────
--
-- `/admin/activity/refusals` is headed *"Every request the access rules turned
-- away, with the reason"* and reads **`lark_events`**. So it shows Lark and is
-- blind to the web console and to API callers — two of the three doors — while
-- stating a total. A screen that says "every" and means "one third" is worse
-- than one that says nothing, because it is the screen somebody checks before
-- concluding nobody is being blocked.
--
-- `lark_events` is also the wrong home for this by construction: it is the
-- Lark webhook's own delivery ledger, keyed on `event_id`, and a web refusal
-- has no event to key on.
--
-- ── THE THREE RETURNS ───────────────────────────────────────────────────────
--
-- `/api/brain/ask` refuses in exactly three places, and they are different
-- kinds of no:
--
--   :112  WHO      identity not allowed        unknown_person | suspended
--   :141  HOW MUCH rate limit or spend cap     rate_limited | spend_capped
--   :197  WHAT     a privileged parameter      privileged_parameter
--
-- ── A DEFECT FOUND WHILE WIRING IT ──────────────────────────────────────────
--
-- The route hardcodes `reason: "rate_limited"` at :141 for BOTH limit branches,
-- because `LimitVerdict` carries a message and no reason. So a spend-cap
-- refusal has always been reported as a rate limit. Those need opposite
-- responses — raise the budget, versus find the retry loop that is hammering
-- the API — and the person reading the refusal cannot tell which they have.
-- `LimitVerdict` gains a `reason` in this same commit.
--
-- ── WHY THE QUESTION IS STORED ──────────────────────────────────────────────
--
-- Deliberate, and worth stating because it is the one case where the asker was
-- NOT granted access. `lark_events.question` already stores it for Lark
-- refusals, so this is consistency rather than a new policy — and it is the
-- operational point of the table: *"I need the renewal date for Kumon"* from an
-- unknown person is a colleague who should be added, and an unreadable id with
-- no question is indistinguishable from a bot. You cannot act on a refusal you
-- cannot read.
--
-- ── NO FK ON `channel`, AND NO CHECK ON `reason` ────────────────────────────
--
-- `channel` is recorded as it arrived. An FK to `channels` would refuse to log
-- a refusal from a door that is not registered — and `api`, which serves 522 of
-- 586 conversations, is exactly such a door today. **A logging table that can
-- refuse a write is a logging table that loses the events you most want.**
--
-- `reason` is unconstrained for the same reason `routing_label` is: the set
-- grows with the code, and a write refused at 3am to protect a reporting column
-- means a refusal nobody ever sees.

create table if not exists access_refusals (
  id            uuid primary key default gen_random_uuid(),
  created_at    timestamptz not null default now(),

  -- api | web | lark, as it arrived. See above for why this is not an FK.
  channel       text not null,

  -- unknown_person | suspended | rate_limited | spend_capped | privileged_parameter
  reason        text not null,

  -- Null when we could not resolve them, which is itself the common case for
  -- `unknown_person` and is the point rather than a gap.
  employee_id   uuid references employees(id) on delete set null,

  -- Whatever identity they presented: an email, a Lark open_id. Kept even when
  -- `employee_id` is null, because "who tried" is the question this table is
  -- read to answer.
  identity_hint text,

  -- What they were trying to ask. See the header for why this is stored.
  question      text,

  -- Operator-facing specifics: counts against a limit, spend against a cap.
  -- Separate from the message shown to the asker, which is written to be
  -- actionable by THEM and says nothing about internal thresholds.
  detail        text
);

-- The screen reads newest-first, optionally narrowed to one reason.
create index if not exists idx_access_refusals_recent
  on access_refusals (created_at desc);
create index if not exists idx_access_refusals_reason
  on access_refusals (reason, created_at desc);

comment on table access_refusals is
  '15.1.6. Every request the access rules turned away, from EVERY channel. The refusals screen previously read lark_events, so it showed Lark and was blind to the web console and API callers while claiming to show everything. Written at the three refusal returns in /api/brain/ask: identity, limits, and privileged parameters.';

comment on column access_refusals.question is
  'Stored deliberately, even though the asker was not granted access - lark_events.question already does this for Lark refusals. It is the operational point of the table: a real question from an unknown person is a colleague to add, and an id with no question is indistinguishable from a bot.';

comment on column access_refusals.channel is
  'As it arrived, with no FK to channels. An FK would refuse to log a refusal from an unregistered door - and api, which serves most traffic, is exactly such a door. A logging table that can refuse a write loses the events you most want.';

-- RLS: THE SAME SHAPE AS EVERY OTHER TABLE IN THIS SCHEMA (0004 / 0029 / 0080).
--
-- On, with one select policy for `authenticated` and no insert/update/delete
-- policy. This is an internal tool with a small known set of signed-in admins,
-- not a public app. Writes stay with the service role, which is what the API
-- layer already uses server-side and what RLS never applied to anyway.
--
-- ENABLING IT IS NOT OPTIONAL AND IS EASY TO FORGET: 0080 exists because seven
-- tables shipped without it and sat readable through the anon key. And the
-- failure is silent in the direction that hides it - RLS on with NO policy
-- returns `[]` with `error: null`, which reads as an empty table rather than a
-- refusal, so a probe can report a database as locked down when it is not.
alter table access_refusals enable row level security;

create policy "access_refusals readable by authenticated"
  on access_refusals for select to authenticated using (true);

-- ── ONE VIEW, BECAUSE THERE ARE GENUINELY TWO SOURCES ───────────────────────
--
-- `access_refusals` covers the ask route's three returns. `lark_events` covers
-- refusals that never reach it at all — the mention gate, the group-approval
-- check, the DM allowlist — because the Lark webhook turns those away before
-- calling anything. They are COMPLEMENTARY, not duplicates, and a screen that
-- reads one of them is wrong whichever one it picks.
--
-- The union lives here rather than in the page for the reason `v_service_expiry`
-- exists: two callers building the same union separately will eventually build
-- two different ones, and then the same question has two answers depending on
-- which screen you opened. It also makes paging and counting ordinary SQL
-- instead of a merge across two paginated queries.
--
-- LARK ROWS ARE NOT PARSED INTO A REASON. `lark_events.error` is free text
-- ("group oc_… is not approved for mira"), and deriving a category from it with
-- LIKE patterns is the shape that turned "Released Live app in App Store" into a
-- domain called `released`. The reason is recorded as what it truthfully is —
-- a transport-level refusal — and the original text is carried in `detail`,
-- which is what the screen shows anyway.

create or replace view v_refusals as
  select
    'access'::text                    as source,
    r.created_at,
    r.channel,
    r.reason,
    r.identity_hint,
    r.question,
    r.detail
  from access_refusals r

  union all

  select
    'lark_transport'::text            as source,
    e.created_at,
    'lark'::text                      as channel,
    -- Deliberately not parsed out of `error`. See the note above.
    'lark_transport'::text            as reason,
    e.sender_id                       as identity_hint,
    e.question,
    e.error                           as detail
  from lark_events e
  where e.status = 'rejected';

comment on view v_refusals is
  '15.1.6. Every refusal from every door, in one place. access_refusals holds the ask routes three returns; lark_events holds refusals the Lark webhook makes before calling anything - the mention gate, group approval, the DM allowlist. Complementary, not duplicates: a screen reading either one alone is wrong whichever it picks. Lark rows are NOT parsed into a reason category, because deriving one from free text is how a note became a domain called released.';
