-- 0094 — the BRAIN_LLM_PROVIDER setting stops overstating what it does.
--
-- SELF-INFLICTED, ninety minutes old, and found by checking rather than by
-- anyone reporting it. 16.0.4 (commit 8ed19f3) made `models.provider_key`
-- choose the adapter. Before that, this setting WAS the choice. Its description
-- in 0061 still says:
--
--   "moonshot is live. The anthropic adapter deliberately throws rather than
--    being stubbed, so selecting it stops answers until it is implemented and
--    benchmarked."
--
-- That is now false in the direction that matters. `resolveProviderForTier`
-- resolves the MODEL first and takes the adapter from its `provider_key`; this
-- setting is consulted only when the registry offers nothing at all — an empty
-- `models` table, an unreachable database, every provider switched off. So
-- someone selecting `anthropic` here, expecting to switch vendors or to stop
-- answers deliberately, would find that **nothing happened**.
--
-- A control that silently does less than its label claims is worse than one
-- that is absent: absence prompts a question, and a lie does not. This is the
-- same defect as §15's 15.0.5 — three screens stating a rule the database had
-- deleted — created afresh by my own change, which is the more instructive
-- version of it.
--
-- WHY THE ROW IS NOT DELETED. 16.0.4.2 keeps the setting for one release as
-- the documented fallback, so the floor still has a name and an owner. It
-- should go once a release has passed with `resolveProviderForTier` never
-- falling through to it — at which point deleting the row and the env var is
-- one migration and one line.
--
-- The 30-second promise the settings screen makes is honoured either way now:
-- `getLlmProvider()` resolves the NAME on every call and `providerFor()` caches
-- per resolved name, rather than caching one instance forever behind a boolean.
-- That was §15's 15.0.3, and 16.0.4 fixed it as a side effect rather than on
-- purpose — recorded here so it is not "fixed" a second time.

update public.settings
set
  label = 'Model vendor (fallback only)',
  description =
    'NO LONGER THE MAIN SWITCH. Since 16.0.4 the adapter is chosen by the '
    || 'provider_key of whichever model the registry picks for a tier, so change '
    || 'the vendor on the Models screen, not here. This value is used ONLY when '
    || 'the registry can offer no model at all - an empty models table, an '
    || 'unreachable database, or every provider switched off - and it decides '
    || 'whose built-in floor answers in that state. The anthropic adapter is '
    || 'still not written, so selecting it makes that fallback path throw.'
where key = 'BRAIN_LLM_PROVIDER';
