-- Verz Company Brain — 0199: the cheap tier's prices were wrong in BOTH
-- directions, and the two errors were nearly cancelling.
--
-- Roadmap 6.14.5, which said: *"K2.6's cached rate is unpublished, so its
-- cached tokens still bill at full rate — its costs remain slightly
-- OVERSTATED, deliberately."* Two of those three claims are false, and the
-- third is the wrong way round. Checked against Moonshot's own pricing page
-- (platform.kimi.ai/docs/pricing/chat-k26) on 2026-09-01:
--
--   kimi-k2.6   input (cache miss) $0.95   input (cache hit) $0.16   output $4.00
--
-- **The cached rate is published.** It always may have been; nobody looked
-- again after the row was written. And the row this system has been costing
-- with says `0.6 / 2.5`, which matches no published Moonshot price at all —
-- while the OpenRouter twin of the SAME MODEL (`openrouter-kimi-k2-6`) already
-- carried `0.95 / 0.16 / 4.00`, correctly. **Two rows for one model disagreed
-- about what it costs, and only one of them was ever used to bill.**
--
-- ── WHAT IT ACTUALLY COST, MEASURED BEFORE CHANGING ANYTHING ──────────────
--
-- 703 turns over 30 days, 10,500,032 input tokens (4,516,474 of them cached)
-- and 368,954 output tokens:
--
--   recorded in the ledger                          $7.2224
--   at Moonshot's published 0.95 / 0.16 / 4.00      $7.8828
--   → the ledger is UNDERSTATED by $0.66, 9.1%
--
-- The two mistakes nearly cancel. Input and output were priced ~37% too LOW,
-- and the missing cached rate billed 4.5M cached tokens at roughly six times
-- what they cost — so the total looked plausible while both halves were wrong.
-- **A figure that is right because two errors cancel is not right**, and it
-- stops being right the moment the cache hit rate moves, which it does with
-- every change to the tool list (16.A.8: the prefix forks on how many tools a
-- caller is offered).
--
-- ── HISTORY IS NOT REWRITTEN ──────────────────────────────────────────────
--
-- `ai_conversations.cost_usd` is computed at write time and stored. Those rows
-- stay as they are: they record what this system BELIEVED it spent, which is a
-- fact about the system and is the thing the spend cap actually acted on. A
-- retroactive UPDATE would make the ledger disagree with every report already
-- taken from it, and would be a silent rewrite of a financial record. Rows
-- after this migration are correct; rows before it are understated by ~9%, and
-- that is written down here rather than papered over.
--
-- ── AND THE CONSOLE COULD NEVER HAVE FIXED THIS ───────────────────────────
--
-- `models.cached_input_cost_per_mtok` was added by 0048 and never added to
-- `admin_writable_fields`, so the Models screen can edit input and output
-- prices and NOT the cached one. That is why the column sat unset on the
-- busiest model in the system: not an oversight in the data, an unreachable
-- field. Fixed here too, or the next vendor price change needs another
-- migration.
--
-- kimi-k3 was checked against its own published page in the same pass and is
-- CORRECT (3.00 / 0.30 / 15.00) on all three of its rows. Asserted below
-- rather than assumed, because "I checked the other one too" is worth nothing
-- unless the check is in the file.

insert into public.admin_writable_fields (table_name, column_name) values
  ('models', 'cached_input_cost_per_mtok')
on conflict do nothing;

update public.models
   set input_cost_per_mtok        = 0.95,
       output_cost_per_mtok       = 4.00,
       cached_input_cost_per_mtok = 0.16
 where key = 'kimi-k2-6';

comment on column public.models.cached_input_cost_per_mtok is
  'Price per million CACHED input tokens. NULL falls back to the full input rate, which OVERSTATES a cached-heavy workload — kimi-k2.6 sat NULL for weeks while 43% of its input was cache-served. Writable from the console since 0199; before that only a migration could set it, which is why it stayed unset on the busiest model here.';

do $$
declare
  v_in  numeric;
  v_out numeric;
  v_cch numeric;
  v_bad int;
begin
  select input_cost_per_mtok, output_cost_per_mtok, cached_input_cost_per_mtok
    into v_in, v_out, v_cch
    from public.models where key = 'kimi-k2-6';

  if v_in is null then
    raise exception '0199: there is no models row keyed kimi-k2-6 — the price fix hit nothing';
  end if;
  if v_in <> 0.95 or v_out <> 4.00 or v_cch <> 0.16 then
    raise exception '0199: kimi-k2-6 did not take the published prices (got % / % / %)', v_in, v_out, v_cch;
  end if;

  -- The direct row and the OpenRouter row are the SAME MODEL and must now
  -- agree. They disagreed for weeks and nothing noticed, which is the actual
  -- defect this migration exists to close.
  if exists (
    select 1 from public.models a join public.models b on a.model_id = 'kimi-k2.6' and b.model_id = 'moonshotai/kimi-k2.6'
     where a.input_cost_per_mtok is distinct from b.input_cost_per_mtok
        or a.output_cost_per_mtok is distinct from b.output_cost_per_mtok
        or a.cached_input_cost_per_mtok is distinct from b.cached_input_cost_per_mtok
  ) then
    raise exception '0199: the direct and OpenRouter rows for kimi-k2.6 still disagree about its price';
  end if;

  -- kimi-k3, checked rather than assumed.
  select count(*) into v_bad from public.models
   where model_id in ('kimi-k3', 'moonshotai/kimi-k3')
     and (input_cost_per_mtok <> 3.00 or output_cost_per_mtok <> 15.00 or cached_input_cost_per_mtok <> 0.30);
  if v_bad > 0 then
    raise exception '0199: % kimi-k3 row(s) disagree with the published 3.00 / 0.30 / 15.00', v_bad;
  end if;

  -- And the field must actually be writable now, or the console still cannot
  -- maintain it and the next vendor change needs a migration again.
  if not exists (
    select 1 from public.admin_writable_fields
     where table_name = 'models' and column_name = 'cached_input_cost_per_mtok'
  ) then
    raise exception '0199: cached_input_cost_per_mtok is still not writable from the console';
  end if;
end
$$;
