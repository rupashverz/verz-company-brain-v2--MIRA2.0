-- 0154 — the console cannot add a model or set a capability, closed. Found in
--        passing by 16.D.1, deliberately left for its own migration to keep
--        that item scoped. Roadmap 16.D.1.9.
--
-- ─────────────────────────────────────────────────────────────────────────────
-- THE DEFECT, CONFIRMED LIVE BEFORE WRITING ANY SQL
-- ─────────────────────────────────────────────────────────────────────────────
--
-- `admin_writable_fields` (0076) is the allowlist `admin_audited_write()`
-- checks every SET/INSERT column against before it is ever concatenated into a
-- query. For `models` it has held exactly nine columns since 0076:
-- status, tier, input_cost_per_mtok, output_cost_per_mtok, fallback_order,
-- quota_amount, quota_unit, quota_window, updated_at. Confirmed against the
-- live table, not just the migration history — a second lane could have moved
-- it since. Two consequences, both reproduced live against production before
-- this migration was written:
--
--   1. /admin/models "Add model" calls admin_audited_write with p_action =
--      'insert' and a p_set that includes `key`, `provider_key`, `model_id`,
--      `name` and `supports_tools` — none of them allowlisted, so the very
--      first column the function's jsonb_each loop reaches RAISES. There is
--      no code path by which this insert can succeed today.
--   2. set_capability (models-table.tsx's per-row `supports_tools` select and
--      `min_completion_tokens` input) calls admin_audited_write with p_action
--      = 'update' and p_set = { [field]: value } for one of those two columns.
--      Reproduced directly: `select admin_audited_write('update','models',
--      {"key":"kimi-k2-6"}, {"supports_tools":true}, ...)` raises
--      `admin_audited_write: supports_tools is not a writable field on models`.
--
-- BOTH FAIL LOUD, NOT SILENT. The exception propagates through supabase-js as
-- `error`, the route returns it as `NextResponse.json({ error: error.message },
-- { status: 400 })`, and models-table.tsx's `send()` throws on `!res.ok` and
-- shows it as both a toast and a persistent alert box. An operator sees a
-- real, if cryptic (raw plpgsql text), failure — never a click that quietly
-- does nothing. Worth confirming rather than assuming, because the silent
-- version is the one this repo has been burned by repeatedly (`client.money`,
-- `model_providers.status` before 16.0.4.1.2, three config keys in 15.2.2).
--
-- This also means EVERY existing row is affected, not just new ones: the two
-- capability cells next to kimi-k2.6, kimi-k3 and the two rows 0153 just added
-- have been un-editable from the console since 0093 shipped them, 2026-08-21.
-- Roadmap 16.0.4.3.3 claimed "`set_capability` ... make it settable" the same
-- day — true of the UI, never true of the write. Corrected in place there.
--
-- ─────────────────────────────────────────────────────────────────────────────
-- WHY THE ALLOWLIST NEVER GOT THESE TWO COLUMNS
-- ─────────────────────────────────────────────────────────────────────────────
--
-- `admin_writable_fields` was seeded once, in 0076, from a survey of every
-- admin route file as it stood that day. `supports_tools` and
-- `min_completion_tokens` did not exist yet — 0093 added them twelve migrations
-- later, and updated the TABLE and the ROUTE (`set_capability`, `add_model`'s
-- `supports_tools: false`) in the same commit, per its own header's rule that a
-- capability ships with the code that reads it. What it did not update is a
-- THIRD place with no reader/writer relationship to the column itself: a
-- allowlist table seeded once, in a different migration, that nothing marks as
-- needing a matching entry when a writable column is added elsewhere. Same
-- shape as §13's rule for columns, one level removed — this is a column that
-- exists, is read, is written by the ORM-level code, and is refused only by a
-- gate that has no reference back to the column at all. Nothing short of
-- checking the live allowlist against the live route code catches this class;
-- it is not a lint rule, because the two lists have no shared syntax to compare.
--
-- ─────────────────────────────────────────────────────────────────────────────
-- THE FIX IS TWO THINGS, NOT ONE, BECAUSE THE TWO BREAKAGES ARE NOT THE SAME
-- SHAPE
-- ─────────────────────────────────────────────────────────────────────────────
--
-- set_capability only ever SETs one already-allowlist-shaped column (a plain
-- mutable attribute, like `tier` or `status` beside it) on a row that already
-- exists. Seeding the two missing rows into admin_writable_fields is the
-- complete fix for it, and is exactly what the other nine columns already do.
--
-- add_model is a different problem that seeding cannot solve, because what it
-- needs to write is not a capability, it is the row's own IDENTITY: `key`
-- (the primary key), `provider_key`, `model_id`, `name`. 0076's header states
-- the reason admin_writable_fields and admin_writable_keys are two tables
-- rather than one: "a key column identifies a row, a field column changes one,
-- and conflating them would let a WHERE-only column ... be SET". Adding
-- `models.key` to admin_writable_fields to make the INSERT work would do
-- exactly that in the other direction — the same allowlist also gates UPDATE,
-- so the identical entry would make `key` SETtable on an existing row through
-- the generic path, which is precisely the hazard that separation exists to
-- prevent. `provider_key`/`model_id` carry the same shape one step removed:
-- the unique index in 0087 makes that pair what the router resolves a model
-- to, so it is identity here too, not an attribute.
--
-- So add_model gets a real INSERT path the same way the four multi-statement
-- actions in 0076 §5 got theirs: a dedicated SECURITY DEFINER function with
-- named, typed parameters, not a jsonb bag validated against a shared,
-- general-purpose allowlist. `admin_models_create()` below is the same shape
-- as `admin_roles_create` and `admin_assistants_create` — one INSERT, one
-- audit row, one transaction, nothing the caller can point at a column the
-- author of this function did not choose.
--
-- `min_completion_tokens` and `context_tokens` are deliberately NOT parameters
-- of admin_models_create — add_model has never set either at creation (a
-- newly registered model's floor is unknown until probed, which is exactly
-- what NULL already means there per 0093), and giving the function a knob the
-- route does not use would be a capability with no caller, the defect this
-- migration exists to close, built fresh in the same breath.

