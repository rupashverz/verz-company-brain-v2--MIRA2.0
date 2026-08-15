-- 0038 — models and providers as data, and token usage as a recorded fact.
--
-- Rupash: "Backend should have more features and you need to think throughly to
-- cover everything... including adding Models, agents etc."
--
-- Two halves, and the second is what makes the first worth having.
--
-- WHAT THIS REPLACES
--
-- Today the model is one env var (BRAIN_LLM_PROVIDER) and a hardcoded
-- tier→model map in `lib/brain/llm/moonshot.ts`. Section 5 of the programme
-- plan describes cheap/medium/strong routing "benchmarked against real Verz
-- tickets", which cannot happen while changing a model means a deploy and
-- comparing two means reading a diff.
--
-- API KEYS ARE NEVER STORED HERE. `api_key_env` holds the NAME of an
-- environment variable, not its value.
--
-- This is not squeamishness. `npm run backup` writes every table to
-- `backups/`, which is git-ignored and already holds real client names, emails
-- and contract values — putting provider credentials in it would put them on
-- whichever laptop last ran a backup, in plain text, forever. The console can
-- say whether a key is PRESENT (the env var resolves) without ever being able
-- to show it. A settings screen that can display a secret is a settings screen
-- that will eventually leak one.

create table if not exists model_providers (
  key           text primary key,
  name          text not null,
  base_url      text,
  -- The NAME of the env var, e.g. 'MOONSHOT_API_KEY'. Never the key.
  api_key_env   text,
  status        text not null default 'active' check (status in ('active', 'inactive')),
  notes         text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

comment on column model_providers.api_key_env is
  'NAME of the environment variable holding the key — never the key itself. The database is backed up to a git-ignored folder that already holds real client data; credentials must not join it.';

create table if not exists models (
  key                    text primary key,
  provider_key           text not null references model_providers(key) on delete cascade,
  -- The exact string sent to the provider's API. Kept separate from `key`
  -- because a provider renames these and our own identifier should not have to
  -- change with it.
  model_id               text not null,
  name                   text,
  -- Which tier this serves. NULL means registered but not routed to — useful
  -- for a model somebody wants to benchmark before trusting it with traffic.
  tier                   text check (tier in ('cheap', 'medium', 'strong')),
  input_cost_per_mtok    numeric(10, 4),
  output_cost_per_mtok   numeric(10, 4),
  context_tokens         int,
  status                 text not null default 'active' check (status in ('active', 'inactive')),
  notes                  text,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);

-- One active model per tier, enforced rather than remembered. Two models both
-- claiming 'medium' would make which one answers a question depend on row
-- order, which is the kind of non-determinism that produces a bug report
-- nobody can reproduce.
create unique index if not exists idx_models_one_active_per_tier
  on models (tier) where status = 'active' and tier is not null;

create index if not exists idx_models_provider on models (provider_key);

-- ---------------------------------------------------------------------------
-- Token usage, so cost is MEASURED rather than estimated.
--
-- `answerQuestion()` has always returned a usage object and the ask route has
-- always thrown it away. So `ai_conversations` records the model that answered
-- and how long it took, but not what it consumed — which makes any cost figure
-- in the console a guess dressed up as a number, and makes `spend_cap_usd` on
-- `assistants` unenforceable.
--
-- Nullable on purpose: rows written before this migration genuinely do not know,
-- and a default of 0 would quietly claim they were free.
alter table ai_conversations
  add column if not exists input_tokens      int,
  add column if not exists output_tokens     int,
  add column if not exists reasoning_tokens  int,
  add column if not exists cached_input_tokens int,
  -- Cost at the time of the call. Stored rather than derived, because prices
  -- change and a historical cost recomputed against today's price list is not
  -- what anything actually cost.
  add column if not exists cost_usd          numeric(10, 6);

comment on column ai_conversations.cost_usd is
  'Cost at the moment of the call, computed from the model prices then in force. Stored rather than recomputed: prices change, and a historical figure recalculated against today''s list is not what it cost.';

create index if not exists idx_conversations_model_created
  on ai_conversations (model_used, created_at desc);

-- ---------------------------------------------------------------------------
-- Seed what is actually running, so the screen opens with the truth rather than
-- an empty table someone has to fill in before it means anything.
--
-- Moonshot/Kimi, per BRAIN_LLM_PROVIDER, with the tier map lifted verbatim out
-- of lib/brain/llm/moonshot.ts.
insert into model_providers (key, name, base_url, api_key_env, status, notes)
values (
  'moonshot',
  'Moonshot (Kimi)',
  'https://api.moonshot.ai/v1',
  'MOONSHOT_API_KEY',
  'active',
  'api.moonshot.ai, not .cn — the same key returns Invalid Authentication against the China host. Different service, not a mirror.'
)
on conflict (key) do update set base_url = excluded.base_url, notes = excluded.notes;

insert into model_providers (key, name, base_url, api_key_env, status, notes)
values (
  'anthropic',
  'Anthropic (Claude)',
  'https://api.anthropic.com/v1',
  'ANTHROPIC_API_KEY',
  'inactive',
  'Adapter deliberately throws rather than being stubbed, so it lands with a benchmark against the nine v1 questions instead of silently becoming the default.'
)
on conflict (key) do nothing;

insert into models (key, provider_key, model_id, name, tier, status, notes)
values
  ('kimi-k3',   'moonshot', 'kimi-k3',   'Kimi K3',   'medium', 'active',
   'The v1 question loop. Also serves strong until there is a benchmark saying otherwise.'),
  ('kimi-k2-6', 'moonshot', 'kimi-k2.6', 'Kimi K2.6', 'cheap',  'active',
   'Classification and extraction. Cheapest thing that reliably emits a valid enum.')
on conflict (key) do nothing;

comment on table models is
  'Registered models. `tier` routes traffic; NULL tier means registered but unrouted, which is what a model being benchmarked should look like.';
