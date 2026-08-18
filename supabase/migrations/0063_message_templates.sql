-- 0063 — the Brain's own message templates, 2026-08-18. Roadmap §2.12.5.
--
-- Rupash, 2026-08-18: "Don't touch email templates of laravel as I may not use
-- them.. you need to use your own templates, messages, error and success
-- messages etc."
--
-- NOTHING HERE READS OR WRITES LARAVEL'S `maintenance_email_templates`. The
-- read-only rule this whole programme rests on keeps its no-exceptions form.
--
-- WHAT BELONGS IN THIS TABLE, and what deliberately does not:
--
--   IN   outbound content a PERSON receives — a Lark digest, an alert, an
--        email once there is a provider. It changes far more often than code,
--        it is edited by whoever owns the wording rather than whoever can
--        deploy, and getting it wrong is embarrassing rather than dangerous.
--
--   OUT  the console's own success and error messages. UI copy in a database
--        cannot be reviewed in a diff, cannot be tested, and changes behaviour
--        with no deploy trail. Those live in code and did, this morning.
--
--   OUT  MIRA'S REFUSALS, and this one is a security property rather than a
--        preference. CLAUDE.md records it plainly: "Every refusal is a
--        hardcoded string — no model produces them." An unauthorised person
--        must not be able to influence what they are told, and a refusal that
--        could be edited is a refusal that could be softened. They stay in
--        code.
--
-- VARIABLES ARE SUPPLIED BY CODE, NEVER GENERATED. A template is filled from a
-- named set the caller passes in. No model output is ever substituted into one,
-- which is what keeps a template from becoming a way to make the Brain say
-- something nobody wrote.

create table if not exists public.message_templates (
  key           text primary key,
  name          text not null,
  description   text,
  -- Which door it goes out of. `lark` is the only one that works today; `email`
  -- exists so a template can be written before a provider is bought, and
  -- rendering one is harmless.
  channel       text not null default 'lark' check (channel in ('lark', 'email')),
  -- Ignored for Lark, which has no subject line.
  subject       text,
  body          text not null,
  -- The names this template may use, for the editor to offer and the preview
  -- to fill. Documentation the renderer can check against rather than prose.
  variables     text[] not null default '{}',
  enabled       boolean not null default true,
  updated_at    timestamptz not null default now(),
  updated_by    uuid references public.employees(id) on delete set null
);

comment on table public.message_templates is
  'Outbound content the Brain sends to people. Never console UI copy, never MIRA refusals (those are code, deliberately). Filled only from named values the code supplies — no generated text is ever substituted in.';

alter table public.message_templates enable row level security;

drop policy if exists message_templates_service_all on public.message_templates;
create policy message_templates_service_all on public.message_templates
  for all to service_role using (true) with check (true);

drop trigger if exists trg_message_templates_updated_at on public.message_templates;
create trigger trg_message_templates_updated_at
  before update on public.message_templates
  for each row execute function public.set_updated_at();

-- Seeded with the two things this system actually sends, so the feature has a
-- consumer on the day it lands rather than being an empty editor.
insert into public.message_templates (key, name, description, channel, subject, body, variables)
values
  (
    'daily_digest',
    'Daily attention digest',
    'What the Overview would show if somebody opened it. Sent every morning so the console stops being a place you have to remember to visit.',
    'lark',
    null,
    '**Company Brain — {{date}}**' || chr(10) || chr(10) ||
    '{{attention}}' || chr(10) || chr(10) ||
    '{{asked}} questions from {{askers}} people in the last 7 days · {{cost}} spent · {{unhealthy}} client domains unhealthy.',
    array['date', 'attention', 'asked', 'askers', 'cost', 'unhealthy']
  ),
  (
    'export_alert',
    'Client data exported',
    'Sent the moment somebody exports a table. An audit row answers the question afterwards if anyone asks; this arrives whether or not they do.',
    'lark',
    null,
    '**Client data exported.** {{who}} took {{rows}} rows from {{table}} as {{format}}. If that was not you, end the session that did it.',
    array['who', 'rows', 'table', 'format']
  )
on conflict (key) do nothing;
