-- 0144 — §16.F.12. Per-agent model policy: drop `assistants.model_profile` in
-- the same migration that replaces it, per 0095's own instruction ("Phase 5
-- drops it in the same migration that replaces the concept, so the
-- replacement has something to migrate from").
--
-- ── THE ROADMAP CLAIM THIS ITEM WAS WRITTEN AGAINST, AND THE HALF THAT DID
--    NOT HOLD ──────────────────────────────────────────────────────────────
--
-- 16.F.12 opens: "`assistants` carries `model_profile` and `model_routing`,
-- and grep finds no reader for either." Re-verified live before writing this
-- migration, by grepping `apps/web` for both names rather than trusting the
-- roadmap line: that is TRUE of `model_profile` and FALSE of `model_routing`.
--
--   `model_profile` — NULL on every row since 0029, written by nothing, read
--   by nothing on the answering path. 0095 marked it exactly this way in a
--   column comment five days before this migration. Confirmed dead again here.
--
--   `model_routing` — read at `apps/web/app/api/brain/ask/route.ts`, ~line
--   662: `.select("model_routing")...`, then
--   `routeQuestion(body.question, Boolean(routingCfg?.model_routing))`. This
--   is real, live, and decides whether the cheap-tier complexity classifier
--   runs at all for a question. `docs/MULTI_ASSISTANT_PLAN.md` §3 had already
--   corrected this the same day 16.F.12 was written, filing `model_routing` as
--   "Correct, and the counter-example... This is what per-assistant config
--   looks like when it is real" — the roadmap line just never got updated to
--   match. `evals/model-policy.mjs` section 2 asserts this call site is
--   UNCHANGED by this migration, because dropping one dead column and adding
--   three live ones on the same table is exactly the kind of change that could
--   silently break a sibling column's read if the two were ever merged into
--   one `.select()` — see the comment in `apps/web/lib/brain/model-policy.ts`
--   and at the call site itself for why they are kept as separate queries.
--
-- Do not repeat "neither is read" about this pair. It was wrong for one of
-- the two before this migration existed, and dropping `model_profile` here
-- does not change that `model_routing` remains a real, live, unmodified
-- control after this migration applies.
--
-- ── WHY THIS COLUMN SET AND NOT `assistant_models(assistant_key, tier,
--    model_id, fallback_order)` ─────────────────────────────────────────────
--
-- `docs/MULTI_ASSISTANT_PLAN.md` §4 Phase C2 sketches a per-tier override
-- table shaped like `models` itself, gated on "C1 has landed AND A1's ledger
-- has at least two weeks of assistant_key + tier rows, so the change can be
-- measured rather than asserted". That trigger has not fired — one real
-- assistant exists ("mira"), so a per-assistant table of per-tier model rows
-- has nothing to vary over yet, and would be exercised by exactly one set of
-- rows querying itself. §16.F.12's own wording asks for something narrower
-- and already scoped: "Preferred model, fallback, and a per-task ceiling, as
-- data rather than as a branch in the router" — three values, not a table of
-- provider chains. Building the full per-tier table now would be the
-- `reasoners`-table-with-a-`settings-jsonb` trap MULTI_ASSISTANT_PLAN.md's §5
-- warns against in spirit: a second selection mechanism sized for a fleet of
-- agents, proven against a fleet of one. C2 stays open in that document for
-- the day a second assistant makes it measurable; this migration builds the
-- smaller thing the roadmap item actually asked for, as three columns on the
-- table that already holds this assistant's other per-agent knobs.
--
-- ── jsonb, OR THREE COLUMNS? ─────────────────────────────────────────────────
--
-- Both shapes have live precedent on this schema and they are not
-- interchangeable — each fits a specific kind of data, and this is the
-- discrete-column kind:
--
--   `connections.last_run_summary` (0065) is jsonb because a sync run's
--   summary genuinely VARIES BY WRITER — laravel/lark/freshdesk/lark_directory
--   /live_checks each report a different shape, so a column per field would be
--   dead weight on every connection kind that does not use it. Same reasoning
--   for `channels.config` (0029): "what a channel needs differs by KIND".
--
--   `assistants.spend_cap_usd` / `spend_cap_action` / `rate_limit_per_hour`
--   (0029, 0044) are the opposite case: a small, FIXED set of named knobs, the
--   same three for every assistant regardless of kind, each independently
--   queryable and each drawn from a small closed vocabulary — `spend_cap_action`
--   is even CHECK-constrained to two literal values for exactly this reason.
--
-- `preferred_tier` / `fallback_tier` / `task_ceiling_tier` are the second
-- shape, not the first: exactly three fields, identical for every assistant,
-- each drawn from the SAME closed three-value tier vocabulary the rest of
-- `lib/brain/llm/` already treats as a first-class type (`Tier` in
-- `registry.ts`). A jsonb blob would move that constraint out of the database
-- and into application code, on the one table that has already demonstrated —
-- via `spend_cap_action`'s own CHECK — that this schema prefers to fail
-- closed on an invalid value rather than trust the reader. Three CHECK-
-- constrained columns also let `limits.ts`-style code keep reading them
-- alongside `spend_cap_usd` in one `.select()` list, which a jsonb column
-- would not change either way — the deciding factor here is the fixed shape
-- and the closed vocabulary, not query ergonomics.
--
-- ── WHAT EACH COLUMN MEANS, AND WHERE IT IS READ ─────────────────────────────
--
-- All three are consulted in ONE place, `apps/web/lib/brain/model-policy.ts`,
-- called once from `apps/web/app/api/brain/ask/route.ts` right where the
-- classifier's verdict is turned into the tier that actually gets used — the
-- same call site `model_routing` itself feeds. NULL on all three (every row,
-- until an administrator sets one) is provably behaviour-preserving: see
-- `evals/model-policy.mjs` section 3.
--
--   preferred_tier    — this assistant's own default, used ONLY in place of
--                        the hardcoded "medium" literal `routeQuestion`
--                        returns when `model_routing` is OFF. Never overrides
--                        a genuine classifier verdict — routing back ON for an
--                        assistant makes this column irrelevant to it again,
--                        by design, so the two controls cannot fight.
--   task_ceiling_tier  — a hard cap. Whatever tier was resolved (classifier,
--                        or preferred_tier above) is clamped DOWN to this one
--                        if it ranks higher. Never raises a tier — the same
--                        up-costs-money/down-costs-quality asymmetry
--                        `registry.ts`'s ESCALATION map already applies, just
--                        decided once per assistant instead of per failure.
--                        Directly answers the roadmap's own example: "a domain
--                        lookup does not need the strong tier".
--   fallback_tier      — tried instead of the resolved tier only when that
--                        tier has no active, non-exhausted model configured
--                        at all right now (read from the SAME registry
--                        snapshot `pickModel` itself uses, `tierChains()` —
--                        never a second accounting of quota/cooldown state).
--                        This is deliberately narrower than the registry's own
--                        ESCALATION map, which already handles the transient
--                        busy/quota case for every caller; fallback_tier only
--                        fires on the structural case ESCALATION was never
--                        meant to cover on its own — a per-assistant
--                        preference for where to land, tried before the
--                        registry's generic up-then-down order.
--
-- None of the three touches a service caller's explicit forced tier
-- (`AskRequestBody.tier`) — that remains a deliberate human override for the
-- §5 benchmark and stays undisturbed by an assistant's own policy.
--
-- ── HONESTLY NARROW, PER §16.B.13/16.B.14's OWN PRECEDENT ────────────────────
--
-- One real assistant exists today. This is mechanism built and proven — one
-- row exercising it, via evals/model-policy.mjs — not evidence of multi-agent
-- behaviour nothing can exercise yet. Same shape as `assistant_links` /
-- `capability_row_scopes`: "ships empty on purpose... the day a second
-- [agent/policy] is needed, [setting one] is a data change, not a schema
-- change."
--
-- ── 16.F.3.1's CROSS-REFERENCE, UPDATED ──────────────────────────────────────
--
-- That item's table maps each column the 2026-08-23 review asked for onto
-- where it already lives, and said "model_policy is 16.F.12" — written before
-- this migration decided the shape. Updated in docs/ROADMAP.md alongside this
-- migration to name the three actual columns, so a future reader does not go
-- looking for a single column called `model_policy` that was never built.

