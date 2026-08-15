-- Verz Company Brain — 0029: assistants, channels, capabilities, roles
--
-- v1.0.0 shipped with no access control whatsoever: anyone in the Verz Lark
-- tenant who could reach MIRA in a group could ask it anything about any
-- client — contracts, prices, contacts, ticket history. This is the
-- foundation that closes it.
--
-- THE STRUCTURAL DECISION, MADE BEFORE ANY CODE
--
-- An ASSISTANT has CHANNELS. MIRA-Web is not a second agent; it is MIRA's web
-- channel — same brain, same data, same permissions, a different door. TIRA
-- later is a different assistant with its own channels.
--
--   MIRA ──┬── mira-lark   (Lark)
--          └── mira-web    (web)
--
-- Modelled as parent/child rather than a flat list because the alternative
-- lets them drift: two rows, two prompts, two sets of answers, and a support
-- question that gets a different reply depending which door it came through.
-- Change MIRA's prompt once and both channels change; set the Lark DM rule
-- and only Lark is affected.
--
-- THREE LAYERS, AND THE ADMIN ONLY EVER TOUCHES THE MIDDLE ONE
--
--   permissions   client.financials.read, renewals.read, …   maintained in code
--   capabilities  Money, Renewals, Client records, …          the admin's vocabulary
--   roles         Support = [Client records, Tickets, SOPs]   freely composed
--
-- The reason for the middle layer is administrative, not technical. If roles
-- granted individual permissions, then every tool added later would force a
-- review of every role. Attaching a new permission to an EXISTING capability
-- means every role that already has that capability picks it up, and the
-- super admin does nothing. That is the difference between a permission model
-- that scales and one that becomes a chore.

-- ---------------------------------------------------------------------------
-- Capabilities — the seven words the super admin actually thinks in
-- ---------------------------------------------------------------------------
create table capabilities (
  key         text primary key,
  label       text not null,
  description text,
  sort_order  int  not null default 0
);

comment on table capabilities is
  'Human-level permission groups. Deliberately few (~7) so the whole vocabulary fits in someone''s head; roles are composed from these, never from raw permissions.';

insert into capabilities (key, label, description, sort_order) values
  ('client.records', 'Client records',  'Find clients; see contacts, websites and projects', 10),
  ('client.money',   'Money',           'Contract values, prices, service credits and man-hours', 20),
  ('renewals',       'Renewals',        'What is expiring across all clients', 30),
  ('tickets',        'Support tickets', 'Freshdesk history for a client', 40),
  ('portfolio',      'Portfolio',       'Book-of-business counts and reporting', 50),
  ('knowledge',      'Knowledge',       'Internal SOPs and troubleshooting guides', 60),
  ('admin',          'Administration',  'Manage people, roles, assistants and settings', 70);

-- ---------------------------------------------------------------------------
-- Permissions — machine-level, each belonging to exactly one capability
-- ---------------------------------------------------------------------------
create table permissions (
  key            text primary key,
  capability_key text not null references capabilities(key) on delete restrict,
  description    text
);

comment on table permissions is
  'What code checks. Each belongs to one capability, so adding a permission to an existing capability grants it to every role that already has that capability — no role review needed.';

insert into permissions (key, capability_key, description) values
  ('client.search',          'client.records', 'Search for a client by name, domain or email'),
  ('client.read',            'client.records', 'Read a client record: websites, projects, maintenance'),
  ('client.contacts.read',   'client.records', 'Read client contact names, emails and phone numbers'),
  ('client.financials.read', 'client.money',   'Contract values, prices, service credits, man-hours'),
  ('renewals.read',          'renewals',       'Cross-client domain/hosting/SSL and contract expiries'),
  ('tickets.read',           'tickets',        'Freshdesk ticket history'),
  ('portfolio.read',         'portfolio',      'Portfolio counts across the book of business'),
  ('knowledge.read',         'knowledge',      'Internal SOPs and troubleshooting guides'),
  ('admin.people.manage',    'admin',          'Manage employees, roles and adjustments'),
  ('admin.assistants.manage','admin',          'Manage assistants, channels, prompts and tools'),
  ('admin.platform.manage',  'admin',          'Connections, syncs, backups and settings');

