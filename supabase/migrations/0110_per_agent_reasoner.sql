-- 0110 — §15.4.3, first half. Reasoner choice becomes per-agent.
--
-- ── WHAT DECIDES IT TODAY ───────────────────────────────────────────────────
--
-- One row: `settings.BRAIN_REASONER`, read by `/api/brain/ask` as
-- `settingOrEnv("BRAIN_REASONER") || "direct"`. Deployment-wide. With one agent
-- that is exactly right and there is nothing to choose between.
--
-- Phase F is where it stops being right: Maintenance alone holds seven
-- specialised agents, and 16.A.3 swaps the in-process loop for the AI SDK.
-- Those two together mean somebody will want ONE agent moved to a new reasoner
-- while the rest stay put — which is what a per-deployment switch cannot
-- express. Under it the choice is all-or-nothing, so the swap is either
-- untested in production or tested on everybody at once.
--
-- ── NULL MEANS PLATFORM DEFAULT, AND THE GLOBAL SETTING STAYS ───────────────
--
-- `reasoner_key` is nullable and every existing row is NULL, so this migration
-- changes nothing on the day it lands — the rule adopted with 15.2.2: wire a
-- fallback to what the code did YESTERDAY, not to what seems best.
--
-- `settings.BRAIN_REASONER` is deliberately NOT deleted or migrated into this
-- column. It becomes the DEPLOYMENT-WIDE ROLLBACK LEVER: if a new reasoner
-- misbehaves across the board, one setting returns every agent whose own choice
-- is NULL to the old path, without editing rows agent by agent under pressure.
-- A per-agent override plus a global floor is two controls with different jobs,
-- not two copies of one.
--
-- ── §13: THE COLUMN SHIPS WITH ITS READER ───────────────────────────────────
--
-- `/api/brain/ask` reads it in the same commit, via the `assistants` embed that
-- `resolveChannel` already makes — so this costs no extra round trip, which
-- matters because 16.B.16 measured one at 301ms on the pre-model path of every
-- question.
--
-- ── NO CHECK CONSTRAINT, AND THE REASON IS THE SAME AS 0013's ───────────────
--
-- The set of valid reasoners lives in CODE (`lib/brain/reasoners.ts`), not in a
-- table. A CHECK listing them here would be a third copy of that set — after
-- the registry and `settings.BRAIN_REASONER.allowed_values` — and the one most
-- likely to be forgotten, because adding a reasoner is a code change and this
-- is a migration. `scripts/check-reasoners.mjs` already compares the registry
-- against the allowed values in BOTH directions and runs in the gate; 0110
-- extends it to cover any non-null value here. A checker that runs beats a
-- constraint that drifts.

alter table assistants
  add column if not exists reasoner_key text;

comment on column assistants.reasoner_key is
  '15.4.3. Which reasoner answers for THIS agent. NULL means the platform default (settings.BRAIN_REASONER), which is what every row holds today and why this changed nothing on the day it landed. Valid values are the keys registered in lib/brain/reasoners.ts; deliberately NOT constrained here, because that set lives in code and a CHECK would be a third copy of it — check-reasoners.mjs compares registry, settings.allowed_values and this column, and runs in the gate. The global setting is kept as the deployment-wide rollback lever rather than migrated away: a per-agent override and a global floor are two controls with different jobs.';
