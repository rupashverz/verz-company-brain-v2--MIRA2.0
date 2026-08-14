-- Verz Company Brain — 0013: project_types lookup for project_type_raw
--
-- HOW THIS MAPPING WAS ESTABLISHED (it was NOT read from Laravel's source)
--
-- Laravel stores `maintenances.type_of_projects` as a bare int with no
-- lookup table anywhere in the database — confirmed by enumerating all 31
-- tables in the full mysqldump. The only lookup tables that exist are
-- maintenance_types, services, category, stages and modules, and none of
-- them carries these values (`services` is WordPress/Magento/Custom/Mobile
-- App/Copywriting/... at ids 1,2,3,9,11,16,19-24 — a different list, for
-- documents, and the ids do not line up).
--
-- Rupash supplied a screenshot of the live "Type of Project" dropdown,
-- which gives the labels in DISPLAY ORDER: Wordpress, Magento, Shopify,
-- Custom, Enterprise, Mobile, Others. Display order is not proof of the
-- stored integers, so it was checked against real data two ways:
--
--   1. RANGE. project_type_raw is exactly 1..7 across 3,329 populated rows,
--      contiguous, no gaps — matching a 7-item dropdown one-for-one.
--
--   2. INDEPENDENT CORRELATION. maintenance_types titles name the platform
--      ("Shopify Maintenance (Turquoise)", "WP Maintenance (Basic)"), which
--      is a signal that has nothing to do with type_of_projects. Joining
--      the two:
--        WordPress-named plans -> project_type_raw = 1 on 710 of 718 (98.9%)
--        Shopify-named   plans -> project_type_raw = 3 on 170 of 171 (99.4%)
--      Positions 1 and 3 land exactly where the dropdown says they should,
--      across 880 records. The handful of exceptions are ordinary data-entry
--      noise, not a competing pattern.
--
-- CONFIDENCE, stated per row rather than implied: ids 1 and 3 are
-- corroborated by the correlation above. Ids 2, 4, 5, 6 and 7 follow the
-- same display order and the same contiguous range, but no independent
-- signal exists in the data to confirm them individually (there is no
-- Magento/Enterprise/Mobile maintenance type to join against, and 5 and 6
-- have 2 and 1 rows in total). They are recorded as inferred, and the
-- `confidence` column says so, so a future reader is not misled into
-- treating them as source-verified.
--
-- Deliberately NO foreign key from maintenance_plans.project_type_raw.
-- Unlike maintenance_types (0007/0008), this lookup is NOT synced from
-- Laravel — it cannot be, the source is PHP. If Laravel ever adds an eighth
-- project type, an FK would make the sync fail outright on real client data.
-- sync-verify.mjs checks for unmapped values instead, so a new type shows up
-- as a loud failed check while the sync still completes.

create table project_types (
  id int primary key,
  title text not null,
  confidence text not null check (confidence in ('corroborated', 'inferred')),
  evidence text
);

insert into project_types (id, title, confidence, evidence) values
  (1, 'Wordpress',  'corroborated', 'WordPress-named maintenance types map here on 710/718 rows (98.9%)'),
  (2, 'Magento',    'inferred',     'Display order only — no Magento maintenance type exists to correlate against'),
  (3, 'Shopify',    'corroborated', 'Shopify-named maintenance types map here on 170/171 rows (99.4%)'),
  (4, 'Custom',     'inferred',     'Display order only'),
  (5, 'Enterprise', 'inferred',     'Display order only — 2 rows in total'),
  (6, 'Mobile',     'inferred',     'Display order only — 1 row in total'),
  (7, 'Others',     'inferred',     'Display order only');

alter table project_types enable row level security;

create policy "project_types readable by authenticated"
  on project_types for select to authenticated using (true);

comment on table project_types is
  'Labels for maintenance_plans.project_type_raw. Reconstructed from a screenshot of Laravel''s dropdown plus data correlation, NOT read from Laravel source — see the confidence column per row and migration 0013''s header. No FK on purpose: this is not synced from Laravel, so an unexpected new value must not break the sync.';
