-- Verz Company Brain — 0008: FK from maintenance_plans to maintenance_types
--
-- Follows 0007 (creates the maintenance_types mirror table). Deferred to a
-- separate migration deliberately — adding this FK in 0007 itself would
-- have required maintenance_types to already hold matching rows, and a
-- migration file is the wrong place to duplicate Laravel's own lookup data
-- (it would go stale the moment Laravel adds a type). Ran
-- apps/web/scripts/sync-laravel.mjs first to populate maintenance_types for
-- real (23 rows), then confirmed zero orphaned laravel_type_id values on
-- maintenance_plans before adding this — a FK against unpopulated or
-- mismatched data would just fail to apply.
--
-- This is the actual fix for the concern that prompted it: plan_type
-- (denormalized text) can go stale if Laravel renames a type between syncs;
-- laravel_type_id is the real, rename-safe reference, and now it's backed
-- by an FK instead of being a bare unconstrained int.

alter table maintenance_plans
  add constraint fk_maintenance_plans_type
  foreign key (laravel_type_id) references maintenance_types(id);
