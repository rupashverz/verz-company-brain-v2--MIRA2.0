-- 0079_people_atomic_audit.sql
--
-- Two bespoke functions for the two people/route.ts actions that don't fit
-- admin_audited_write's single-statement shape, closing out the atomic-audit
-- conversion started in 0076.
--
-- admin_people_set_role_bulk — same batch shape as
-- admin_site_checks_batch_acknowledge (0078): one UPDATE across up to 500
-- employee ids, one audit row per person (never one row for the whole
-- batch — "who changed Poonam's role and when" has to stay answerable per
-- person), all in one transaction.
--
-- admin_people_set_adjustment — grant/deny is ALWAYS delete-then-insert, not
-- a toggle (unlike role_capabilities/role_assistants, which delete OR
-- insert depending on whether the row exists). The route's own comment
-- explains why it's two statements rather than an upsert: the uniqueness
-- rule on employee_adjustments is an expression index over a nullable
-- channel_key (migration 0029), and PostgREST's onConflict can only name
-- plain columns. Both statements were already unconditional in the old
-- code; this just makes them one transaction instead of two round trips
-- with an audit call after.

create or replace function public.admin_people_set_role_bulk(
  p_ids          uuid[],
  p_role_key     text,
  p_before       jsonb,
  p_actor_type   text,
  p_actor_id     text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  emp_id   uuid;
  audit_id uuid;
  audit_ids uuid[] := '{}';
begin
  if p_ids is null or array_length(p_ids, 1) is null then
    raise exception 'admin_people_set_role_bulk needs at least one employee id';
  end if;

  update public.employees
  set role_key = p_role_key, updated_at = now()
  where id = any(p_ids);

  foreach emp_id in array p_ids loop
    audit_id := public.admin_record_audit(
      p_actor_type, p_actor_id, 'employees', emp_id::text, 'update',
      p_before -> emp_id::text,
      jsonb_build_object('role_key', p_role_key, 'via', 'bulk')
    );
    audit_ids := audit_ids || audit_id;
  end loop;

  return jsonb_build_object('ok', true, 'changed', array_length(p_ids, 1), 'audit_ids', audit_ids);
end;
$$;
revoke all on function public.admin_people_set_role_bulk from public;
grant execute on function public.admin_people_set_role_bulk to service_role;

create or replace function public.admin_people_set_adjustment(
  p_employee_id  uuid,
  p_capability_key text,
  p_effect       text,
  p_reason       text,
  p_created_by   uuid,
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
  if p_effect not in ('grant', 'deny') then
    raise exception 'admin_people_set_adjustment: unknown effect %', p_effect;
  end if;

  delete from public.employee_adjustments
  where employee_id = p_employee_id and capability_key = p_capability_key and channel_key is null;

  insert into public.employee_adjustments (employee_id, capability_key, effect, channel_key, reason, created_by)
  values (p_employee_id, p_capability_key, p_effect, null, p_reason, p_created_by);

  audit_id := public.admin_record_audit(
    p_actor_type, p_actor_id, 'employee_adjustments', p_employee_id::text, 'create',
    null, jsonb_build_object('capability_key', p_capability_key, 'effect', p_effect)
  );

  return jsonb_build_object('ok', true, 'audit_id', audit_id);
end;
$$;
revoke all on function public.admin_people_set_adjustment from public;
grant execute on function public.admin_people_set_adjustment to service_role;
