-- Verz Company Brain — 0185: providers get a priority, models get a position
-- INSIDE their provider.
--
-- Rupash, 2026-08-31, specifying the provider/model redesign: *"only one
-- provider will work at the time and not two … default will have one provider
-- and their models will work accordingly to the question - simple, medium and
-- complex .. and if that provider credits are finished then move to next
-- provider .. so we should have clear priority of the providers and their
-- model."*
--
-- ── THE MODEL THIS REPLACES, AND WHY IT CANNOT EXPRESS WHAT HE ASKED FOR ──
--
-- Today a tier holds ONE interleaved chain ordered by `models.fallback_order`,
-- and 0045 enforces `unique (tier, fallback_order) where active` — the
-- POSITION must be unique across the whole tier. That is a coherent design and
-- it is the wrong one for this: two providers cannot both hold first place in
-- a tier, so "exhaust Anthropic's models, then move to Moonshot" has nowhere
-- to live. The chain reads moonshot(1) → openrouter(2) → openrouter(3) →
-- anthropic(4), which mixes vendors by construction.
--
-- What he asked for is two levels: **provider priority, then model priority
-- within that provider.** So position becomes unique per (provider, tier)
-- rather than per tier, and providers carry their own order.
--
-- ── THREE INDEX CHANGES, AND ONE OF THEM IS ONLY SAFE BECAUSE OF 16.F.41 ──
--
--   1. `idx_models_tier_order` → scoped to the provider.
--   2. `models_provider_key_model_id_key` → widened to include the tier, so a
--      provider can register ONE model per complexity. This is what made the
--      `strong` tier hold no rows for any provider (kimi-k3 already occupied
--      moonshot/medium) and every hard question resolve through the code
--      floor unseen.
--   3. Provider priority, unique so the order can never be ambiguous.
--
-- **(2) WOULD HAVE SILENTLY BROKEN COSTING** if it had shipped first.
-- `lib/brain/cost.ts` looked a price up with `.eq("model_id", …)
-- .maybeSingle()` — no provider — so the first duplicate model_id makes that
-- error and every priced call returns null. Costs would simply stop
-- accumulating: the 0048 defect (~34% wrong, nothing saying so) with the sign
-- flipped. 16.F.41 disambiguated the lookup in the commit before this one.
--
-- ── PRIORITIES ARE SEEDED TO TODAY'S BEHAVIOUR, NOT TO HIS EXAMPLE ────────
--
-- His table reads Anthropic #1, Moonshot #2, OpenRouter #3. **That is the
-- mechanism working, and it is also a decision to move every question in the
-- system onto Claude**, which is dearer than Kimi at every tier ($2/$10 per
-- MTok against $3/$15 — cheaper on input, dearer on output — and Opus is
-- $5/$25). CLAUDE.md's rule for wiring anything is to default to what the code
-- did YESTERDAY, so the seed preserves the live order:
--
--   moonshot 1, openrouter 2, anthropic 3
--
-- Making Anthropic the default is then ONE EDIT on /admin/models, taken
-- deliberately and visibly with the prices on screen, which is the whole point
-- of building the control. The assertions at the bottom prove the effective
-- chain is unchanged by this migration.

-- ── 1. Provider priority ───────────────────────────────────────────────────
alter table model_providers
  add column if not exists priority int;

comment on column model_providers.priority is
  '16.F.42. Provider failover order, 1 = tried first. The DEFAULT provider is the lowest priority among ACTIVE providers - derived, never stored, so it cannot disagree with the order it is derived from.';

-- Seeded to preserve the live chain. Deliberately not Rupash's example order
-- (Anthropic first), which is a cost decision for the console rather than a
-- migration.
update model_providers set priority = 1 where key = 'moonshot'   and priority is null;
update model_providers set priority = 2 where key = 'openrouter' and priority is null;
update model_providers set priority = 3 where key = 'anthropic'  and priority is null;
-- Anything added later sorts last until somebody places it, rather than
-- silently tying for first.
update model_providers set priority = 99 where priority is null;

alter table model_providers alter column priority set not null;

-- UNIQUE, because two providers sharing a priority makes "which is default"
-- depend on row order — the exact ambiguity 0087 refused for models.
create unique index if not exists idx_model_providers_priority
  on model_providers (priority);

-- ── 2. Model position becomes per-provider ────────────────────────────────
--
-- Renumbered BEFORE the new index exists, or the renumber trips the old one.
drop index if exists idx_models_tier_order;

-- `models` is keyed by `key`; there is no `id` column. Caught by the
-- migration failing on its first run rather than by assuming a shape.
with ranked as (
  select key,
         row_number() over (
           partition by provider_key, tier
           order by fallback_order nulls last, key
         ) as pos
  from models
  where tier is not null
)
update models m
set fallback_order = r.pos
from ranked r
where m.key = r.key and m.fallback_order is distinct from r.pos;

create unique index if not exists idx_models_provider_tier_order
  on models (provider_key, tier, fallback_order)
  where status = 'active' and tier is not null and fallback_order is not null;

comment on index idx_models_provider_tier_order is
  '16.F.42. Position is unique WITHIN a provider and tier, not across the tier. Two providers may both hold first place - that is what makes provider-then-model failover expressible.';

-- ── 3. One model per complexity, per provider ─────────────────────────────
drop index if exists models_provider_key_model_id_key;

create unique index if not exists models_provider_model_tier_key
  on models (provider_key, model_id, tier);

comment on index models_provider_model_tier_key is
  '16.F.42, widening 0087. A provider may serve several complexities with one model - which is what Rupash asked for and what the old index forbade, leaving the strong tier with no rows for any provider. Safe only because cost.ts stopped resolving a price by model_id alone (16.F.41).';

do $$
declare
  v_dup   int;
  v_first text;
begin
  -- No two providers may tie for first place.
  select count(*) into v_dup from (
    select priority from model_providers group by priority having count(*) > 1
  ) d;
  if v_dup > 0 then raise exception '0185: provider priorities are not unique.'; end if;

  -- THE ASSERTION THAT MATTERS: the provider answering today must still be
  -- the provider answering after this migration. A schema change that quietly
  -- moves every question to another vendor is a behaviour change wearing a
  -- refactor's clothes (15.2.2), and here it would also be a bill.
  select p.key into v_first
  from model_providers p
  where p.status = 'active'
  order by p.priority
  limit 1;
  if v_first is distinct from 'moonshot' then
    raise exception '0185: the default provider would become %, not moonshot - this migration must not change who answers.', coalesce(v_first, 'nobody');
  end if;

  -- Every active, tiered model must hold a position, or it silently drops out
  -- of the chain it belongs to.
  if exists (
    select 1 from models
    where status = 'active' and tier is not null and fallback_order is null
  ) then
    raise exception '0185: an active tiered model has no position in its provider chain.';
  end if;
end
$$;
