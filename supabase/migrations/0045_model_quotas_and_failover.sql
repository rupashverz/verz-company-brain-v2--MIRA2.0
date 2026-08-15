-- 0045 — model quotas, automatic failover, and usage against them.
--
-- Rupash: "once the rate limit about to hit or reach then switch the mode
-- automatically to next model... some models has limit like claude has 4 hours
-- limit... but some are purchased token that has no limit... Also the model
-- should be smart to pick which model to pick for this task instead of default
-- models else I will lose a lot of token for small simple things but might use
-- the strongest model."
--
-- Three separate problems, and they need different mechanisms:
--
--   1. HOW MUCH IS LEFT       a quota, and it comes in three different shapes
--   2. WHAT TO USE INSTEAD    an ordered chain within the tier
--   3. WHICH TIER AT ALL      task routing, which is 0046 — different problem
--
-- THE QUOTA UNIT IS NOT ALWAYS THE SAME THING, which is why this is a pair of
-- columns rather than a number. A subscription that resets every four hours is
-- counted in REQUESTS; a prepaid token bundle is counted in TOKENS and does not
-- reset at all; a pay-as-you-go account has no quota and a budget instead, in
-- DOLLARS. Modelling all three as "limit" would force two of them to lie.
--
-- WINDOW 'none' IS NOT THE SAME AS NO QUOTA. A prepaid bundle of ten million
-- tokens has a real limit that simply never refills — running out matters, and
-- it needs the same failover. NULL quota_amount means genuinely unmetered.

alter table models
  add column if not exists quota_amount   numeric,
  add column if not exists quota_unit     text check (quota_unit in ('tokens', 'requests', 'usd')),
  add column if not exists quota_window   text check (quota_window in ('rolling_4h', 'rolling_24h', 'daily', 'monthly', 'none')),
  -- Switch BEFORE the wall, not at it. Hitting a provider's hard limit means
  -- an error mid-answer; crossing 90% means switching quietly between
  -- questions, which nobody notices.
  add column if not exists quota_warn_pct int not null default 90,
  -- Order within a tier. 1 is the first choice; the next unexhausted model
  -- takes over. NULL means never auto-selected — a model registered for
  -- benchmarking should not silently start serving traffic.
  add column if not exists fallback_order int;

comment on column models.quota_unit is
  'What the quota counts. A 4-hourly subscription limit is REQUESTS; a prepaid bundle is TOKENS; a pay-as-you-go budget is USD. One "limit" column would force two of the three to lie.';
comment on column models.quota_window is
  'How the quota refills. `none` means it does not — a prepaid bundle still has a real limit worth failing over on, which is different from NULL quota_amount meaning unmetered.';
comment on column models.fallback_order is
  'Position in the tier''s failover chain, 1 first. NULL means never auto-selected, so a model registered for benchmarking does not quietly start taking traffic.';

-- The unique index from 0038 allowed only ONE active model per tier, which is
-- exactly what a failover chain needs to stop being true: the whole point is
-- several models on one tier, tried in order.
drop index if exists idx_models_one_active_per_tier;

-- What must stay unique is the POSITION. Two models both claiming first place
-- would make the choice depend on row order again — the thing 0038's index was
-- really protecting against.
create unique index if not exists idx_models_tier_order
  on models (tier, fallback_order)
  where status = 'active' and tier is not null and fallback_order is not null;

-- Seed the existing two as first in their tiers, so behaviour is unchanged
-- until somebody adds a second model to a chain.
update models set fallback_order = 1 where fallback_order is null and tier is not null;

-- ---------------------------------------------------------------------------
-- Usage against a quota, computed from what was actually recorded.
--
-- Deliberately derived rather than kept as a running counter. A counter has to
-- be reset by something, and whatever resets it becomes a second source of
-- truth that can drift from the conversations table — which is the real record
-- of what happened. Deriving is a touch slower and cannot disagree with itself.
create or replace function model_usage(p_model_id text)
returns table (
  used_tokens   bigint,
  used_requests bigint,
  used_usd      numeric,
  window_start  timestamptz
)
language plpgsql
stable
as $$
declare
  v_window text;
  v_start  timestamptz;
begin
  select quota_window into v_window from models where model_id = p_model_id;

  v_start := case v_window
    when 'rolling_4h'  then now() - interval '4 hours'
    when 'rolling_24h' then now() - interval '24 hours'
    -- Calendar windows are Singapore, not UTC. A daily budget resetting at
    -- 08:00 local is the same bug as the expiry dates in 0025.
    when 'daily'       then date_trunc('day',   now() at time zone 'Asia/Singapore') at time zone 'Asia/Singapore'
    when 'monthly'     then date_trunc('month', now() at time zone 'Asia/Singapore') at time zone 'Asia/Singapore'
    -- 'none' and NULL: count everything ever. A prepaid bundle does not refill.
    else '-infinity'::timestamptz
  end;

  return query
  select
    coalesce(sum(coalesce(c.input_tokens, 0) + coalesce(c.output_tokens, 0)), 0)::bigint,
    count(*)::bigint,
    coalesce(sum(c.cost_usd), 0)::numeric,
    v_start
  from ai_conversations c
  where c.model_used = p_model_id
    and c.created_at >= v_start;
end;
$$;

comment on function model_usage is
  'Usage for one model within its own quota window, derived from ai_conversations rather than a counter — a counter needs resetting by something, and that something becomes a second source of truth that can drift from the actual record.';