-- ─── 1. the two capability columns 0093 added and 0076 never allowlisted ────
insert into public.admin_writable_fields (table_name, column_name) values
  ('models', 'supports_tools'),
  ('models', 'min_completion_tokens')
on conflict do nothing;

-- ─── 2. a real INSERT path for models, kept OUT of the generic allowlist ────
create or replace function public.admin_models_create(
  p_key                  text,
  p_provider_key         text,
  p_model_id             text,
  p_name                 text,
  p_input_cost_per_mtok  numeric,
  p_output_cost_per_mtok numeric,
  p_supports_tools       boolean,
  p_actor_type           text,
  p_actor_id             text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  audit_id uuid;
begin
  -- `tier` is not a column here on purpose: omitted means NULL, which is
  -- exactly "registered but not routed" — the same value add_model has always
  -- sent explicitly, achieved here by absence instead.
  insert into public.models (
    key, provider_key, model_id, name,
    input_cost_per_mtok, output_cost_per_mtok, supports_tools
  ) values (
    p_key, p_provider_key, p_model_id, p_name,
    p_input_cost_per_mtok, p_output_cost_per_mtok, p_supports_tools
  );

  audit_id := public.admin_record_audit(
    p_actor_type, p_actor_id, 'models', p_key, 'create',
    null, jsonb_build_object('provider_key', p_provider_key, 'model_id', p_model_id)
  );

  return jsonb_build_object('ok', true, 'key', p_key, 'audit_id', audit_id);
end;
$$;
revoke all on function public.admin_models_create from public;
grant execute on function public.admin_models_create to service_role;
