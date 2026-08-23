-- 0095 — mark `assistants.model_profile` as unrendered and unread, without
-- dropping it.
--
-- §15.0.6 is deliberately two-sided: *"delete the render, page plus select,
-- leaving the column until Phase 5 drops it in the same migration that replaces
-- it."* The render went in this commit. The column stays, and 0086's own
-- "deliberately not here" list says why — dropping it early breaks the pairing
-- and leaves the replacement with nothing to migrate from.
--
-- WHY A COMMENT AND NOT NOTHING. The column has been NULL on every row since
-- 0029 and is read by nothing on the answering path, so the only thing standing
-- between it and a future reader was a render that printed
-- `model profile: default` beside a real spend cap. "default" reads as a
-- configured value; it was a column nothing writes, printed next to one that
-- works, which is what made it convincing.
--
-- Removing the render removes the misleading screen and leaves the more
-- dangerous half: a column in the schema with a plausible name and no marker.
-- That is `laravel_client_id` again — named "the join key" in two documents, 0%
-- populated, and two code paths came to depend on it. A comment is where the
-- next person actually looks, so it goes here rather than only in a roadmap
-- line they may never read.

comment on column public.assistants.model_profile is
  'DEAD SINCE 0029. NULL on every row, written by nothing, read by nothing on the answering path. Its console render was removed 2026-08-23 (15.0.6) because "model profile: default" reads as a configured value beside a real spend cap. NOT dropped on purpose: Phase 5 drops it in the same migration that replaces the concept, so the replacement has something to migrate from. Do not start writing to it - if you need per-assistant model choice before then, say so in the roadmap first.';
