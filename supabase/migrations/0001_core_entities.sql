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

create table if not exists maintenance_plans (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references clients(id) on delete cascade,
  website_id uuid references websites(id) on delete set null,
  plan_tier text, -- e.g. 'basic', 'standard', 'premium'
  status text not null default 'active', -- active | expired | cancelled
  started_at date,
  expires_at date,
  monthly_ticket_allowance integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_maintenance_client on maintenance_plans(client_id);
create index if not exists idx_maintenance_expiry on maintenance_plans(expires_at);

create table if not exists service_credits (
  id uuid primary key default gen_random_uuid(),
  maintenance_plan_id uuid not null references maintenance_plans(id) on delete cascade,
  credits_total numeric(10,2) not null default 0,
  credits_used numeric(10,2) not null default 0,
  period_start date,
  period_end date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_service_credits_plan on service_credits(maintenance_plan_id);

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
    'cloudflare_configs','maintenance_plans','service_credits']
  loop
    execute format('drop trigger if exists trg_set_updated_at on %I;', t);
    execute format('create trigger trg_set_updated_at before update on %I
      for each row execute function set_updated_at();', t);
  end loop;
end $$;
