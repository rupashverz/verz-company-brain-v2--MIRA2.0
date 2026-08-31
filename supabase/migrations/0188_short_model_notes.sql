-- Verz Company Brain — 0188: model notes become one line, and the duplicate
-- Simple row goes.
--
-- Rupash, 2026-08-31: *"shorten comments from the Model Page as it increase
-- the height of the row"*, quoting a 732-character note as the example — and
-- *"Sonnet is two times in the model list for simple but ofcourse inactive ..
-- so should delete it."*
--
-- ── THE NOTES WERE RIGHT AND IN THE WRONG PLACE ──────────────────────────
--
-- Every one of them earns its keep as a RECORD: why gpt-4o-mini rather than
-- gpt-5-mini (1,217ms against 2,655ms on the same tool-calling request), why
-- haiku takes no effort parameter, why a row was deactivated rather than
-- deleted. None of it is wrong and none of it should be lost.
--
-- It is simply not what a table cell is for. `notes` renders on every row of
-- /admin/models, so a paragraph of engineering rationale becomes a wall an
-- administrator has to read past to find which model answers a simple
-- question — the opposite of the "clean UI" this screen was just rebuilt for.
--
-- **The rationale is not being deleted, it is being left where it already
-- lives**: the migration that made each decision, and the roadmap entry
-- beside it. 0184, 0186, 0187 and 16.F.30/33/46 carry the full reasoning with
-- its measurements. What stays on the row is the one sentence somebody
-- scanning the table actually needs.
--
-- ── AND THE DUPLICATE SIMPLE ROW ──────────────────────────────────────────
--
-- 0187 deactivated `claude-sonnet-5-cheap` rather than deleting it, reasoning
-- that keeping the alternative visible made switching back one click. Rupash
-- has looked at the result and disagrees: two Sonnet rows under Simple, one
-- of them inactive, reads as a mistake rather than as an option. He is right
-- that the cost of that is paid on every viewing, while the benefit is paid
-- once — and re-adding a row through the console is now a supported action
-- (16.F.49), so nothing is actually lost by removing it.
--
-- Safe to delete outright: nothing references `models.key`, and
-- `model_benchmarks.model_id` is deliberately TEXT rather than a foreign key
-- (0059) precisely so a historical measurement survives its model being
-- removed.

delete from models where key = 'claude-sonnet-5-cheap';

update models set notes = 'Simple questions. Sends no effort parameter - this model rejects it (400). See 0187.'
  where key = 'claude-haiku-4-5-cheap';
update models set notes = 'Medium questions on Claude, at high effort.'
  where key = 'claude-sonnet-5-medium';
update models set notes = 'Complex questions on Claude, at high effort.'
  where key = 'claude-opus-5-strong';
update models set notes = 'Backup for Complex: tried only if Opus fails, before leaving the provider.'
  where key = 'claude-sonnet-5-strong';
update models set notes = 'Classification and extraction. Cheapest model that reliably emits a valid enum.'
  where key = 'kimi-k2-6';
update models set notes = 'The v1 question loop.'
  where key = 'kimi-k3';
update models set notes = 'Complex questions. Same model the code floor already used, now visible here.'
  where key = 'kimi-k3-strong';
update models set notes = 'Same Kimi weights reached via OpenRouter, so Simple survives Moonshot being down.'
  where key = 'openrouter-kimi-k2-6';
update models set notes = 'Second Simple fallback, a different vendor. Non-reasoning, so it needs no completion floor.'
  where key = 'openrouter-gpt-4o-mini';
update models set notes = 'Same Kimi weights via OpenRouter, so Medium survives Moonshot being down.'
  where key = 'openrouter-kimi-k3';
update models set notes = 'Second Medium fallback, a different vendor. Chosen over gpt-5-mini: 1,217ms against 2,655ms measured.'
  where key = 'openrouter-gpt-4-1-mini';
update models set notes = 'Complex cover on the failover provider. OpenRouter does not stream.'
  where key = 'or-kimi-k3-strong';

do $$
declare
  v_long int;
  v_dupe int;
begin
  -- THE POINT OF THE MIGRATION, ASSERTED. A note long enough to wrap several
  -- times is what made the table unreadable; 160 characters is about one line
  -- at the width this column renders.
  select count(*) into v_long from models where length(notes) > 160;
  if v_long > 0 then
    raise exception '0188: % model notes are still longer than 160 characters.', v_long;
  end if;

  -- No provider may offer the same model twice for one complexity, active or
  -- not. The unique index only covers ACTIVE rows, so an inactive duplicate
  -- can still sit there looking like an error - which is exactly what Rupash
  -- reported.
  select count(*) into v_dupe from (
    select provider_key, model_id, tier from models
    group by provider_key, model_id, tier having count(*) > 1
  ) d;
  if v_dupe > 0 then
    raise exception '0188: % provider/model/tier combinations appear more than once.', v_dupe;
  end if;

  -- And Simple must still lead with haiku after the delete.
  if (select model_id from models
      where provider_key = 'anthropic' and tier = 'cheap' and status = 'active'
      order by fallback_order limit 1) is distinct from 'claude-haiku-4-5' then
    raise exception '0188: deleting the sonnet row changed what serves Simple.';
  end if;
end
$$;
