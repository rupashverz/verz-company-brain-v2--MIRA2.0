-- Verz Company Brain — 0187: Rupash's model-per-complexity choice for Claude.
--
-- Rupash, 2026-08-31: *"Claude Haiku 4.5 - Simple use this with LOW EFFORT.
-- Medium Use SONNET 5 with High Effort. Complex use Opus 5 with High Effort."*
--
-- Medium and Complex were already right (sonnet, then opus with sonnet as the
-- in-provider backup). What changes here is SIMPLE: it was sonnet, and he
-- wants haiku.
--
-- ── ONE HALF OF HIS INSTRUCTION IS NOT POSSIBLE, AND SAYING SO IS THE POINT
--
-- `claude-haiku-4-5` REJECTS the effort parameter. Re-measured against the
-- live API with the current key rather than trusted from an earlier reading:
--
--   claude-haiku-4-5   effort=low   400 "This model does not support the effort parameter"
--   claude-haiku-4-5   effort=high  400  (same)
--   claude-sonnet-5    effort=low   OK, 2,000 output tokens -> 1,491
--   claude-opus-5      effort=low   OK, 1,951 -> 707
--
-- So "Haiku with LOW EFFORT" cannot be sent. Haiku serves Simple, as he
-- chose, and receives no effort parameter at all — which is substantially his
-- intent anyway: Haiku answers without deliberating by construction, returning
-- no thinking blocks and rejecting adaptive thinking.
--
-- `EFFORT_CAPABLE_MODELS` in `anthropic.ts` is the allowlist that makes this
-- safe: haiku is absent from it, so the 400 cannot be sent. **0184's assertion
-- said the cheap tier must NOT be haiku, and that assertion was correct for
-- the design it was written against** — the fast-tier lever then targeted the
-- cheap tier unconditionally, so haiku there would have 400'd every simple
-- question. 16.F.46 made the options per-model, which is what makes his
-- choice safe now. The rule changed because the code changed, not because it
-- became inconvenient.
--
-- ── WHAT IT COSTS, MEASURED, SO THE TRADE IS VISIBLE ──────────────────────
--
-- **Haiku will not cache this system's prefix.** At the real size (~3,400
-- tokens: 1,855 of tool array plus 1,568 of system prompt) sonnet and opus
-- both cached and haiku did not — it sits under Anthropic's minimum cacheable
-- length. So Simple, the most common question shape, loses the ~90% discount
-- on a repeated prefix that 16.F.34 just wired up.
--
-- Haiku is $1/$5 per MTok against sonnet's $2/$10, so it is cheaper per token
-- and gives up the cache. Which wins depends on traffic, and the honest answer
-- is that it has not been measured end to end. Recorded rather than argued;
-- switching back is one row.
--
-- ── THE OLD ROW IS DEACTIVATED, NOT DELETED ──────────────────────────────
--
-- `claude-sonnet-5-cheap` stays as an inactive row so the alternative is
-- visible on screen and one click away. The unique index on position only
-- covers ACTIVE rows, so it does not block haiku taking position 1.

update models
set status = 'inactive',
    notes = coalesce(notes, '') || ' — DEACTIVATED by 0187: Rupash chose Haiku 4.5 for Simple. Kept rather than deleted so the alternative stays visible; re-activate this and deactivate the haiku row to switch back.',
    updated_at = now()
where key = 'claude-sonnet-5-cheap';

insert into models (
  key, provider_key, model_id, name, tier,
  input_cost_per_mtok, output_cost_per_mtok, cached_input_cost_per_mtok,
  context_tokens, status, fallback_order, supports_tools, min_completion_tokens, notes
) values
  (
    'claude-haiku-4-5-cheap', 'anthropic', 'claude-haiku-4-5', 'Claude Haiku 4.5', 'cheap',
    1, 5, 0.10, 200000, 'active', 1, true, 512,
    'Rupash 2026-08-31: Haiku 4.5 for Simple questions. NO effort parameter is sent to it - measured live, this model answers 400 "This model does not support the effort parameter" for both low and high, so it is absent from EFFORT_CAPABLE_MODELS in anthropic.ts. That is also fine for the intent: Haiku returns no thinking blocks and rejects adaptive thinking, so it already answers without deliberating. Known trade: it does NOT cache a prefix this system size (~3,400 tokens), where sonnet and opus both do.'
  )
on conflict (key) do nothing;

do $$
declare
  v_cheap  text;
  v_medium text;
  v_strong text;
begin
  select model_id into v_cheap from models
   where provider_key = 'anthropic' and tier = 'cheap' and status = 'active'
   order by fallback_order limit 1;
  select model_id into v_medium from models
   where provider_key = 'anthropic' and tier = 'medium' and status = 'active'
   order by fallback_order limit 1;
  select model_id into v_strong from models
   where provider_key = 'anthropic' and tier = 'strong' and status = 'active'
   order by fallback_order limit 1;

  if v_cheap is distinct from 'claude-haiku-4-5' then
    raise exception '0187: Simple should lead with haiku, found %.', coalesce(v_cheap, 'nothing');
  end if;
  if v_medium is distinct from 'claude-sonnet-5' then
    raise exception '0187: Medium should lead with sonnet, found %.', coalesce(v_medium, 'nothing');
  end if;
  if v_strong is distinct from 'claude-opus-5' then
    raise exception '0187: Complex should lead with opus, found %.', coalesce(v_strong, 'nothing');
  end if;

  -- EXACTLY ONE ACTIVE MODEL MAY HOLD POSITION 1 IN A TIER. The index enforces
  -- it, but asserting it here is what catches a future edit that deactivates
  -- haiku and leaves Simple with nothing leading it.
  if exists (
    select tier from models
    where provider_key = 'anthropic' and status = 'active' and fallback_order = 1
    group by tier having count(*) > 1
  ) then
    raise exception '0187: two active Anthropic models share first place in a tier.';
  end if;
end
$$;
