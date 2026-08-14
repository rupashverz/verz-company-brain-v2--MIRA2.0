-- Verz Company Brain — 0001: Core entities
-- Clients, contacts, websites, and the infrastructure Verz manages for them.
-- Source of truth for most of this data remains Laravel/Freshdesk; these tables
-- are a synced, queryable copy the Brain reasons over (see integrations/laravel).
--
-- NEEDS REVISION before the Laravel sync is written — confirmed against the
-- real schema 2026-08-14, see docs/DATA_SOURCES.md "Laravel: confirmed
-- schema". Two things below do not match reality:
--   1. Laravel has NO clients table. client_name/client_email/client_mobile
--      are denormalized onto every `maintenances` row. clients.laravel_client_id
--      has nothing to reference — the Brain must derive client identity
--      itself (matching on client_email), not receive it pre-resolved.
--   2. maintenance_plans below (plan_tier/status/started_at/monthly_ticket_
--      allowance) does not match the real `maintenances` table at all. The
--      real shape is documented in DATA_SOURCES.md; rewriting this table is
--      still pending two open questions (type_of_hosting/type_of_projects
--      enum mapping; client dedup strategy) before it's worth doing once
--      rather than twice.
-- Nothing has been applied to a live database yet, so this can still be fixed
-- in place rather than needing a later corrective migration.

create extension if not exists "uuid-ossp";
create extension if not exists pgcrypto;

