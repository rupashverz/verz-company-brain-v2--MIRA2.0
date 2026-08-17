-- 0059: measured speed, cost and CORRECTNESS per model, so fallback_order is set
-- from evidence rather than from judgement.
--
-- Rupash's spec, 2026-08-17: "whenever admin add new MODEL, first thing system
-- will do is to check the speed by using various scenarios so that it can record
-- and show it in the backend and then admin can set the order/sequence."
--
-- TODAY IS THE ARGUMENT FOR IT. I told him two models had the same speed, from
-- aggregate medians taken over DIFFERENT question mixes. A controlled run on
-- identical questions showed a four-second gap and a 3.9x cost gap. Ad-hoc
-- comparison is how you get confidently wrong numbers, and `fallback_order` was
-- set by judgement on exactly that kind of number.
--
-- ONE ROW PER RUN, NOT PER MODEL. The aggregate is a view over these, because a
-- single stored median cannot answer "how noisy is this?" — and noise is the
-- whole reason repeats exist. Identical questions measured 21.9s to 39.5s on
-- 2026-08-17, so one sample is noise presented as a fact.
--
-- `passed` is NOT NULL and carries equal weight with latency by design. A fast
-- model that answers wrong is not a better model, and an order set on speed
-- alone would happily promote one.

create table if not exists model_benchmarks (
  id            uuid primary key default gen_random_uuid(),
  -- Text, not an FK to models.model_id. A benchmark is a historical measurement:
  -- deleting a model from the console must not erase the evidence that informed
  -- the order it used to hold. Same reasoning as tool_calls having no FK to
  -- ai_conversations (0049).
  model_id      text not null,
  tier          text,
  -- Which eval question. Kept as the numeric id from lib/brain/eval-suite.ts so
  -- a scenario's text can be reworded without orphaning its history.
  scenario_id   int  not null,
  scenario      text not null,
  run_index     int  not null default 1,
  latency_ms    int  not null,
  cost_usd      numeric(10, 6),
  passed        boolean not null,
  answer        text,
  error         text,
  run_by        text,
  created_at    timestamptz not null default now()
);

comment on table model_benchmarks is
  'One row per benchmark RUN. Aggregate with v_model_benchmarks — a stored '
  'median cannot express variance, and variance is why repeats exist: identical '
  'questions measured 21.9s to 39.5s on 2026-08-17.';

create index if not exists idx_model_benchmarks_model on model_benchmarks (model_id, created_at desc);

-- The aggregate the console reads. Median and p90 via percentile_cont, which
-- needs the ordered-set syntax rather than a plain aggregate.
create or replace view v_model_benchmarks as
select
  model_id,
  max(tier)                                                              as tier,
  count(*)                                                               as runs,
  count(distinct scenario_id)                                            as scenarios,
  round(percentile_cont(0.5) within group (order by latency_ms))::int     as median_latency_ms,
  round(percentile_cont(0.9) within group (order by latency_ms))::int     as p90_latency_ms,
  min(latency_ms)                                                        as fastest_ms,
  max(latency_ms)                                                        as slowest_ms,
  round(percentile_cont(0.5) within group (order by cost_usd)::numeric, 6) as median_cost_usd,
  round(sum(cost_usd), 4)                                                as total_cost_usd,
  count(*) filter (where passed)                                         as passed,
  -- Rounded to a whole percent: 88.888% invites a precision nobody has the
  -- sample size for.
  round(100.0 * count(*) filter (where passed) / count(*))               as pass_rate_pct,
  max(created_at)                                                        as last_run_at
from model_benchmarks
group by model_id;

comment on view v_model_benchmarks is
  'Per-model benchmark summary for /admin/models. pass_rate_pct sits beside the '
  'latency figures deliberately — a fast model that answers wrong must never be '
  'able to win the fallback order on speed alone.';

alter table model_benchmarks enable row level security;

-- Service role only, like every other operational table here. Nothing in the
-- browser reads this directly; the console reads it server-side.
create policy model_benchmarks_service_all on model_benchmarks
  for all to service_role using (true) with check (true);
