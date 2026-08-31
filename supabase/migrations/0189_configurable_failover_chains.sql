-- Verz Company Brain — 0189: the failover chains Rupash specified, and the
-- console path that lets him specify them himself.
--
-- Rupash, 2026-08-31, giving three exact chains:
--
--   Simple   haiku -> sonnet -> opus -> moonshot/kimi-k2.6
--   Medium   sonnet -> opus -> haiku -> moonshot/kimi-k3
--   Complex  opus -> sonnet -> haiku -> moonshot/kimi-k3
--
-- and the requirement that matters more than the chains themselves:
-- *"Basically I should have a option in backend to setup these logics:
-- shouldn't be the hard code."*
--
-- ── HE IS RIGHT, AND HE IS RIGHT ABOUT SOMETHING I HAD NOT FOUND ──────────
--
-- The chains were already DATA, not code. Nothing in `lib/brain/` names
-- claude-opus-5 or decides what follows it; `pickModel` reads
-- `model_providers.priority` then `models.fallback_order` and the chain is
-- whatever those rows say. That much was already true.
--
-- **But the console could not have produced these chains, and that is the
-- part that makes "configurable" a claim rather than a fact.**
--
-- `add_model` derives the row key from the model id alone:
--
--     key := lower(model_id with non-alphanumerics collapsed)
--
-- One key per model. 0185 had already widened the uniqueness constraint to
-- (provider_key, model_id, tier) precisely so one model could serve several
-- complexities — the whole point of that migration — but the INSERT path
-- kept deriving one key per MODEL, so the second row could never be created.
-- Adding Sonnet to Simple through the console returns
-- **"claude-sonnet-5 is already registered"**, a 409 that is not true of the
-- schema and is true of the key derivation.
--
-- Every one of Rupash's three chains needs the same model at more than one
-- complexity. So the answer to *"can I set this up in the backend?"* was: the
-- routing engine, yes; the screen that configures it, no. A capability that
-- exists in the schema and cannot be reached from the only UI that writes to
-- it is the same defect as `client.money` gating nothing — a control that
-- looks configured and is not.
--
-- ── WHAT CHANGES ─────────────────────────────────────────────────────────
--
-- 1. `admin_models_create` gains `p_tier` and `p_fallback_order`. Both
--    OPTIONAL and both defaulting to NULL, which preserves 0154's decision
--    exactly: a model registered without a tier is "registered but not
--    routed", still the right default for a model nobody has benchmarked.
--    What changes is that somebody who HAS decided can say so in one step
--    rather than adding a row and then editing two fields — and, more to the
--    point, can create the second row at all.
--
-- 2. The rows for the three chains above.
--
-- Prices are COPIED from the model's existing row rather than retyped. A
-- price is a property of the model, not of the complexity it is serving, so
-- two rows for one model that disagree on price is not a configuration, it
-- is a bug waiting for `computeCost` to find it — which it would, since
-- 16.F.41 made a price disagreement across rows resolve to "unpriced rather
-- than guessed". Copying makes that state unreachable instead of reported.
--
-- ── THE ONE THING WORTH FLAGGING ABOUT THESE PARTICULAR CHAINS ────────────
--
-- Simple's third step is Opus, the most expensive model in the system, and
-- Complex's third step is Haiku, the weakest. Both are deliberate on his
-- instruction and both are defensible — a simple question that has already
-- failed twice is worth answering expensively, and a hard question is better
-- answered weakly than not at all. But it does mean **the cost ceiling of a
-- "simple" question is now Opus rates**, reached only after two failures.
-- Recorded here rather than argued: it is his call, and the failover ledger
-- will show it if it ever fires.

-- ─── 1. the console can build a chain ────────────────────────────────────
--
-- DROPPED BY EXACT SIGNATURE FIRST, and this is not tidiness — the first run
-- of this migration failed on it:
--
--   ERROR: function name "public.admin_models_create" is not unique
--
-- `create or replace` replaces a function with the SAME argument list. Adding
-- two defaulted parameters changes the signature, so it created a second
-- OVERLOAD and left 0154's nine-argument version in place beside it. The
-- revoke below then could not say which one it meant.
--
-- The error is the lucky outcome. Had the revoke named a signature, both
-- versions would have survived silently and a nine-argument call from the
-- route would have resolved to the OLD function — which ignores tier and
-- position entirely, so every model added through the console would have
-- landed unrouted while the screen reported success. That is this migration's
-- own defect (a control that looks configured and is not) reintroduced by the
-- change meant to fix it.
drop function if exists public.admin_models_create(
  text, text, text, text, numeric, numeric, boolean, text, text
);

