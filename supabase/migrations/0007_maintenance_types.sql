-- Verz Company Brain — 0007: maintenance_types lookup table
--
-- Rupash's call, 2026-08-15: plan_type on maintenance_plans should be
-- backed by a real ID reference, not just text, so a rename in Laravel's
-- maintenance_types doesn't quietly desync the Brain's copy. laravel_type_id
-- already exists on maintenance_plans (added in 0006) and is populated by
-- the Laravel sync's live join against Laravel's own maintenance_types
-- table — but there was never a local mirror of that lookup table itself,
-- so laravel_type_id was a bare int with nothing to reference, and
-- plan_type (the denormalized title) was the only human-readable copy,
-- which is exactly the "TEXT that can drift on a rename" problem flagged.
--
-- This creates the mirror table. The FK is added in 0008 rather than here,
-- once apps/web/scripts/sync-laravel.mjs has actually populated this table
-- with real rows — adding a FK against an empty table in the same
-- migration that creates it would either fail immediately (if
-- maintenance_plans already has non-null laravel_type_id values with
-- nothing to reference) or need to duplicate Laravel's own lookup data
-- into a migration file, which would go stale the moment Laravel adds a
-- new type. Syncing it is the sync script's job, not a one-time migration.

create table if not exists maintenance_types (
  id bigint primary key, -- matches Laravel's own maintenance_types.id — a pure mirror of one source, no UUID needed
  title text not null,
  color text,
  view_order int,
  synced_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table maintenance_types enable row level security;
drop policy if exists maintenance_types_read_authenticated on maintenance_types;
create policy maintenance_types_read_authenticated on maintenance_types for select to authenticated using (true);
