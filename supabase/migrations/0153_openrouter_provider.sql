-- 0153 — OpenRouter: the model layer gets a second provider, and every tier a
--        failover partner. Roadmap 16.D.1.
--
-- ─────────────────────────────────────────────────────────────────────────────
-- WHY THIS IS OPENROUTER AND NOT LiteLLM
-- ─────────────────────────────────────────────────────────────────────────────
--
-- 16.D.1's own text says "LiteLLM behind the model layer". LiteLLM is a
-- standalone PYTHON PROXY SERVER. This codebase is TypeScript end to end, and
-- the host that would run such a proxy is 16.D.5 — deferred, and gated on
-- Rupash standing up a VPS. Adopting the name literally would have meant
-- building toward a proxy nobody can start: a control that looks configured and
-- is not, which is the failure this repo names most often.
--
-- What that layer is actually FOR is routing and failover across providers.
-- OpenRouter provides exactly that with no new infrastructure, because it is
-- itself a hosted multi-provider aggregator behind one OpenAI-compatible
-- endpoint. Rupash resolved R43 by supplying an OpenRouter key for this reason.
--
-- ─────────────────────────────────────────────────────────────────────────────
-- WHAT THIS CHANGES ON THE ANSWERING PATH TODAY: NOTHING
-- ─────────────────────────────────────────────────────────────────────────────
--
-- Every row below sits at `fallback_order` 2 or 3. `pickModel()` returns the
-- first model in a tier that is neither out of quota nor cooling, so kimi-k2.6
-- and kimi-k3 — both at order 1 — keep answering exactly as they did yesterday.
-- These rows are reached only when the model above them has just refused.
--
-- That is deliberate and it is the rule CLAUDE.md states for wiring a control:
-- default to what the code did YESTERDAY, not to what is newest or safest. A
-- migration that quietly moved live traffic onto an unproven provider would be
-- a behaviour change wearing a configuration change's clothes.
--
-- No `strong` row is registered, for the same reason. `strong` has no model on
-- either provider today, so `pickModel('strong')` escalates into `medium` and
-- lands on kimi-k3. Adding an OpenRouter row at `strong` would make it the ONLY
-- strong model and silently move every hard question onto it.
--
-- ─────────────────────────────────────────────────────────────────────────────
-- THE CHAIN, AND WHY IT HAS TWO SHAPES OF FALLBACK RATHER THAN ONE
-- ─────────────────────────────────────────────────────────────────────────────
--
--   tier    order 1                order 2                     order 3
--   cheap   kimi-k2.6 @moonshot    moonshotai/kimi-k2.6 @or    openai/gpt-4o-mini @or
--   medium  kimi-k3   @moonshot    moonshotai/kimi-k3   @or    openai/gpt-4.1-mini @or
--
-- ORDER 2 IS THE SAME MODEL BY ANOTHER ROUTE, and it is the step worth having.
-- The likeliest outage is our own path to Moonshot — the key, this account's
-- rate limit, api.moonshot.ai itself — not the Kimi weights vanishing from the
-- internet. Serving the IDENTICAL model through a different host means the
-- answer does not change at all, which is the best property a first failover
-- step can have. It genuinely is a different host: measured 2026-08-25,
-- OpenRouter served `moonshotai/kimi-k2.6` from Inceptron and
-- `moonshotai/kimi-k3` from DigitalOcean.
--
-- ORDER 3 IS A DIFFERENT VENDOR, for the case order 2 cannot cover — the model
-- family itself being the problem — and accepts a different answer style as the
-- price of answering at all.
--
-- ─────────────────────────────────────────────────────────────────────────────
-- THE MODEL IDS AND PRICES ARE MEASURED, NOT REMEMBERED
-- ─────────────────────────────────────────────────────────────────────────────
--
-- Every id and every figure below was read from GET /api/v1/models on
-- 2026-08-25 and each model was then called for real with this system's own
-- tool schema, confirming it returns well-formed `tool_calls`.
--
-- This is not ceremony. Five plausible-sounding ids were tried during research
-- and TWO DID NOT EXIST — `anthropic/claude-3.5-haiku` and
-- `google/gemini-2.0-flash-001` are both absent from the live 419-model
-- catalogue, renamed or retired since any training data would have named them.
-- A model id recalled from memory is a guess. Re-verify before editing these.
--
-- PRICES ARE OPENROUTER'S, AND ARE NOT CLAIMS ABOUT MOONSHOT'S. Note that the
-- existing `kimi-k2-6` row carries $0.60/$2.50 marked "PLACEHOLDER PRICES - not
-- sourced", while OpenRouter charges $0.95/$4.00 for the same weights. It would
-- be wrong to "fix" the placeholder with the number below: OpenRouter's price is
-- what OPENROUTER charges to serve that model, not what Moonshot charges
-- directly. Two different vendors' rates for one set of weights, and the ledger
-- needs each row costed at the rate its own traffic is billed at.

-- ─── the provider ───────────────────────────────────────────────────────────
--
-- `api_key_env` stores the NAME of the environment variable, never a value —
-- the same contract as the moonshot and anthropic rows, and /api/admin/models
-- explicitly refuses to accept keys.
insert into model_providers (key, name, base_url, api_key_env, status, notes)
values (
  'openrouter',
  'OpenRouter',
  'https://openrouter.ai/api/v1',
  'OPENROUTER_API_KEY',
  'active',
  'Multi-provider aggregator on one OpenAI-compatible endpoint (16.D.1). This is the failover half of the model layer: registered at fallback_order 2 and 3 in every tier it serves, so Moonshot keeps answering first and this answers when Moonshot cools. Two wire differences from Moonshot, both verified live rather than assumed: visible reasoning arrives as reasoning (not reasoning_content) and is literal null on models that do not reason, and cached input tokens are nested under usage.prompt_tokens_details. The adapter does not stream - see lib/brain/llm/openrouter.ts for what degrades and what does not.'
)
on conflict (key) do nothing;