alter table assistants
  drop column if exists model_profile;

alter table assistants
  add column if not exists preferred_tier text
    check (preferred_tier in ('cheap','medium','strong')),
  add column if not exists fallback_tier text
    check (fallback_tier in ('cheap','medium','strong')),
  add column if not exists task_ceiling_tier text
    check (task_ceiling_tier in ('cheap','medium','strong'));

comment on column assistants.preferred_tier is
  '16.F.12. This assistant''s own default tier, used ONLY in place of the hardcoded "medium" literal routeQuestion() returns when model_routing is OFF for this assistant. Never overrides a live classifier verdict. NULL (every row today) is unchanged behaviour. Read in apps/web/lib/brain/model-policy.ts, applied in apps/web/app/api/brain/ask/route.ts.';

comment on column assistants.fallback_tier is
  '16.F.12. Tried instead of the resolved tier when that tier has no active, non-exhausted model configured at all right now (a structural gap, read from llm/registry.ts''s own tierChains() snapshot) -- distinct from the transient busy/quota escalation registry.ts''s ESCALATION map already handles for every caller. NULL (every row today) means no fallback: unchanged behaviour, the BRAIN_LLM_PROVIDER floor still applies exactly as before.';

comment on column assistants.task_ceiling_tier is
  '16.F.12. A hard cap: the resolved tier (classifier''s verdict, or preferred_tier) is clamped DOWN to this one if it ranks higher. Never raises a tier. Does not apply to a service caller''s explicit forced tier (AskRequestBody.tier), which stays a deliberate human override for the §5 benchmark. NULL (every row today) means uncapped: unchanged behaviour.';