create or replace function public.admin_models_create(
  p_key                  text,
  p_provider_key         text,
  p_model_id             text,
  p_name                 text,
  p_input_cost_per_mtok  numeric,
  p_output_cost_per_mtok numeric,
  p_supports_tools       boolean,
  p_actor_type           text,
  p_actor_id             text,
  p_tier                 text default null,
  p_fallback_order       int  default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $fn$
declare
  audit_id uuid;
begin
  -- Rejected here rather than left to the CHECK constraint, so the console
  -- gets a sentence naming the three valid values instead of a constraint
  -- name. NULL stays valid — it is what "registered but not routed" means.
  if p_tier is not null and p_tier not in ('cheap', 'medium', 'strong') then
    raise exception 'Unknown complexity "%". Use cheap, medium or strong.', p_tier;
  end if;
  if p_fallback_order is not null and p_fallback_order < 1 then
    raise exception 'Position must be 1 or higher (1 is tried first).';
  end if;
  -- A position without a complexity routes nothing and reads as though it
  -- does — the exact "looks configured, is not" shape this migration exists
  -- to close, so it is refused rather than stored.
  if p_fallback_order is not null and p_tier is null then
    raise exception 'A position needs a complexity to be a position within.';
  end if;

  insert into public.models (
    key, provider_key, model_id, name,
    input_cost_per_mtok, output_cost_per_mtok, supports_tools,
    tier, fallback_order
  ) values (
    p_key, p_provider_key, p_model_id, p_name,
    p_input_cost_per_mtok, p_output_cost_per_mtok, p_supports_tools,
    p_tier, p_fallback_order
  );

  audit_id := public.admin_record_audit(
    p_actor_type, p_actor_id, 'models', p_key, 'create',
    null,
    jsonb_build_object(
      'provider_key', p_provider_key, 'model_id', p_model_id,
      'tier', p_tier, 'fallback_order', p_fallback_order
    )
  );

  return jsonb_build_object('ok', true, 'key', p_key, 'audit_id', audit_id);
end;
$fn$;
-- Named by full signature, not by bare name. The bare name is unique again
-- after the drop above, so this is belt and braces — but it is the cheap half
-- of the pair, and a future migration adding another overload would hit the
-- same ambiguity error here rather than granting the wrong function.
revoke all on function public.admin_models_create(
  text, text, text, text, numeric, numeric, boolean, text, text, text, int
) from public;
grant execute on function public.admin_models_create(
  text, text, text, text, numeric, numeric, boolean, text, text, text, int
) to service_role;

-- ─── 2. the three chains ─────────────────────────────────────────────────
-- Prices, capabilities and context copied from the model's existing row, so
-- the two rows for one model cannot disagree about anything except which
-- complexity they serve and where they sit in it.
insert into public.models (
  key, provider_key, model_id, name, tier, fallback_order, status, notes,
  input_cost_per_mtok, output_cost_per_mtok, cached_input_cost_per_mtok,
  context_tokens, supports_tools, min_completion_tokens
)
select
  v.key, m.provider_key, m.model_id, m.name, v.tier, v.ord, 'active', v.notes,
  m.input_cost_per_mtok, m.output_cost_per_mtok, m.cached_input_cost_per_mtok,
  m.context_tokens, m.supports_tools, m.min_completion_tokens
from (values
  -- Simple: haiku(1) is already registered; these extend it.
  ('claude-sonnet-5-cheap',   'claude-sonnet-5',  'cheap',  2, 'Second try for Simple, same provider.'),
  ('claude-opus-5-cheap',     'claude-opus-5',    'cheap',  3, 'Last Claude try for Simple before leaving the provider.'),
  -- Medium: sonnet(1) already registered.
  ('claude-opus-5-medium',    'claude-opus-5',    'medium', 2, 'Second try for Medium, same provider.'),
  ('claude-haiku-4-5-medium', 'claude-haiku-4-5', 'medium', 3, 'Last Claude try for Medium. Weaker, but an answer beats none.'),
  -- Complex: opus(1) and sonnet(2) already registered.
  ('claude-haiku-4-5-strong', 'claude-haiku-4-5', 'strong', 3, 'Last Claude try for Complex. Weaker, but an answer beats none.')
) as v(key, model_id, tier, ord, notes)
join lateral (
  select * from public.models m2
  where m2.provider_key = 'anthropic' and m2.model_id = v.model_id
  order by m2.fallback_order nulls last limit 1
) m on true
on conflict (key) do nothing;

do $chk$
declare
  v_chain text;
  v_notes int;
begin
  -- THE POINT OF THE MIGRATION, ASSERTED AS THE CHAINS THEMSELVES. Written
  -- as the ordered model list per tier rather than as row counts, because a
  -- count of 3 says nothing about the ORDER, and the order is the request.
  select string_agg(model_id, ' -> ' order by fallback_order)
    into v_chain
    from public.models
   where provider_key = 'anthropic' and tier = 'cheap' and status = 'active';
  if v_chain is distinct from 'claude-haiku-4-5 -> claude-sonnet-5 -> claude-opus-5' then
    raise exception '0189: Simple chain is "%", expected haiku -> sonnet -> opus.', v_chain;
  end if;

  select string_agg(model_id, ' -> ' order by fallback_order)
    into v_chain
    from public.models
   where provider_key = 'anthropic' and tier = 'medium' and status = 'active';
  if v_chain is distinct from 'claude-sonnet-5 -> claude-opus-5 -> claude-haiku-4-5' then
    raise exception '0189: Medium chain is "%", expected sonnet -> opus -> haiku.', v_chain;
  end if;

  select string_agg(model_id, ' -> ' order by fallback_order)
    into v_chain
    from public.models
   where provider_key = 'anthropic' and tier = 'strong' and status = 'active';
  if v_chain is distinct from 'claude-opus-5 -> claude-sonnet-5 -> claude-haiku-4-5' then
    raise exception '0189: Complex chain is "%", expected opus -> sonnet -> haiku.', v_chain;
  end if;

  -- Moonshot must still close every chain, or the whole point of a
  -- provider-level failover is decoration: three Claude models in a row are
  -- three ways to lose the SAME outage.
  if (select count(*) from public.models
       where provider_key = 'moonshot' and status = 'active'
         and tier in ('cheap','medium','strong')) < 3 then
    raise exception '0189: Moonshot no longer covers all three complexities.';
  end if;

  -- 0188's rule, re-asserted because this migration adds five notes.
  select count(*) into v_notes from public.models where length(notes) > 160;
  if v_notes > 0 then
    raise exception '0189: % notes exceed 160 characters.', v_notes;
  end if;
end
$chk$;
