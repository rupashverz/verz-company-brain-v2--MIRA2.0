-- 0048 — price cached input separately, because it is an order of magnitude
-- cheaper and we have been charging ourselves full rate for it.
--
-- Moonshot does AUTOMATIC prefix caching. Probed directly rather than assumed:
-- two identical 1,713-token prompts, two seconds apart — the first reported no
-- cached tokens, the second reported 1,536 of 1,713 served from cache. No API
-- change, no cache object to create; it simply happens when a prefix repeats.
--
-- Which means MIRA has very likely been getting cache hits all along. The tool
-- loop resends everything before it on each round, so rounds two and three
-- share a long prefix with round one. Two things hid it:
--
--   * the reasoner accumulated only input and output tokens, so the provider's
--     cached count was reported on every round and thrown away
--   * computeCost() charged every input token at the full rate, with a comment
--     saying cached input "is not subtracted" — true, and it made every figure
--     an overstatement rather than a conservative estimate
--
-- $0.30/Mtok against $3.00 is a tenth. On a question where input is 27x output,
-- getting that wrong is not a rounding error in the total; it is most of it.

alter table models
  add column if not exists cached_input_cost_per_mtok numeric(10, 4);

comment on column models.cached_input_cost_per_mtok is
  'Price for input served from the provider''s prefix cache. NULL means the provider does not cache, or we do not know — in which case cached tokens bill at the normal input rate, which is the conservative direction.';

-- Sourced from Moonshot alongside the $3.00 / $15.00 figures already recorded.
update models set cached_input_cost_per_mtok = 0.30 where model_id = 'kimi-k3';

-- K2.6's cached rate is not published in text form, same as its other prices.
-- Left NULL deliberately: an unknown cached rate should bill at the full rate
-- and slightly OVERSTATE cost, rather than be guessed at low and understate it.
