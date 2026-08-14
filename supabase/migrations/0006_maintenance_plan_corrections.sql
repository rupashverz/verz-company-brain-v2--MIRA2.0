-- Verz Company Brain — 0006: maintenance_plans corrections
--
-- 0001 already applied to the live project (Supabase ref
-- ykrlztftkfzpgulyulgk), so unlike the earlier same-day corrections to
-- 0001/0004/0005 — made before anything was deployed — these two fixes need
-- a real migration rather than an in-place edit of 0001's text.
--
-- Both are corrections against real data pulled 2026-08-14:
--   1. maintenances.status is confirmed `tinyint` in Laravel (sample rows
--      consistently show 2 for what the UI shows as "Ongoing"). 0001 wrongly
--      declared this column `status text` — same mistake already caught and
--      fixed for hosting_type_raw/project_type_raw, missed here. Renamed to
--      status_raw int for consistency; one observed value is not a confirmed
--      mapping, do not assume a scheme without checking DISTINCT values
--      against the UI's status labels.
--   2. maintenance_types is now a known, real 25-row lookup (id -> title),
--      not a guess — e.g. 21 -> "WP Maintenance (Basic)", 15 -> "Shopify
--      Maintenance (Turquoise)". laravel_type_id keeps the source id
--      alongside the denormalized plan_type title, so the resolution
--      survives a title rename in Laravel and is traceable. Full list in
--      docs/DATA_SOURCES.md.

alter table maintenance_plans add column if not exists laravel_type_id int;
alter table maintenance_plans drop column if exists status;
alter table maintenance_plans add column if not exists status_raw int;

-- The only row affected is the fictional seed.sql fixture — real data has
-- not been synced yet. Clearing it rather than UPDATE-ing in place so
-- supabase/seed.sql (already corrected to insert laravel_type_id=21,
-- plan_type='WP Maintenance (Basic)', status_raw=2) is the single source of
-- truth for what the fixture contains, run again after this migration.
delete from maintenance_plans where id = '00000000-0000-0000-0000-000000000004';