create table if not exists employees (
  id uuid primary key default gen_random_uuid(),
  full_name text not null,
  email text unique not null,
  role text, -- e.g. 'pm', 'developer', 'designer', 'support_agent', 'admin'
  team text,
  active boolean not null default true,
  lark_user_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists teams (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  description text,
  created_at timestamptz not null default now()
);

create table if not exists clients (
  id uuid primary key default gen_random_uuid(),
  laravel_client_id text unique, -- foreign key back into Laravel, nullable until synced
  name text not null,
  company_registration text,
  status text not null default 'active', -- active | inactive | churned
  account_manager_id uuid references employees(id),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_clients_name on clients using gin (to_tsvector('english', name));

create table if not exists contacts (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references clients(id) on delete cascade,
  full_name text not null,
  email text,
  phone text,
  role text, -- e.g. 'primary', 'billing', 'technical'
  is_primary boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists idx_contacts_client on contacts(client_id);

create table if not exists websites (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references clients(id) on delete cascade,
  laravel_project_id text unique,
  name text not null,
  primary_url text not null,
  technology text, -- e.g. 'WordPress', 'Laravel', 'Next.js'
  pm_id uuid references employees(id),
  developer_id uuid references employees(id),
  designer_id uuid references employees(id),
  status text not null default 'live', -- live | maintenance | archived
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_websites_client on websites(client_id);

create table if not exists domains (
  id uuid primary key default gen_random_uuid(),
  website_id uuid not null references websites(id) on delete cascade,
  domain_name text not null,
  registrar text,
  registered_at date,
  expires_at date,
  auto_renew boolean default false,
  managed_by text, -- 'verz' | 'client' | 'third_party'
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_domains_website on domains(website_id);
create index if not exists idx_domains_expiry on domains(expires_at);

create table if not exists hosting_plans (
  id uuid primary key default gen_random_uuid(),
  website_id uuid not null references websites(id) on delete cascade,
  provider text not null, -- e.g. 'AWS', 'DigitalOcean', 'cPanel host'
  plan_name text,
  server_reference text,
  expires_at date,
  managed_by text, -- 'verz' | 'client' | 'third_party'
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_hosting_website on hosting_plans(website_id);
create index if not exists idx_hosting_expiry on hosting_plans(expires_at);

create table if not exists ssl_certificates (
  id uuid primary key default gen_random_uuid(),
  domain_id uuid not null references domains(id) on delete cascade,
  issuer text,
  issued_at date,
  expires_at date,
  auto_renew boolean default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_ssl_domain on ssl_certificates(domain_id);
create index if not exists idx_ssl_expiry on ssl_certificates(expires_at);

create table if not exists cloudflare_configs (
  id uuid primary key default gen_random_uuid(),
  domain_id uuid not null references domains(id) on delete cascade,
  zone_id text,
  proxied boolean default true,
  cdn_enabled boolean default true,
  waf_enabled boolean default false,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_cloudflare_domain on cloudflare_configs(domain_id);

-- maintenance_plans — rewritten 2026-08-14 against the real Laravel schema
-- (database seove573369_digitalverz_newdb, table `maintenances`), replacing a
-- guessed shape that did not match. See docs/DATA_SOURCES.md "Laravel:
-- confirmed schema" for the full column-by-column source. Table name kept
-- unchanged so docs/migrations/0004's RLS policy loop needs no edit.
--
-- Two things this table cannot resolve on its own:
--   client_id: Laravel has no client id — client_name/client_email/
--     client_mobile are denormalized onto every maintenances row. The sync
--     must resolve client_id by matching contacts.email (case-insensitive),
--     creating a new clients+contacts pair when no match exists. Near-
--     duplicate emails for the same real company are expected and should be
--     surfaced for review, not silently merged — see DATA_SOURCES.md.
--   hosting_type / project_type: Laravel stores these as plain integers with
--     no lookup table anywhere in its schema — the mapping lives in PHP code
--     we have not read. Stored here as-is (int) rather than guessed at as an
--     enum/check constraint. Do not add a check constraint on these until the
--     real mapping is confirmed.
create table if not exists maintenance_plans (
  id uuid primary key default gen_random_uuid(),

  -- maintenances.id in Laravel is a real, stable auto-increment PK — unlike
  -- clients.laravel_client_id, this join key genuinely exists on the source
  -- side.
  laravel_maintenance_id bigint unique,

  client_id uuid references clients(id) on delete set null,
  website_id uuid references websites(id) on delete set null,

  -- maintenances.type, FK to Laravel's maintenance_types (title/color).
  -- Confirmed 2026-08-14 via SELECT * FROM maintenance_types — 25 real rows,
  -- e.g. 21 -> "WP Maintenance (Basic)", 15 -> "Shopify Maintenance
  -- (Turquoise)", 12 -> "Service Credits (SC)". Full list in
  -- docs/DATA_SOURCES.md. plan_type stores the resolved title (denormalized,
  -- same pattern as pm_name below); laravel_type_id keeps the source id so
  -- the resolution is traceable and survives a title rename in Laravel.
  laravel_type_id int,
  plan_type text,

  project_name text,
  project_url text,
  start_date date,
  end_date date,                      -- the real expiry; NOT before_expiry/date_of_expiry below

  -- Running totals, not a period-based credit system. Laravel has no
  -- credits-per-billing-period table — confirms docs/PHASE1_DISCOVERY.md A4:
  -- there is no separate credit system, just these four columns on the
  -- maintenance record itself.
  man_hours numeric(10,2),
  total_man_hours numeric(10,2),
  used_man_hours numeric(10,2),
  bal_man_hours numeric(10,2),

  sales_id bigint,                    -- Laravel users.id, not yet FK'd — employees sync is separate
  pm_id bigint,
  pm_name text,

  -- maintenances.before_expiry / date_of_expiry are `tinyint NOT NULL` in
  -- Laravel — TOGGLES, not dates, despite the names. Almost certainly the
  -- "Expiry (30 Days Before)" / "Expiry (On Date)" switches on the form.
  -- Do not confuse either with end_date, which is the actual expiry.
  alert_30_days_before boolean not null default false,   -- maintenances.before_expiry
  alert_on_expiry_date boolean not null default false,    -- maintenances.date_of_expiry
  client_email_alerts_enabled boolean not null default false, -- maintenances.clinet_email_toggle (sic)
  custom_expiry boolean not null default false,

  -- Unmapped, see the table comment above. int, not an enum, until the
  -- Laravel-side mapping is confirmed.
  hosting_type_raw int,
  project_type_raw int,

  contract_value numeric(12,2),
  maintenance_value numeric(12,2),
  renewal_rate numeric(10,2),
  renewal_rate_amount numeric(12,2),
  cr_addon numeric(12,2),

  login_details text,
  programmer_detail text,             -- "Designer - X / HTML - Y / CMS - Z" free-text blob

  -- Partial ticket history with refs like "[#29462]" — Freshdesk (via
  -- tickets.freshdesk_ticket_id) is the full source; this is a summary/pointer
  -- field, not something to treat as complete history.
  maintenance_history text,

  -- maintenances.status is `tinyint` in Laravel — a numeric code, not free
  -- text, same situation as hosting_type_raw/project_type_raw above. Sample
  -- rows consistently show 2 for what the UI displays as "Ongoing", but that
  -- is one observed value, not a confirmed full mapping — do not assume a
  -- 1/2/3 = draft/ongoing/closed scheme without checking DISTINCT values
  -- against the UI's own status labels first.
  status_raw int,
  remarks text,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_maintenance_client on maintenance_plans(client_id);
create index if not exists idx_maintenance_expiry on maintenance_plans(end_date);

-- service_credits intentionally removed 2026-08-14: it modeled a
-- period-based credit system (credits_total/credits_used per period_start/
-- period_end) that does not exist at Verz. The real man-hours tracking is
-- four running-total columns directly on maintenance_plans above
-- (man_hours/total_man_hours/used_man_hours/bal_man_hours), confirmed
-- against Laravel's `maintenances` table. Never created — so it must not
-- appear in either the RLS policy array (0004) or the updated_at trigger
-- loop below, and does not get its own index here.

create or replace function set_updated_at() returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

do $$
declare t text;
begin
  foreach t in array array['clients','websites','domains','hosting_plans','ssl_certificates',
    'cloudflare_configs','maintenance_plans']
  loop
    execute format('drop trigger if exists trg_set_updated_at on %I;', t);
    execute format('create trigger trg_set_updated_at before update on %I
      for each row execute function set_updated_at();', t);
  end loop;
end $$;
