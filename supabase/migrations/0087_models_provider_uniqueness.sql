-- 0087 — §15.5.1. One row per (provider, model_id).
--
-- WHY NOW, AND WHY IT IS SAFE NOW. §15.5.1 says "safe today, two rows, no
-- collisions", and that is a claim with a shelf life: it is safe *because*
-- there are two rows. Adding this constraint is cheap while the table is
-- small and becomes a data-cleaning exercise once it is not, so the cost of
-- waiting rises and the benefit does not.
--
-- WHAT IT PREVENTS. §15.5.2 makes `provider_key` choose the adapter, which
-- means (provider, model_id) becomes the thing the router resolves on. Two
-- rows sharing that pair would make the resolution ambiguous, and the failure
-- would not be an error — it would be "whichever row came back first", varying
-- between requests. This repo has met that shape before: the merge script's
-- ambiguous-name match flagged a conflict for review and then created a new
-- client anyway, making the name *more* ambiguous on the next run.
--
-- A UNIQUE INDEX rather than a table constraint, so a future migration can
-- replace it concurrently without taking a write lock on a table the request
-- path reads.

create unique index if not exists models_provider_key_model_id_key
  on models (provider_key, model_id);

comment on index models_provider_key_model_id_key is
  '15.5.1 - one row per provider_key+model_id. 15.5.2 makes provider_key choose the adapter, so this pair becomes what the router resolves on; a duplicate would resolve to whichever row came back first rather than to an error.';
