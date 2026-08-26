-- 0160 — §16.F.18. admin_assistants_create has been broken since 0129.
--
-- ── THE BUG, READ DIRECTLY FROM 0076's FUNCTION BODY, NOT INFERRED ──────────
--
-- admin_assistants_create's INSERT has always been:
--   insert into public.assistants (key, name, description, status)
--   values (p_key, p_name, p_description, 'active');
-- No department_key. 0129 made assistants.department_key NOT NULL with no
-- default. Every call to this function since 0129 shipped would throw a
-- NOT NULL constraint violation — which means clicking "New assistant" in
-- the console has been broken for as long as that constraint has existed,
-- and nothing caught it because nothing has clicked the button since.
--
-- ── WHY THIS IS A DROP + CREATE, NOT A PLAIN CREATE OR REPLACE ──────────────
--
-- A naive `create or replace function admin_assistants_create(..., 7 params,
-- p_department_key text default 'maintenance')` does NOT replace the old
-- 7-parameter function — Postgres identifies a function by name AND its full
-- parameter type list, so an 8th parameter (even a defaulted trailing one)
-- makes this a DIFFERENT, ADDITIONAL overload. The broken 7-arg version
-- would keep existing, callable, and PostgREST resolving an RPC call by
-- named jsonb arguments against two same-named overloads is exactly the kind
-- of ambiguity nobody wants to debug live. Dropped explicitly first, so
-- there is exactly one admin_assistants_create afterward, matching what
-- existed before this bug too.
--
-- ── DEFAULT 'maintenance', BUT THE CALLER PASSES IT EXPLICITLY ──────────────
--
-- The default exists so this function stays callable by anything that has
-- not been updated (there is nothing that has not, today, but a default
-- costs nothing and is the safer shape for a parameter every prior caller
-- was written before). /api/admin/assistants/route.ts is updated in the same
-- change to pass p_department_key explicitly from the console's own new
-- department field, so the SQL default is a floor, not the real answer, the
-- same relationship BRAIN_LLM_PROVIDER has to the registry (CLAUDE.md).

drop function if exists public.admin_assistants_create(text, text, text, text, text[], text, text);

create function public.admin_assistants_create(
  p_key             text,
  p_name            text,
  p_description     text,
  p_copy_tools_from text,
  p_role_keys       text[],
  p_actor_type      text,
  p_actor_id        text,
  p_department_key  text default 'maintenance'
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  role_key text;
  audit_id uuid;
begin
  insert into public.assistants (key, name, description, status, department_key)
  values (p_key, p_name, p_description, 'active', p_department_key);

  insert into public.channels (key, assistant_key, kind, name, status)
  values (p_key || '-web', p_key, 'web', p_name || '-Web', 'active');

  if p_copy_tools_from is not null then
    insert into public.assistant_tools (assistant_key, tool_name, permission_key, enabled)
    select p_key, tool_name, permission_key, enabled
    from public.assistant_tools
    where assistant_key = p_copy_tools_from;
  end if;

  if p_role_keys is not null then
    foreach role_key in array p_role_keys loop
      insert into public.role_assistants (role_key, assistant_key) values (role_key, p_key);
    end loop;
  end if;

  audit_id := public.admin_record_audit(
    p_actor_type, p_actor_id, 'assistants', p_key, 'create',
    null, jsonb_build_object('name', p_name, 'department_key', p_department_key, 'copied_tools_from', p_copy_tools_from, 'roles', to_jsonb(p_role_keys))
  );

  return jsonb_build_object('ok', true, 'key', p_key, 'audit_id', audit_id);
end;
$$;
revoke all on function public.admin_assistants_create from public;
grant execute on function public.admin_assistants_create to service_role;

-- ---------------------------------------------------------------------------
-- Self-check — call the REAL function for a throwaway key, prove the exact
-- failure this migration fixes no longer happens, then clean up. Not a
-- source-text check: the whole point is that the INSERT actually succeeds
-- against the real NOT NULL constraint, which only calling it can prove.
-- ---------------------------------------------------------------------------
do $$
declare
  probe_key text := '__0160_self_check_probe__';
  result jsonb;
  row_department text;
begin
  -- Clean slate, in case a prior failed run of this migration left one.
  delete from public.role_assistants where assistant_key = probe_key;
  delete from public.assistant_tools where assistant_key = probe_key;
  delete from public.channels where assistant_key = probe_key;
  delete from public.assistants where key = probe_key;

  result := public.admin_assistants_create(
    probe_key, 'Self-Check Probe', 'migration 0160 self-check, deleted immediately',
    null, array[]::text[], 'migration', '0160', 'maintenance'
  );
  if not (result ->> 'ok')::boolean then
    raise exception '0160: admin_assistants_create did not report ok=true — %', result;
  end if;

  select department_key into row_department from public.assistants where key = probe_key;
  if row_department is distinct from 'maintenance' then
    raise exception '0160: probe row department_key is %, expected ''maintenance'' — the INSERT this migration fixed did not actually take.', row_department;
  end if;

  -- Cleanup. audit_logs is append-only by design (0060) and is left as-is —
  -- one small, permanent trace of this migration having run is the same
  -- shape every other audited write in this system leaves.
  delete from public.role_assistants where assistant_key = probe_key;
  delete from public.assistant_tools where assistant_key = probe_key;
  delete from public.channels where assistant_key = probe_key;
  delete from public.assistants where key = probe_key;
end $$;
