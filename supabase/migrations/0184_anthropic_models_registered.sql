-- Verz Company Brain — 0184: Claude becomes a real, switchable option.
--
-- Rupash, 2026-08-31: *"use sonnet for basic/simple question for default for
-- Claude and use cache. in the backend, we should have functionality that if
-- the claude is disabled then it should go to other provider and model for
-- such thing. so, its not a hard code that simple/basic will only go to sonnet
-- or kimi. so there should be a default for each which I should see in the
-- backend as well."*
--
-- ── MOST OF WHAT HE ASKED FOR ALREADY EXISTED AND HAD NOTHING TO ACT ON ───
--
-- `models` holds one row per (provider, tier) with a `fallback_order`,
-- `loadChains()` walks that order and skips any provider whose
-- `model_providers.status` is not active, and /admin/models edits all of it
-- with no deploy. **Not one Anthropic model was registered**, so with the rows
-- absent `pickModel(tier, 'anthropic')` returns nothing and the adapter falls
-- back to `TIER_MODELS` in the code — which is exactly the hardcoding he is
-- objecting to.
--
-- ── SONNET ON CHEAP, AND THE MEASUREMENT AGREES WITH HIM ──────────────────
--
-- His instruction was Sonnet for simple questions on Claude. That also fixes
-- two defects measured the same day, so the choice is not merely a preference:
--
--   claude-haiku-4-5 REFUSES output_config.effort with a 400, and haiku was
--   the code floor cheap tier — so the 6.16.7 speed setting could never apply
--   to a simple Claude question.
--
--   claude-haiku-4-5 did NOT cache a prefix the size of this system real one
--   (~3,400 tokens); sonnet and opus both did.
--
-- The cheap tier was the one tier that could use NEITHER lever. Sonnet costs
-- more per token and answers a simple question for less once effort and
-- caching apply. Tier names describe the JOB, not the price.
--
-- ── WHY MEDIUM IS NOT REGISTERED HERE, AND WHY strong WAS EMPTY ───────────
--
-- Found while writing this: 0087 puts a UNIQUE INDEX on
-- (provider_key, model_id), so ONE MODEL CANNOT SERVE TWO TIERS. That is why
-- the `strong` tier had no rows for any provider — `kimi-k3` already occupies
-- moonshot/medium, so it cannot also be registered as moonshot/strong, and
-- every hard question has been resolving through the code floor unseen.
--
-- The same bites Anthropic: with cheap = sonnet and strong = opus, medium has
-- no third model left that makes sense (haiku is weaker than the cheap tier).
--
-- **It is left alone rather than worked around, because the obvious workaround
-- breaks costing.** `lib/brain/cost.ts` resolves a price with
-- `.eq("model_id", modelId).maybeSingle()` — model_id ALONE, no provider — so
-- a second row sharing a model_id makes `maybeSingle()` return an error and
-- every cost figure silently becomes null. Relaxing the index without fixing
-- that first would turn a visibility improvement into an accounting outage,
-- which is the shape 0048 already cost this project once. Recorded as
-- 16.F.33 instead.
--
-- So medium resolves through `TIER_MODELS` in `anthropic.ts`, and that map is
-- corrected in the same commit to say `claude-sonnet-5` for both cheap and
-- medium — the floor and the row now agree instead of disagreeing silently.
--
-- ── THEY SHIP active UNDER AN inactive PROVIDER, AND THAT IS THE POINT ────
--
-- `loadChains()` reads `model_providers.status`, so with the provider inactive
-- these rows are visible in the console and unreachable by the router. Nothing
-- about today answering changes — CLAUDE.md rule for wiring anything is to
-- default to what the code did YESTERDAY. Switching Claude on is then one
-- status change on one row, and switching it off falls straight back to
-- Moonshot because the order below Anthropic is already populated. That is his
-- *"if the claude is disabled then it should go to other provider"*, and it
-- needs no new code.
--
-- Anthropic sits at fallback_order 4, BELOW Moonshot and OpenRouter, so
-- activating the provider does not silently promote Claude to first choice —
-- it makes it reachable. Promoting it is a visible edit on /admin/models.

