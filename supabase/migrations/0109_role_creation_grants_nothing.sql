-- 0109 — §15.3.3, third part. Creating a role stops silently granting an agent.
--
-- ── WHAT IT DID, AND WHY THAT WAS REASONABLE UNTIL 0108 ─────────────────────
--
-- `admin_roles_create` (0076) inserted a `role_assistants` row for `mira` on
-- every new role, with this reasoning in the console beside it: *"a role
-- reaching no assistant can hold every capability and still do nothing, which
-- is a confusing way to start"*.
--
-- That was TRUE and it was the right call at the time, for a reason that has
-- now expired: `role_assistants` gated nothing, so the row was documentation
-- rather than access. Auto-inserting a fact nobody enforced made the console
-- coherent and cost nothing.
--
-- 0108 made it enforcement. An auto-grant on a control that gates is a
-- different object: it means every role Verz ever creates silently reaches
-- every agent it was defaulted to, and per-role agent access — the entire point
-- of Phase F, where Maintenance alone holds seven specialised agents — is
-- decided by whatever the create function happened to hardcode.
--
-- ── WHY THIS IS ONLY SAFE NOW, AND WOULD NOT HAVE BEEN BEFORE ───────────────
--
-- Removing the auto-grant means a new role reaches nothing until somebody says
-- otherwise. Before 0108 that produced a role whose holders could ask anything
-- (the gate did not exist) while the console showed no agent — wrong in the
-- quiet direction.
--
-- After 0108 it produces a refusal that NAMES ITS OWN FIX: *"Your role does not
-- reach this assistant — ask Rupash to grant it, which is one setting on the
-- role."* That is the difference between a fail-closed default and a trap.
--
-- The grant is not hard to make: `/admin/assistants/[key]` already carries a
-- `toggle_role` control, live since 0029, which writes exactly this row with an
-- audit entry. So the path exists and is audited; what changes is that it has
-- to be taken deliberately.
--
-- ── WHAT DELIBERATELY DOES NOT CHANGE ───────────────────────────────────────
--
-- The eight existing grants are untouched. This is not a revocation, and a
-- migration that silently removed access from 126 people while claiming to
-- change a default would be the worst kind of tidy. Only the DEFAULT FOR ROLES
-- CREATED FROM NOW ON moves.
--
-- The audit row keeps its `role_capabilities` table name, unchanged, so history
-- for existing roles still resolves. Renaming it here to something more
-- accurate would break `/admin/platform/history?table=…`, which is the screen
-- somebody uses precisely when they are trying to work out what changed.

create or replace function public.admin_roles_create(
  p_key          text,
  p_name         text,
  p_description  text,
  p_actor_type   text,
  p_actor_id     text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  audit_id uuid;
begin
  insert into public.roles (key, name, description) values (p_key, p_name, p_description);

  -- 0109: NO role_assistants row. A new role reaches no agent until somebody
  -- grants one at /admin/assistants/[key]. See this migration's header for why
  -- the auto-grant was correct before 0108 and is not after it.

  audit_id := public.admin_record_audit(p_actor_type, p_actor_id, 'role_capabilities', p_key, 'create', null, jsonb_build_object('name', p_name));
  return jsonb_build_object('ok', true, 'audit_id', audit_id);
end;
$$;
revoke all on function public.admin_roles_create from public;

comment on function public.admin_roles_create(text, text, text, text, text) is
  '0109 (15.3.3). Creates a role and NOTHING ELSE. It used to insert a role_assistants row for mira, which was right while that table gated nothing and wrong the moment 0108 made it enforcement — an auto-grant on a control that gates means every role silently reaches whatever the create function hardcoded, which is per-role agent access decided by a literal. A new role now reaches no agent, and the refusal names its own fix. The eight existing grants are untouched: this changes the default, not anybody''s access.';
