-- 0061 — settings that do not need a deploy, 2026-08-18. Roadmap §2.12.2.
--
-- Eighteen environment variables drive this application and five of them are
-- POLICY rather than secrets: who may use MIRA, which inbox domains may sign
-- in, who may direct-message her, which reasoner answers, which model vendor.
-- Changing any of them means a git push, and NOTHING RECORDS THAT IT HAPPENED.
-- Turning access control off is a config change with no audit trail, which is
-- the one shape this project has spent two days removing everywhere else.
--
-- WHAT THIS TABLE IS NOT. It is not a place for secrets. Keys stay in the
-- environment, exactly as `model_providers` stores the NAME of an env var and
-- never its value (0038). A row here is a decision somebody made, and every one
-- of them is safe to read in a database backup.
--
-- NULL MEANS "USE THE ENVIRONMENT". That is what makes this migration a no-op
-- on the day it is applied: every row lands NULL, every reader falls through to
-- the env var it already read, and behaviour is byte-identical until somebody
-- deliberately sets a value on the Settings screen. A settings table that
-- CHANGES the running system the moment it is created is how a "safe" migration
-- takes an assistant off the air.
--
-- BRAIN_ALLOWED_EMAIL_DOMAINS IS DELIBERATELY ABSENT, and the reason is worth
-- writing down because it will look like an oversight. It is read by
-- `isAllowedEmail`, which is imported by `middleware.ts`, which runs on the EDGE
-- runtime on every single request. Serving it from Postgres means a database
-- round trip per request, or a cache that can be stale about who may sign in.
-- The same reasoning that keeps the admin capability check out of middleware
-- keeps this one out of the database. It is shown on the Settings screen as
-- read-only, with this sentence, so it reads as a decision rather than a gap.

create table if not exists public.settings (
  key             text primary key,
  value           text,                 -- NULL = fall through to the environment
  value_type      text not null default 'string'
                    check (value_type in ('string', 'boolean', 'enum', 'csv')),
  allowed_values  text[],               -- for value_type = 'enum'
  category        text not null default 'general',
  label           text not null,
  description     text,
  -- Marks a setting whose change alters who can reach client data. The console
  -- confirms these differently; the flag lives here so a new one added later
  -- cannot be added WITHOUT somebody deciding which kind it is.
  is_security     boolean not null default false,
  sort_order      int not null default 100,
  updated_at      timestamptz not null default now(),
  updated_by      uuid references public.employees(id) on delete set null
);

comment on table public.settings is
  'Policy configuration editable from the admin console. NULL value means fall through to the environment variable of the same name. Never holds secrets.';

alter table public.settings enable row level security;

-- Same posture as every other admin-owned table: the service role reads and
-- writes it, browsers never touch it directly.
drop policy if exists settings_service_all on public.settings;
create policy settings_service_all on public.settings
  for all to service_role using (true) with check (true);

drop trigger if exists trg_settings_updated_at on public.settings;
create trigger trg_settings_updated_at
  before update on public.settings
  for each row execute function public.set_updated_at();

insert into public.settings
  (key, value, value_type, allowed_values, category, label, description, is_security, sort_order)
values
  ('BRAIN_ACCESS_MODE', null, 'enum', array['whitelist', 'allow_all'], 'access',
   'Access mode',
   'whitelist: only people in the staff directory may ask MIRA anything. allow_all: anybody the channel lets through is answered. This is the switch that decides whether the directory means anything.',
   true, 10),

  ('MIRA_DM_ALLOWED_OPEN_IDS', null, 'csv', null, 'access',
   'Who may direct-message MIRA',
   'Lark open_ids, comma separated. Empty means every direct message is answered, subject to the access mode above. This is an allowlist: adding nobody is the restrictive setting only when the value is non-empty.',
   true, 20),

  ('BRAIN_REASONER', null, 'enum', array['direct', 'dify'], 'reasoning',
   'Which reasoner answers',
   'direct: this application runs the tool loop itself. dify: hand the question to Dify. Dify is not configured, so choosing it makes MIRA refuse every question with a 503 until it is.',
   false, 30),

  ('BRAIN_LLM_PROVIDER', null, 'enum', array['moonshot', 'anthropic'], 'reasoning',
   'Model vendor',
   'moonshot is live. The anthropic adapter deliberately throws rather than being stubbed, so selecting it stops answers until it is implemented and benchmarked.',
   false, 40)
on conflict (key) do nothing;
