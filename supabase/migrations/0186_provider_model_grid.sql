-- Verz Company Brain — 0186: every provider gets a model for every complexity.
--
-- Rupash, 2026-08-31: *"Each provider should have models configured for each
-- complexity level … Simple / Medium / Complex."*
--
-- ── THIS WAS IMPOSSIBLE UNTIL 0185, WHICH IS WHY THE GRID HAS HOLES ───────
--
-- 0087's `unique (provider_key, model_id)` allowed a model ONE row per
-- provider, so a vendor could not serve two complexities with one model. The
-- consequences were not theoretical:
--
--   * `strong` held NO ROWS FOR ANY PROVIDER — `kimi-k3` already occupied
--     moonshot/medium — so every hard question resolved through `TIER_MODELS`
--     in the code, invisible in the console and unchangeable without a deploy.
--   * Anthropic could register only ONE tier, so 0184 registered `cheap` and
--     left medium and strong to the code floor.
--
-- 0185 widened that index to include the tier. This fills the grid it was
-- holding shut.
--
-- ── NOTHING ABOUT TODAY'S ANSWERING CHANGES, AND THAT IS CHECKED ──────────
--
-- `moonshot/strong` is registered as `kimi-k3` — which is exactly what
-- `TIER_MODELS` in `moonshot.ts` already resolved to. So a hard question is
-- served by the same model as yesterday; the difference is that the console
-- can now SEE it and change it. Same for Anthropic: it sits at provider
-- priority 3 and is reached only on failover.
--
-- ── PRIMARY AND BACKUP, WHICH IS THE POINT OF POSITION ────────────────────
--
-- Rupash asked for a primary and a backup per complexity. Anthropic's strong
-- tier gets opus first and sonnet second — a real second attempt inside the
-- provider before the question leaves it, which is the model-level failover
-- his §9 describes. Moonshot has one model per tier and honestly shows one:
-- inventing a second entry pointing at the same model would be a backup that
-- backs up nothing, and it would read on screen as redundancy that does not
-- exist.

insert into models (
  key, provider_key, model_id, name, tier,
  input_cost_per_mtok, output_cost_per_mtok, cached_input_cost_per_mtok,
  context_tokens, status, fallback_order, supports_tools, min_completion_tokens, notes
) values
  -- ── MOONSHOT: the strong tier it could never hold ───────────────────────
  (
    'kimi-k3-strong', 'moonshot', 'kimi-k3', 'Kimi K3', 'strong',
    3, 15, 0.30, 262144, 'active', 1, true, 512,
    'Registered by 0186. The strong tier previously had NO rows for any provider, so every hard question resolved through TIER_MODELS in moonshot.ts - correct behaviour, invisible in the console, unchangeable without a deploy. Same model the code floor already named, so this changes nothing about who answers.'
  ),
  -- ── ANTHROPIC: medium and strong, with a real backup on strong ──────────
  (
    'claude-sonnet-5-medium', 'anthropic', 'claude-sonnet-5', 'Claude Sonnet 5', 'medium',
    2, 10, 0.20, 1000000, 'active', 1, true, 512,
    'The v1 question loop on Claude. Same model as the cheap tier - the tiers differ by what the router sends them and by effort, which 6.16.7 applies only on cheap. Expressible only since 0185 widened the unique index to include the tier.'
  ),
  (
    'claude-opus-5-strong', 'anthropic', 'claude-opus-5', 'Claude Opus 5', 'strong',
    5, 25, 0.50, 1000000, 'active', 1, true, 512,
    'Multi-step investigation on Claude. Accepts output_config.effort (measured 962 -> 619 output tokens at effort=low) and caches a real-sized prefix.'
  ),
  (
    'claude-sonnet-5-strong', 'anthropic', 'claude-sonnet-5', 'Claude Sonnet 5', 'strong',
    2, 10, 0.20, 1000000, 'active', 2, true, 512,
    'BACKUP for the strong tier: position 2, tried only if opus fails. This is the model-level failover Rupash asked for - a second attempt INSIDE the provider before the question leaves it.'
  ),
  -- ── OPENROUTER: the same grid, so switching to it is not a downgrade ────
  (
    'or-kimi-k3-strong', 'openrouter', 'moonshotai/kimi-k3', 'Kimi K3 (OpenRouter)', 'strong',
    3, 15, 0.30, 262144, 'active', 1, true, 512,
    'Strong-tier cover on the failover provider. OpenRouter does not stream (lib/brain/llm/openrouter.ts) - a streamed answer degrades to a blocking one rather than failing.'
  )
on conflict (key) do nothing;

do $$
declare
  v_missing text;
  v_strong  int;
begin
  -- EVERY ACTIVE PROVIDER MUST COVER EVERY COMPLEXITY. A hole here is a tier
  -- that silently falls through to the code floor the moment that provider is
  -- the one answering - the exact failure this migration exists to close.
  select string_agg(p.key || '/' || t.tier, ', ')
    into v_missing
  from model_providers p
  cross join (values ('cheap'), ('medium'), ('strong')) as t(tier)
  where p.status = 'active'
    and not exists (
      select 1 from models m
      where m.provider_key = p.key and m.tier = t.tier and m.status = 'active'
    );
  if v_missing is not null then
    raise exception '0186: active providers with no model for a complexity: %', v_missing;
  end if;

  -- The tier that had nothing must now have something reachable.
  select count(*) into v_strong
  from models m
  join model_providers p on p.key = m.provider_key
  where m.tier = 'strong' and m.status = 'active' and p.status = 'active';
  if v_strong = 0 then
    raise exception '0186: the strong tier is still unreachable.';
  end if;
end
$$;