-- ---------------------------------------------------------------------------
-- Roles
-- ---------------------------------------------------------------------------
create table roles (
  key               text primary key,
  name              text not null,
  description       text,
  -- System roles cannot be deleted from the console. super_admin in
  -- particular: deleting it is indistinguishable from locking everyone out
  -- of the thing that grants access.
  is_system         boolean not null default false,
  -- What a new person from the Lark directory gets automatically. Onboarding
  -- should need no action from the super admin; only exceptions should.
  is_default        boolean not null default false,
  -- Phase 8's risk-tiered AI actions (docs/PERMISSIONS.md) will read this, so
  -- write approval lives in the same module as read access rather than a
  -- second scheme growing alongside it.
  max_approval_tier text not null default 'none'
                      check (max_approval_tier in ('none','low','medium','high')),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

-- Exactly one default role, enforced by the database rather than by hoping.
create unique index idx_roles_single_default on roles (is_default) where is_default;

create table role_capabilities (
  role_key       text not null references roles(key) on delete cascade,
  capability_key text not null references capabilities(key) on delete cascade,
  primary key (role_key, capability_key)
);

insert into roles (key, name, description, is_system, is_default, max_approval_tier) values
  ('super_admin', 'Super Admin', 'Full access to everything, including the admin console', true,  false, 'high'),
  ('maintenance', 'Maintenance', 'The maintenance team: every read, including money',      false, true,  'low'),
  ('support',     'Support',     'Clients, contacts, tickets and SOPs. No money, no portfolio', false, false, 'none'),
  ('sales',       'Sales',       'Clients, money, renewals and portfolio. No tickets',     false, false, 'none'),
  ('viewer',      'Viewer',      'SOPs and renewals only. No client financials',           false, false, 'none'),
  ('suspended',   'Suspended',   'No access anywhere. This is how someone is banned',      true,  false, 'none');

insert into role_capabilities (role_key, capability_key) values
  ('super_admin','client.records'), ('super_admin','client.money'), ('super_admin','renewals'),
  ('super_admin','tickets'), ('super_admin','portfolio'), ('super_admin','knowledge'), ('super_admin','admin'),
  ('maintenance','client.records'), ('maintenance','client.money'), ('maintenance','renewals'),
  ('maintenance','tickets'), ('maintenance','portfolio'), ('maintenance','knowledge'),
  ('support','client.records'), ('support','tickets'), ('support','knowledge'),
  ('sales','client.records'), ('sales','client.money'), ('sales','renewals'), ('sales','portfolio'),
  ('viewer','knowledge'), ('viewer','renewals');
  -- 'suspended' deliberately gets none.

-- ---------------------------------------------------------------------------
-- Assistants and their channels
-- ---------------------------------------------------------------------------
create table assistants (
  key             text primary key,
  name            text not null,
  description     text,
  status          text not null default 'active' check (status in ('active','paused','retired')),
  -- Prompt and introduction live here rather than in code so changing what
  -- MIRA says stops requiring a deploy. Both are currently strings inside
  -- lib/brain/; Phase C moves them here and reads from here.
  system_prompt   text,
  introduction    text,
  model_profile   text,
  spend_cap_usd   numeric(10,2),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create table channels (
  key            text primary key,
  assistant_key  text not null references assistants(key) on delete cascade,
  kind           text not null check (kind in ('lark','web','api')),
  name           text not null,
  status         text not null default 'active' check (status in ('active','paused')),
  -- Channel-specific policy: the Lark DM allowlist, who may add the bot to a
  -- group, formatting rules. Kept as jsonb because what a channel needs
  -- differs by kind, and a column per Lark setting would be dead weight on
  -- every web channel.
  config         jsonb not null default '{}'::jsonb,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index idx_channels_assistant on channels (assistant_key);

comment on table channels is
  'A delivery surface for an assistant. mira-lark and mira-web are two channels of ONE assistant — same brain and data, different door. Modelled as children so they cannot drift into two assistants with two prompts and two different answers to the same question.';

insert into assistants (key, name, description, status) values
  ('mira', 'MIRA',
   'Maintenance Intelligence & Records Assistant. Answers questions about clients, maintenance contracts, renewals, service credits, tickets and internal SOPs.',
   'active');

insert into channels (key, assistant_key, kind, name, config) values
  ('mira-lark', 'mira', 'lark', 'MIRA',
   '{"dm_policy":"super_admin_only","reply_in_thread":true,"acknowledge_receipt":true}'::jsonb),
  ('mira-web',  'mira', 'web',  'MIRA-Web', '{}'::jsonb);

-- Which assistants a role may use. Granted at ASSISTANT level, not channel:
-- "Jane can use MIRA" naturally means both doors, and the rare "web but not
-- Lark" case is a per-person adjustment rather than a role explosion.
create table role_assistants (
  role_key      text not null references roles(key) on delete cascade,
  assistant_key text not null references assistants(key) on delete cascade,
  primary key (role_key, assistant_key)
);

insert into role_assistants (role_key, assistant_key)
select key, 'mira' from roles where key <> 'suspended';

-- ---------------------------------------------------------------------------
-- Connections — the shared data sources, and which assistant draws on which
-- ---------------------------------------------------------------------------
--
-- ONE connection per source, deliberately, even though the console shows sync
-- status on each assistant's page. Two assistants each running their own
-- Laravel sync would query the same rows twice a night into the same tables
-- and race on the same read-then-write client resolution — a bug this project
-- has already fixed once and should not reintroduce for tidiness.
create table connections (
  key              text primary key,
  name             text not null,
  kind             text not null,
  status           text not null default 'active' check (status in ('active','paused','error')),
  schedule         text,
  last_run_at      timestamptz,
  last_run_status  text,
  last_run_summary jsonb,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

insert into connections (key, name, kind, schedule) values
  ('laravel',   'Laravel maintenance portal', 'mysql',    'daily 02:15 SGT (needs the VPS)'),
  ('lark',      'Lark renewals Base',         'lark_base','daily 02:45 SGT (needs the VPS)'),
  ('freshdesk', 'Freshdesk',                  'rest',     'daily 02:00 SGT (GitHub Actions)');

create table assistant_sources (
  assistant_key  text not null references assistants(key) on delete cascade,
  connection_key text not null references connections(key) on delete cascade,
  primary key (assistant_key, connection_key)
);

insert into assistant_sources (assistant_key, connection_key)
values ('mira','laravel'), ('mira','lark'), ('mira','freshdesk');

-- Which tools an assistant may use. Data, not code, so a second assistant is
-- a row and a tool list rather than a branch in the reasoner.
create table assistant_tools (
  assistant_key text not null references assistants(key) on delete cascade,
  tool_name     text not null,
  -- The permission a caller needs before this tool is even offered to the
  -- model. Filtering the tool list beats refusing afterwards: the model
  -- cannot call what it cannot see, and says "I can't look that up" naturally.
  permission_key text not null references permissions(key) on delete restrict,
  enabled       boolean not null default true,
  primary key (assistant_key, tool_name)
);

insert into assistant_tools (assistant_key, tool_name, permission_key) values
  ('mira', 'search_clients',        'client.search'),
  ('mira', 'client_360',            'client.read'),
  ('mira', 'knowledge_search',      'knowledge.read'),
  ('mira', 'expiring_services',     'renewals.read'),
  ('mira', 'expiring_maintenance',  'renewals.read'),
  ('mira', 'portfolio_summary',     'portfolio.read');

-- ---------------------------------------------------------------------------
-- Employees — extend, don't replace
-- ---------------------------------------------------------------------------
--
-- employees is already the identity table: six foreign keys point at it,
-- including ai_conversations.requested_by_employee_id. Putting access here
-- means attribution and authorisation cannot disagree about who someone is.
alter table employees
  add column if not exists role_key       text references roles(key),
  add column if not exists lark_open_id   text unique,
  add column if not exists is_super_admin boolean not null default false,
  add column if not exists first_seen_at  timestamptz,
  add column if not exists last_seen_at   timestamptz,
  add column if not exists question_count int not null default 0;

-- A Lark user may have no email; the directory sync must still be able to
-- record them. `unique` survives, and Postgres allows multiple NULLs under it.
alter table employees alter column email drop not null;

comment on column employees.lark_open_id is
  'The open_id MIRA actually receives on an event. NOT the same as lark_user_id, and open_ids are PER APP — an id issued to a different Lark app matches nobody here.';

-- Per-person exceptions on top of a role.
create table employee_adjustments (
  id             uuid primary key default gen_random_uuid(),
  employee_id    uuid not null references employees(id) on delete cascade,
  capability_key text not null references capabilities(key) on delete cascade,
  -- deny always beats grant, resolved in employee_capabilities() below. So
  -- taking one thing away from someone never needs a bespoke role, and a
  -- later role change cannot silently hand it back.
  effect         text not null check (effect in ('grant','deny')),
  -- Null means every channel. Non-null narrows the adjustment to one — the
  -- column that makes "Jane can see money on the web but not through MIRA"
  -- possible without a migration. Unused today; free to add now, costly later.
  channel_key    text references channels(key) on delete cascade,
  reason         text,
  created_by     uuid references employees(id),
  created_at     timestamptz not null default now()
);

-- One adjustment per (person, capability, channel). coalesce because a NULL
-- channel would otherwise never collide with itself under a plain constraint.
create unique index idx_employee_adjustments_unique
  on employee_adjustments (employee_id, capability_key, coalesce(channel_key, ''));
create index idx_employee_adjustments_employee on employee_adjustments (employee_id);

-- ---------------------------------------------------------------------------
-- Seed the super admin — in the SAME migration that creates the model
-- ---------------------------------------------------------------------------
--
-- The failure mode of a whitelist is locking out the person who administers
-- it. Rupash's open_id under MIRA's app is known and cross-checked against
-- the app's own creator_id, so it is seeded here rather than left to a sync
-- that has not run yet.
insert into employees (full_name, email, role_key, lark_open_id, is_super_admin, active)
values ('Rupash Pratap', null, 'super_admin', 'ou_e8d9cdaf7c42935ad735b4a824876e92', true, true)
on conflict (lark_open_id) do update
  set role_key = 'super_admin', is_super_admin = true, active = true;

-- And make it structurally hard to undo by accident.
create or replace function guard_last_super_admin()
  returns trigger
  language plpgsql
as $$
begin
  if (tg_op = 'DELETE' or new.is_super_admin = false or new.active = false) then
    if not exists (
      select 1 from employees
      where is_super_admin and active
        and id <> coalesce(old.id, new.id)
    ) then
      raise exception 'Refusing to remove the last active super admin — that locks everyone out of the system that grants access.';
    end if;
  end if;
  return coalesce(new, old);
end;
$$;

create trigger trg_guard_last_super_admin
  before update or delete on employees
  for each row execute function guard_last_super_admin();

-- ---------------------------------------------------------------------------
-- The resolver — ONE definition of what someone may do
-- ---------------------------------------------------------------------------
--
-- Every caller uses this: the API, the tool filter, the admin console, and
-- anything built later. Permission logic reimplemented in two places is how a
-- system ends up with two different answers, which this project has already
-- been bitten by once with domain normalisation.
create or replace function employee_capabilities(
  p_employee_id uuid,
  p_channel_key text default null
)
  returns table (capability_key text)
  language sql
  stable
  security invoker
  set search_path = public
as $$
  with emp as (
    select id, role_key, is_super_admin, active
    from employees where id = p_employee_id
  ),
  -- A super admin holds everything by definition, so no combination of role
  -- edits and adjustments can lock them out of the console.
  granted as (
    select c.key as capability_key
    from emp, capabilities c
    where emp.is_super_admin and emp.active
    union
    select rc.capability_key
    from emp
    join role_capabilities rc on rc.role_key = emp.role_key
    where emp.active
    union
    select a.capability_key
    from emp
    join employee_adjustments a on a.employee_id = emp.id
    where emp.active and a.effect = 'grant'
      and (a.channel_key is null or a.channel_key = p_channel_key)
  ),
  denied as (
    select a.capability_key
    from emp
    join employee_adjustments a on a.employee_id = emp.id
    where a.effect = 'deny'
      and (a.channel_key is null or a.channel_key = p_channel_key)
      -- A deny cannot strip a super admin of the console, for the same reason
      -- the trigger above exists.
      and not emp.is_super_admin
  )
  select distinct g.capability_key
  from granted g
  where g.capability_key not in (select capability_key from denied);
$$;

comment on function employee_capabilities(uuid, text) is
  'The effective capabilities of one employee, optionally scoped to a channel. Role capabilities, plus per-person grants, minus per-person denies — deny always wins. Super admins hold everything and cannot be denied. The single definition; never reimplement this in application code.';

grant execute on function employee_capabilities(uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- RLS — these tables are readable by signed-in staff, writable only by the
-- service role (the admin console writes through the API, not from the
-- browser).
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'capabilities','permissions','roles','role_capabilities','assistants',
    'channels','role_assistants','connections','assistant_sources',
    'assistant_tools','employee_adjustments'
  ]
  loop
    execute format('alter table %I enable row level security;', t);
    execute format(
      'create policy "%s readable by authenticated" on %I for select to authenticated using (true);',
      t, t);
  end loop;
end $$;