insert into models (
  key, provider_key, model_id, name, tier,
  input_cost_per_mtok, output_cost_per_mtok, cached_input_cost_per_mtok,
  context_tokens, status, fallback_order, supports_tools, min_completion_tokens, notes
) values
  (
    'claude-sonnet-5-cheap', 'anthropic', 'claude-sonnet-5', 'Claude Sonnet 5', 'cheap',
    2, 10, 0.20, 1000000, 'active', 4, true, 512,
    'Rupash 2026-08-31: Sonnet, not Haiku, for simple questions on Claude. Measured the same day - claude-haiku-4-5 returns 400 "This model does not support the effort parameter", and did NOT cache a prefix the size of this system real one (~3,400 tokens) while sonnet did. The cheap tier was the one tier that could use neither lever. effort=low on this model took a probe from 4,000 output tokens to 1,688. This row also serves the MEDIUM tier through TIER_MODELS in anthropic.ts - 0087 unique index means one model cannot hold two tier rows (see 16.F.33).'
  )
on conflict (key) do nothing;

-- The provider note described an adapter that no longer throws.
update model_providers
set notes =
      'Native Messages API via @ai-sdk/anthropic (not an OpenAI-compatible shim). '
      'Adapter built 2026-08-31 and measured live. Two things that are properties of the MODEL, not of us: '
      'claude-haiku-4-5 rejects output_config.effort with a 400 and does not cache a ~3,400-token prefix, which is '
      'why the cheap tier is registered as Sonnet. Set status=active to make Claude reachable; fallback_order '
      'leaves Moonshot first until somebody reorders it here.',
    updated_at = now()
where key = 'anthropic';

do $$
declare
  v_cheap  text;
  v_strong int;
  v_status text;
begin
  select model_id into v_cheap
  from models where provider_key = 'anthropic' and tier = 'cheap';

  if v_cheap is null then
    raise exception '0184: the Anthropic cheap tier was not registered.';
  end if;

  -- THE ASSERTION THAT CARRIES THE MEASUREMENT. haiku refuses the effort
  -- parameter and will not cache a real-sized prefix, so a future edit putting
  -- it back on cheap would silently disable BOTH levers on the most common
  -- question shape there is - and neither failure announces itself.
  if v_cheap like '%haiku%' then
    raise exception '0184: the Anthropic cheap tier must not be haiku - it rejects effort and does not cache.';
  end if;
  if v_cheap <> 'claude-sonnet-5' then
    raise exception '0184: expected claude-sonnet-5 on the cheap tier, found %.', v_cheap;
  end if;

  -- NO STRONG ROW, AND THIS ASSERTS THAT IT STAYS ABSENT.
  --
  -- Caught by this migration's own check on its first run: the strong tier
  -- has no Moonshot row at all (0087's unique index - kimi-k3 already
  -- occupies moonshot/medium), so an Anthropic row there would not sit BELOW
  -- Moonshot, it would BE the entire chain. Activating the provider would
  -- then move every hard question to Claude in one click, which is the
  -- opposite of the deliberate, visible promotion this migration is built
  -- around. Register a Moonshot strong row first - 16.F.33.
  select count(*) into v_strong from models where provider_key = 'anthropic' and tier = 'strong';
  if v_strong <> 0 then
    raise exception '0184: an Anthropic strong row would be the whole chain, not a fallback.';
  end if;

  -- NOTHING ABOUT TODAY ANSWERING MAY CHANGE. The provider stays inactive, so
  -- loadChains() cannot reach either row above.
  select status into v_status from model_providers where key = 'anthropic';
  if v_status is distinct from 'inactive' then
    raise exception '0184: this migration must not activate Anthropic; status is %.', coalesce(v_status, 'null');
  end if;

  -- And Moonshot must still be first in every tier it serves. Promoting Claude
  -- is a console decision, not something a migration does on the way past.
  if exists (
    select 1
    from models m
    where m.provider_key = 'anthropic'
      and m.fallback_order <= coalesce(
        (select min(m2.fallback_order) from models m2
          where m2.tier = m.tier and m2.provider_key = 'moonshot'), 99)
  ) then
    raise exception '0184: Anthropic must not outrank Moonshot.';
  end if;
end
$$;
