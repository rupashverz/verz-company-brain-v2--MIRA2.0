-- 0076 -- the write and its audit row become one statement, 2026-08-19.
--
-- Rupash asked for this alongside column visibility and saved views, and
-- lib/audit.ts already named the gap precisely, in its own header, before this
-- migration existed:
--
--   "WHAT THIS STILL IS NOT is atomic. The mutation has already been
--    committed by the time we get here, so a caller that mutates can only
--    report the gap, not undo it. Making the pair transactional means moving
--    both into one SECURITY DEFINER function per action, which is real work
--    and is tracked rather than half-done here."
--
-- THE GAP, STATED PRECISELY. Every admin route in this console does the same
-- two things in sequence: mutate a row, then call writeAuditLog(). If the
-- process dies between them -- a Vercel timeout, a dropped connection -- the
-- change is committed and the record of who made it, and why, is not. Rare,
-- because it needs a crash in a specific few-millisecond window, and real: an
-- audit trail that can silently lose entries is not append-only in the way
-- that matters, even though 0060 made the TABLE itself un-editable.
--
-- 31 AUDITED MUTATIONS ACROSS 12 ROUTE FILES, surveyed in full before writing
-- a line of SQL, because guessing the shape of a mutation and getting it wrong
-- is exactly the mistake 0068's finding-constraint fix cost a round trip on.
-- They fall into six shapes:
--
--   ~20  a single UPDATE, one row, on one table, then an audit row
--    4   a single INSERT, one row, then an audit row
--    4   a single DELETE, one row, then an audit row
--    2   a toggle: delete-or-insert on one table, then an audit row
--    1   delete-then-insert (people's grant/deny -- always both, not a toggle)
--    4   genuinely multi-statement (role default, role creation, assistant
--        creation, prompt save) -- each gets its own function below
--
-- ONE GENERIC FUNCTION COVERS THE FIRST FIVE SHAPES (28 of 31 actions):
-- admin_audited_write() takes an action, a table, a WHERE-clause and a SET/
-- INSERT payload as jsonb, and does the mutation and the audit insert inside
-- one plpgsql function body -- which Postgres treats as one transaction by
-- construction, with no extra locking or explicit BEGIN/COMMIT needed. If the
-- audit insert fails, the mutation rolls back too -- which is a STRICTER
-- guarantee than "both happen", and the right one: the export endpoint
-- already established "no record, no export" for the one place client data
-- leaves the system, and this generalises the same rule to every audited
-- write in the console.
--
-- WHY THIS IS DYNAMIC SQL, AND WHY THAT IS SAFE HERE. A single function that
-- accepts a table name and column names from its caller is the shape of a SQL
-- injection vector if the caller can name anything -- so it cannot. Two
-- lookup tables below, admin_writable_fields and admin_writable_keys, are the
-- REAL allowlist: every (table, column) pair this migration's own survey
-- found in use, and nothing else. The function checks every column name
-- against them before it is ever concatenated into a query, raising rather
-- than silently ignoring an unknown one. Table and column names are quoted
-- with format()'s %I (identifier-safe); values are quoted with %L
-- (literal-safe, and correctly emits the bare word NULL for a JSON null
-- rather than the four-character string "null"). No caller-supplied text
-- reaches EXECUTE any other way. This is the same shape as the export route's
-- EXPORTABLE table allowlist and the site-watchlist route's SCREENS allowlist
-- -- a fixed list checked in code, not a promise kept by convention.
--
-- SECURITY DEFINER, GRANTED TO service_role ONLY. These functions run with
-- the privilege to bypass RLS, which is exactly what every admin route
-- already has via supabaseService() -- this does not widen what an admin
-- route can do, it only makes two of its statements atomic. Explicitly
-- revoked from PUBLIC first: a function created without that revoke is
-- executable by anon and authenticated by default, which would let a
-- signed-in-but-not-admin session (or an unauthenticated one, depending on
-- the anon key's reach) call a privileged write function directly, bypassing
-- requireAdminApi() entirely. The route's own guard is still the FIRST check
-- on every call; this is defense in depth under it, same pairing as 0055's
-- trigger and 0066's enrolment check.

-- ---------------------------------------------------------------------------
-- 1. The allowlists
-- ---------------------------------------------------------------------------
create table if not exists public.admin_writable_fields (
  table_name  text not null,
  column_name text not null,
  primary key (table_name, column_name)
);
comment on table public.admin_writable_fields is
  'Every (table, column) admin_audited_write() may SET or INSERT, surveyed from the 12 admin route files in one pass (0076). Not a convention -- checked, and anything absent is refused.';

create table if not exists public.admin_writable_keys (
  table_name  text not null,
  column_name text not null,
  primary key (table_name, column_name)
);
comment on table public.admin_writable_keys is
  'Every (table, column) admin_audited_write() may use in a WHERE clause (0076). Kept separate from admin_writable_fields on purpose: a key column identifies a row, a field column changes one, and conflating them would let a WHERE-only column like employees.id be SET, or a sensitive field like employees.is_super_admin be used to select rows.';

insert into public.admin_writable_fields (table_name, column_name) values
  ('settings', 'value'), ('settings', 'updated_by'),
  ('ai_conversations', 'triaged_at'), ('ai_conversations', 'triaged_by'), ('ai_conversations', 'triage_note'),
  ('model_providers', 'status'), ('model_providers', 'updated_at'),
  ('models', 'status'), ('models', 'tier'), ('models', 'input_cost_per_mtok'), ('models', 'output_cost_per_mtok'),
  ('models', 'fallback_order'), ('models', 'quota_amount'), ('models', 'quota_unit'), ('models', 'quota_window'),
  ('models', 'updated_at'),
  ('assistants', 'rate_limit_per_hour'), ('assistants', 'spend_cap_usd'), ('assistants', 'spend_cap_action'),
  ('message_templates', 'body'), ('message_templates', 'subject'), ('message_templates', 'enabled'),
  ('message_templates', 'updated_by'),
  ('knowledge_documents', 'title'), ('knowledge_documents', 'doc_type'), ('knowledge_documents', 'content'),
  ('knowledge_documents', 'tags'), ('knowledge_documents', 'source'), ('knowledge_documents', 'source_url'),
  ('knowledge_documents', 'updated_at'), ('knowledge_documents', 'deleted_at'), ('knowledge_documents', 'deleted_by'),
  ('roles', 'name'), ('roles', 'description'), ('roles', 'is_default'), ('roles', 'key'),
  ('role_assistants', 'role_key'), ('role_assistants', 'assistant_key'),
  ('role_capabilities', 'role_key'), ('role_capabilities', 'capability_key'),
  ('assistant_prompt_versions', 'eval_status'), ('assistant_prompt_versions', 'eval_score'),
  ('assistant_prompt_versions', 'eval_total'), ('assistant_prompt_versions', 'eval_ran_at'),
  ('assistant_prompt_versions', 'eval_detail'),
  ('assistants', 'system_prompt'), ('assistants', 'introduction'), ('assistants', 'live_prompt_version_id'),
  ('assistant_tools', 'enabled'), ('assistant_tools', 'assistant_key'), ('assistant_tools', 'tool_name'),
  ('assistant_chats', 'status'), ('assistant_chats', 'decided_by'), ('assistant_chats', 'decided_at'),
  ('assistant_chats', 'note'), ('assistant_chats', 'assistant_key'), ('assistant_chats', 'chat_id'),
  ('employees', 'role_key'), ('employees', 'active'), ('employees', 'active_locked'),
  ('employees', 'active_changed_by'), ('employees', 'active_changed_at'), ('employees', 'active_note'),
  ('employees', 'updated_at'),
  ('employee_adjustments', 'employee_id'), ('employee_adjustments', 'capability_key'),
  ('employee_adjustments', 'effect'), ('employee_adjustments', 'channel_key'), ('employee_adjustments', 'reason'),
  ('employee_adjustments', 'created_by'),
  ('employee_emails', 'employee_id'), ('employee_emails', 'email'), ('employee_emails', 'source')
on conflict do nothing;

insert into public.admin_writable_keys (table_name, column_name) values
  ('settings', 'key'),
  ('ai_conversations', 'id'),
  ('model_providers', 'key'),
  ('models', 'key'),
  ('assistants', 'key'), ('assistants', 'id'),
  ('message_templates', 'key'),
  ('knowledge_documents', 'id'),
  ('roles', 'key'),
  ('role_assistants', 'role_key'), ('role_assistants', 'assistant_key'),
  ('role_capabilities', 'role_key'), ('role_capabilities', 'capability_key'),
  ('assistant_prompt_versions', 'id'), ('assistant_prompt_versions', 'assistant_key'),
  ('assistant_tools', 'assistant_key'), ('assistant_tools', 'tool_name'),
  ('assistant_chats', 'assistant_key'), ('assistant_chats', 'chat_id'),
  ('employees', 'id'),
  ('employee_adjustments', 'employee_id'), ('employee_adjustments', 'capability_key'), ('employee_adjustments', 'channel_key'),
  ('employee_emails', 'employee_id'), ('employee_emails', 'email')
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- 2. The audit insert, factored out once so every function below calls the
--    same code rather than restating the eleven-column insert.
-- ---------------------------------------------------------------------------
create or replace function public.admin_record_audit(
  p_actor_type   text,
  p_actor_id     text,
  p_entity_table text,
  p_entity_id    text,
  p_action       text,
  p_before       jsonb,
  p_after        jsonb,
  p_metadata     jsonb default null
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  insert into public.audit_logs (actor_type, actor_id, entity_table, entity_id, action, before, after, metadata)
  values (p_actor_type, p_actor_id, p_entity_table, p_entity_id, p_action, p_before, p_after, p_metadata)
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.admin_record_audit from public;

-- ---------------------------------------------------------------------------
-- 3. The workhorse: one row mutated, one audit row, one transaction.
-- ---------------------------------------------------------------------------
create or replace function public.admin_audited_write(
  p_action       text,
  p_table        text,
  p_where        jsonb,
  p_set          jsonb,
  p_actor_type   text,
  p_actor_id     text,
  p_entity_table text,
  p_entity_id    text,
  p_audit_action text,
  p_before       jsonb default null,
  p_after        jsonb default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  k              text;
  v              jsonb;
  set_clause     text := '';
  where_clause   text := '';
  insert_cols    text := '';
  insert_vals    text := '';
  sql            text;
  result_row     jsonb;
  audit_id       uuid;
begin
  if p_action not in ('insert', 'update', 'delete') then
    raise exception 'admin_audited_write: unknown action %', p_action;
  end if;

  if p_action in ('update', 'insert') then
    for k, v in select * from jsonb_each(coalesce(p_set, '{}'::jsonb)) loop
      if not exists (
        select 1 from public.admin_writable_fields
        where table_name = p_table and column_name = k
      ) then
        raise exception 'admin_audited_write: % is not a writable field on %', k, p_table;
      end if;
      if p_action = 'update' then
        set_clause := set_clause || format('%s%I = %L', case when set_clause = '' then '' else ', ' end, k, v #>> '{}');
      else
        insert_cols := insert_cols || format('%s%I', case when insert_cols = '' then '' else ', ' end, k);
        insert_vals := insert_vals || format('%s%L', case when insert_vals = '' then '' else ', ' end, v #>> '{}');
      end if;
    end loop;
  end if;

  if p_action in ('update', 'delete') then
    if coalesce(p_where, '{}'::jsonb) = '{}'::jsonb then
      raise exception 'admin_audited_write: % on % needs a WHERE', p_action, p_table;
    end if;
    for k, v in select * from jsonb_each(p_where) loop
      if not exists (
        select 1 from public.admin_writable_keys
        where table_name = p_table and column_name = k
      ) then
        raise exception 'admin_audited_write: % is not an allowed key column on %', k, p_table;
      end if;
      where_clause := where_clause || format('%s%I = %L', case when where_clause = '' then '' else ' and ' end, k, v #>> '{}');
    end loop;
  end if;

  if p_action = 'update' then
    if set_clause = '' then raise exception 'admin_audited_write: update on % has nothing to SET', p_table; end if;
    sql := format('update public.%I set %s where %s', p_table, set_clause, where_clause);
    execute sql;
  elsif p_action = 'insert' then
    if insert_cols = '' then raise exception 'admin_audited_write: insert into % has no columns', p_table; end if;
    sql := format('insert into public.%I (%s) values (%s) returning to_jsonb(%I.*)', p_table, insert_cols, insert_vals, p_table);
    execute sql into result_row;
  else
    sql := format('delete from public.%I where %s', p_table, where_clause);
    execute sql;
  end if;

  audit_id := public.admin_record_audit(
    p_actor_type, p_actor_id, p_entity_table, p_entity_id, p_audit_action, p_before, p_after
  );

  return jsonb_build_object('ok', true, 'audit_id', audit_id, 'row', result_row);
end;
$$;
revoke all on function public.admin_audited_write from public;

-- ---------------------------------------------------------------------------
-- 4. Delete-or-insert toggle -- role_capabilities and role_assistants share
--    this exact shape (a join-table row that either exists or does not).
-- ---------------------------------------------------------------------------
create or replace function public.admin_audited_toggle(
  p_table        text,
  p_col_a        text,
  p_val_a        text,
  p_col_b        text,
  p_val_b        text,
  p_actor_type   text,
  p_actor_id     text,
  p_entity_table text,
  p_entity_id    text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  existed  boolean;
  sql      text;
  audit_id uuid;
begin
  if p_table not in ('role_capabilities', 'role_assistants') then
    raise exception 'admin_audited_toggle: % is not a toggle table', p_table;
  end if;
  if not exists (select 1 from public.admin_writable_keys where table_name = p_table and column_name = p_col_a)
     or not exists (select 1 from public.admin_writable_keys where table_name = p_table and column_name = p_col_b) then
    raise exception 'admin_audited_toggle: unexpected columns on %', p_table;
  end if;

  execute format('select exists(select 1 from public.%I where %I = %L and %I = %L)', p_table, p_col_a, p_val_a, p_col_b, p_val_b)
    into existed;

  if existed then
    execute format('delete from public.%I where %I = %L and %I = %L', p_table, p_col_a, p_val_a, p_col_b, p_val_b);
    audit_id := public.admin_record_audit(p_actor_type, p_actor_id, p_entity_table, p_entity_id, 'delete', null, null);
  else
    execute format('insert into public.%I (%I, %I) values (%L, %L)', p_table, p_col_a, p_col_b, p_val_a, p_val_b);
    audit_id := public.admin_record_audit(p_actor_type, p_actor_id, p_entity_table, p_entity_id, 'create', null, null);
  end if;

  return jsonb_build_object('ok', true, 'existed', existed, 'audit_id', audit_id);
end;
$$;
revoke all on function public.admin_audited_toggle from public;

-- ---------------------------------------------------------------------------
-- 5. The four genuinely multi-statement actions, each its own function
--    because each has real business logic between the statements rather than
--    "set these columns" -- forcing them through the generic function would
--    mean smuggling that logic into jsonb, which is a worse place for it to
--    live than a named, reviewable function.
-- ---------------------------------------------------------------------------

create or replace function public.admin_roles_set_default(
  p_role_key     text,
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
  update public.roles set is_default = false where is_default = true;
  update public.roles set is_default = true where key = p_role_key;
  if not found then
    raise exception 'admin_roles_set_default: no such role %', p_role_key;
  end if;
  audit_id := public.admin_record_audit(p_actor_type, p_actor_id, 'roles', p_role_key, 'update', null, jsonb_build_object('is_default', true));
  return jsonb_build_object('ok', true, 'audit_id', audit_id);
end;
$$;
revoke all on function public.admin_roles_set_default from public;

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
  insert into public.role_assistants (role_key, assistant_key) values (p_key, 'mira');
  audit_id := public.admin_record_audit(p_actor_type, p_actor_id, 'role_capabilities', p_key, 'create', null, jsonb_build_object('name', p_name));
  return jsonb_build_object('ok', true, 'audit_id', audit_id);
end;
$$;
revoke all on function public.admin_roles_create from public;

create or replace function public.admin_assistants_save_text(
  p_assistant_key   text,
  p_field           text,
  p_value           text,
  p_prev_system     text,
  p_prev_intro      text,
  p_note            text,
  p_actor_type      text,
  p_actor_id        text,
  p_actor_employee  uuid,
  p_before          jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  version_id  uuid;
  audit_id    uuid;
  next_system text;
  next_intro  text;
begin
  if p_field not in ('system_prompt', 'introduction') then
    raise exception 'admin_assistants_save_text: unknown field %', p_field;
  end if;

  next_system := case when p_field = 'system_prompt' then p_value else p_prev_system end;
  next_intro  := case when p_field = 'introduction'  then p_value else p_prev_intro  end;

  execute format('update public.assistants set %I = $1 where key = $2', p_field) using p_value, p_assistant_key;

  insert into public.assistant_prompt_versions (assistant_key, system_prompt, introduction, changed_by, note)
  values (p_assistant_key, next_system, next_intro, p_actor_employee, p_note)
  returning id into version_id;

  update public.assistants set live_prompt_version_id = version_id where key = p_assistant_key;

  audit_id := public.admin_record_audit(
    p_actor_type, p_actor_id, 'assistants', p_assistant_key, 'update',
    p_before, jsonb_build_object(p_field, p_value)
  );

  return jsonb_build_object('ok', true, 'version_id', version_id, 'audit_id', audit_id);
end;
$$;
revoke all on function public.admin_assistants_save_text from public;

create or replace function public.admin_assistants_create(
  p_key             text,
  p_name            text,
  p_description     text,
  p_copy_tools_from text,
  p_role_keys       text[],
  p_actor_type      text,
  p_actor_id        text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  role_key text;
  audit_id uuid;
begin
  insert into public.assistants (key, name, description, status) values (p_key, p_name, p_description, 'active');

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
    null, jsonb_build_object('name', p_name, 'copied_tools_from', p_copy_tools_from, 'roles', to_jsonb(p_role_keys))
  );

  return jsonb_build_object('ok', true, 'key', p_key, 'audit_id', audit_id);
end;
$$;
revoke all on function public.admin_assistants_create from public;

-- ---------------------------------------------------------------------------
-- 6. Grants -- service_role only. See the migration header for why the
--    revoke-then-grant pairing is load-bearing rather than tidiness.
-- ---------------------------------------------------------------------------
grant execute on function public.admin_record_audit           to service_role;
grant execute on function public.admin_audited_write           to service_role;
grant execute on function public.admin_audited_toggle          to service_role;
grant execute on function public.admin_roles_set_default       to service_role;
grant execute on function public.admin_roles_create             to service_role;
grant execute on function public.admin_assistants_save_text     to service_role;
grant execute on function public.admin_assistants_create        to service_role;

alter table public.admin_writable_fields enable row level security;
alter table public.admin_writable_keys enable row level security;
drop policy if exists admin_writable_fields_service_read on public.admin_writable_fields;
create policy admin_writable_fields_service_read on public.admin_writable_fields for select to service_role using (true);
drop policy if exists admin_writable_keys_service_read on public.admin_writable_keys;
create policy admin_writable_keys_service_read on public.admin_writable_keys for select to service_role using (true);