-- ─── cheap tier: failover for kimi-k2.6 ─────────────────────────────────────
--
-- `min_completion_tokens` 512 on the Kimi row and NULL on the OpenAI one is a
-- real distinction, not an omission. Kimi is a reasoning model: it spends its
-- first output tokens thinking in a separate channel, and a cap tight enough to
-- truncate that returns EMPTY content — the 0093 defect, which had the
-- complexity classifier silently falling back to medium on every request. The
-- same weights behave the same way through any route, so the floor travels with
-- the model. `openai/gpt-4o-mini` reports `reasoning: false` in the catalogue
-- and returned 0 reasoning tokens on a real tool call, so it has no floor to
-- record — and NULL is read as "no floor", which is correct for a
-- non-reasoning model and would be wrong for a reasoning one.
insert into models (
  key, provider_key, model_id, name, tier, fallback_order,
  input_cost_per_mtok, output_cost_per_mtok, cached_input_cost_per_mtok,
  context_tokens, supports_tools, min_completion_tokens, status, notes
) values (
  'openrouter-kimi-k2-6', 'openrouter', 'moonshotai/kimi-k2.6', 'Kimi K2.6 (via OpenRouter)',
  'cheap', 2,
  0.95, 4.00, 0.16,
  262144, true, 512, 'active',
  'SAME MODEL as the kimi-k2-6 row, different route. First failover step for the cheap tier: if our path to api.moonshot.ai fails, this answers with identical weights so the answer does not change. Priced at OpenRouter published rates on 2026-08-25 ($0.95/$4.00, cache read $0.16) - deliberately NOT copied onto the direct row, whose placeholder price is Moonshot to correct, not ours.'
), (
  'openrouter-gpt-4o-mini', 'openrouter', 'openai/gpt-4o-mini', 'GPT-4o mini (via OpenRouter)',
  'cheap', 3,
  0.15, 0.60, 0.075,
  128000, true, null, 'active',
  'Second failover step for the cheap tier, and a DIFFERENT VENDOR - for the case where the Kimi family itself is the problem, which order 2 cannot cover. Verified 2026-08-25 against this system own tool schema: well-formed tool_calls, 670ms, the fastest of five candidates measured and ~6x faster than kimi-k2.6 through the same gateway. Non-reasoning (0 reasoning tokens measured), hence no completion floor.'
)
on conflict (key) do nothing;

-- ─── medium tier: failover for kimi-k3, the v1 question loop ────────────────
insert into models (
  key, provider_key, model_id, name, tier, fallback_order,
  input_cost_per_mtok, output_cost_per_mtok, cached_input_cost_per_mtok,
  context_tokens, supports_tools, min_completion_tokens, status, notes
) values (
  'openrouter-kimi-k3', 'openrouter', 'moonshotai/kimi-k3', 'Kimi K3 (via OpenRouter)',
  'medium', 2,
  3.00, 15.00, 0.30,
  1048576, true, 512, 'active',
  'SAME MODEL as the kimi-k3 row, different route. First failover step for the medium tier, which is the v1 question loop - so this is the one that matters most for an outage during working hours. OpenRouter rate matches Moonshot sourced rate exactly ($3.00/$15.00, cache read $0.30), so failing over here does not change the bill either.'
), (
  'openrouter-gpt-4-1-mini', 'openrouter', 'openai/gpt-4.1-mini', 'GPT-4.1 mini (via OpenRouter)',
  'medium', 3,
  0.40, 1.60, 0.10,
  1047576, true, null, 'active',
  'Second failover step for the medium tier, a different vendor. Chosen over openai/gpt-5-mini on measured evidence: 1,217ms against 2,655ms on the same tool-calling request, and gpt-5-mini is itself a reasoning model (64 reasoning tokens observed) which would need a completion floor and adds latency to a system where CLAUDE.md already measures 96% of the wait as model time. Non-reasoning, hence no floor.'
)
on conflict (key) do nothing;

-- ─── what is deliberately NOT in this migration ─────────────────────────────
--
-- NO admin_writable_fields ROWS. The console cannot INSERT a model or write
-- supports_tools/min_completion_tokens today, because `admin_audited_write`
-- validates against that allowlist and those columns were never seeded into it.
-- That is a real, PRE-EXISTING defect and it is not 16.D.1's to fix here: the
-- fields that actually govern routing — status, tier, fallback_order and both
-- prices — ARE allowlisted, so every row above can be switched off, reordered
-- or repriced from /admin/models without a deploy, which is what an operator
-- needs during an incident.
--
-- FIXED 2026-08-25 — migration 0154 (roadmap 16.D.1.9), so this note and that
-- migration do not disagree. `supports_tools`/`min_completion_tokens` are now
-- in `admin_writable_fields`, and `add_model` writes through a dedicated
-- `admin_models_create()` function rather than through that allowlist at all
-- — 0154's own header explains why the row's identity columns (`key`,
-- `provider_key`, `model_id`, `name`) could never safely join it.
--
-- NO RESPONSE CACHE. 16.A.5 already ships a capability-keyed answer cache at a
-- higher layer. A second cache here would be two things deciding whether a
-- question has been answered before.
--
-- NO PER-DEPARTMENT BUDGETS and NO VIRTUAL KEYS. There is one real department,
-- and one consumer of this endpoint. Both are LiteLLM-proxy concepts that have
-- nothing to differentiate here yet.
