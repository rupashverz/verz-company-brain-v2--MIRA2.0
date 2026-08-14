-- Verz Company Brain — 0017: carry Laravel's project_manager across
--
-- Found by reconcile-laravel.mjs, which lists every source column the sync
-- does not read. `maintenances.project_manager` is populated on 4,514 of
-- 4,537 rows with 70 distinct values, and was being dropped silently.
--
-- It sits alongside the existing `pm_id`/`pm_name` pair and is a different
-- column in Laravel, so it gets its own field rather than being assumed to
-- duplicate them. Stored raw (int) because, like sales_id and pm_id, it
-- points at a Laravel-side user table this Brain does not sync — there is
-- nothing here to make it a foreign key to, and inventing a mapping would
-- repeat the type_of_hosting guessing mistake.

alter table maintenance_plans add column project_manager_raw int;

comment on column maintenance_plans.project_manager_raw is
  'Laravel maintenances.project_manager, stored as the raw int. Distinct from pm_id/pm_name, which are separate columns in the same source row. No FK: the Laravel users table it references is not synced.';
