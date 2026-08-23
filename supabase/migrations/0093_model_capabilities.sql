-- 0093 — §15.5.3 / ROADMAP 16.0.4.3. Two model capabilities, each shipping
-- with the code that reads it.
--
-- §13's rule, and the reason for it: a capability column with no reader is a
-- column that describes an intention. `client.money` sat in the matrix for two
-- days gating nothing while every screen implied it gated something.
-- `laravel_client_id` was named "the join key" in two documents at 0% populated
-- and two code paths came to depend on it. Both columns below are read on the
-- answering path in the same commit that creates them.
--
-- ── 1. supports_tools ───────────────────────────────────────────────────────
--
-- Whether the model can be given tool definitions and return tool calls.
--
-- WHY IT MATTERS MORE THAN IT LOOKS: the dangerous failure is not an error, it
-- is a model that ACCEPTS the request, ignores the tools, and answers from
-- nothing. That produces a fluent, confident, sourceless answer about a
-- client's renewal date — indistinguishable from a real one to the person
-- reading it, and the exact outcome every gate in this system exists to
-- prevent. An outright API error would be the good case.
--
-- NOT NULL WITH NO DEFAULT, deliberately. A default of `true` would fail OPEN:
-- every future model silently claims a capability nobody checked. A default of
-- `false` would be safe but dishonest — it would assert something about models
-- nobody has looked at. With no default the INSERT must state it, so the person
-- adding a model answers the question. `/api/admin/models` is updated in this
-- same commit; without that, adding a model would fail with a constraint error,
-- which is precisely the kind of half-shipped column this rule exists to stop.
--
-- READ BY: `pickModel(tier, providerKey, { needsTools })`. A model that cannot
-- take tools is not offered for a request that carries them — and IS still
-- offered to the complexity classifier, which sends none. Filtering at
-- selection rather than erroring at the call site means the tier's next model
-- answers instead of the question failing.
--
-- ── 2. min_completion_tokens ────────────────────────────────────────────────
--
-- The smallest completion budget at which this model can produce an answer at
-- all.
--
-- This exists because of a real incident, recorded in CLAUDE.md. The
-- complexity classifier returns ONE WORD, so its cap was set to 8, then 64.
-- Both returned EMPTY CONTENT on every single call, and the router fell back to
-- medium every time — routing looked enabled and did nothing, silently, while
-- costing 3.9x more.
--
-- Kimi is a REASONING model: it spends its first output tokens thinking in a
-- separate channel and only then writes the answer. A tight cap truncates it
-- mid-thought so it never reaches the word. "A one-word answer needs a one-word
-- budget" is exactly backwards for this class of model, and 512 was found by
-- experiment.
--
-- 512 IS CURRENTLY HARDCODED IN `router.ts` — one model's measured behaviour,
-- written as a constant, in the one caller that happened to hit it. Any other
-- caller with a tight cap meets the same wall, and a non-reasoning model is
-- charged the same floor for no reason.
--
-- READ BY: the Moonshot adapter, which raises any caller's `maxTokens` to this
-- floor after it knows which model it picked. Deliberately in the ADAPTER and
-- not in the classifier: it fixes the class rather than the one caller that
-- found it.
--
-- NULLABLE, unlike supports_tools. Null means "no floor known", which is the
-- truth for a model nobody has probed, and the adapter treats it as zero. The
-- asymmetry is deliberate: an unknown TOOL capability can produce a confidently
-- wrong answer, an unknown token floor produces an empty one. Empty is loud.

alter table models
  add column if not exists supports_tools        boolean,
  add column if not exists min_completion_tokens int
    check (min_completion_tokens is null or min_completion_tokens > 0);

-- Backfill before the NOT NULL, so the constraint can be added without a
-- default and every existing row states its own answer.
--
-- Both are true from direct evidence, not assumption: the reasoner has been
-- making tool calls against kimi-k3 since day one, and the routing benchmark
-- ran 9/9 on kimi-k2.6 with tools.
update models set supports_tools = true where supports_tools is null;

alter table models alter column supports_tools set not null;

-- 512 is MEASURED for kimi-k2.6 — 8 and 64 both produced empty content, 512
-- works. kimi-k3 is INFERRED: same vendor, same reasoning architecture, never
-- probed at a low cap because nothing has ever sent it one. Recorded as the
-- same value with the difference stated here rather than hidden, the same way
-- 0013 carries a `confidence` column so display-order inference is not later
-- mistaken for source-verified fact.
update models set min_completion_tokens = 512 where model_id in ('kimi-k2.6', 'kimi-k3');

comment on column models.supports_tools is
  '16.0.4.3. Can this model be given tool definitions? NOT NULL with no default on purpose - a default fails open, and the dangerous case is a model that accepts tools, ignores them, and answers from nothing. Read by pickModel({ needsTools }).';

comment on column models.min_completion_tokens is
  '16.0.4.3. Smallest completion budget at which this model answers at all. Reasoning models spend their first output tokens thinking, so a tight cap returns EMPTY content - the classifier at 8 and at 64 did exactly that, silently, and routing fell back to medium every time. Read by the adapter, which raises any callers maxTokens to this floor. 512 measured on kimi-k2.6, inferred for kimi-k3.';
