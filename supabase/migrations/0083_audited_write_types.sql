-- 0083_audited_write_types.sql
--
-- TWO BUGS FROM THE ATOMIC-AUDIT CONVERSION (0076), both found by Rupash
-- adding the first real site to the watchlist.
--
-- ---------------------------------------------------------------------------
-- 1. `admin_audited_write` could not write an ARRAY column.
--
--    "malformed array literal: [\"139.99.86.44\"]"
--
-- The function flattened every value with `v #>> '{}'` and quoted it with
-- `%L`. That is correct for text, numbers, booleans and jsonb — Postgres
-- casts all of those from their text form — and WRONG for a real array
-- column, because a JSON array renders as `["a","b"]` while a Postgres array
-- literal is `{a,b}`. So the write failed outright.
--
-- IT WAS NEVER ONLY SITE HEALTH. `site_checks.ns_records`, `.a_records` and
-- `.mx_records` are text[], and so is `knowledge_documents.tags` — meaning
-- saving a knowledge document WITH TAGS has been failing since 0076 shipped,
-- in a screen nobody had exercised since. Verified by reproducing both
-- against production before writing this.
--
-- The fix is to stop hand-rendering values at all. `jsonb_populate_record`
-- knows the target table's real column types and converts each JSON value to
-- the right one — arrays included — so the function no longer needs to guess.
-- Values travel as a jsonb PARAMETER rather than being interpolated into SQL
-- text, which also removes the last place a value could influence the
-- statement's shape. Identifiers are still validated against the allowlist
-- and still quoted with %I; only the VALUES changed.
--
-- ---------------------------------------------------------------------------
-- 2. `site_watchlist.domain` was a writable KEY but not a writable FIELD.
--
--    "admin_audited_write: domain is not a writable field on site_watchlist"
--
-- A key column is what you match on; a field column is what you set. For an
-- INSERT the primary key has to be both, and 0078 listed it only as a key —
-- so adding a site through the console worked for every column except the one
-- that identifies it. Adding a site was impossible.

insert into admin_writable_fields (table_name, column_name) values
  ('site_watchlist', 'domain')
on conflict do nothing;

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
  k            text;
  v            jsonb;
  set_clause   text := '';
  col_list     text := '';
  where_clause text := '';
  sql          text;
  result_row   jsonb;
  audit_id     uuid;
begin
  if p_action not in ('insert', 'update', 'delete') then
    raise exception 'admin_audited_write: unknown action %', p_action;
  end if;

  -- Columns are validated against the allowlist exactly as before. This is
  -- the security boundary and it has not moved: nothing reaches %I that is
  -- not a name this console is permitted to write.
  if p_action in ('update', 'insert') then
    for k, v in select * from jsonb_each(coalesce(p_set, '{}'::jsonb)) loop
      if not exists (
        select 1 from public.admin_writable_fields
        where table_name = p_table and column_name = k
      ) then
        raise exception 'admin_audited_write: % is not a writable field on %', k, p_table;
      end if;
      col_list   := col_list   || format('%s%I', case when col_list = '' then '' else ', ' end, k);
      -- Values come from the populated record, so each one is already the
      -- column's own type. No casting, no literal rendering, no guessing.
      set_clause := set_clause || format('%s%I = verz_src.%I', case when set_clause = '' then '' else ', ' end, k, k);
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
      -- Qualified with the target's alias: the UPDATE below joins a source
      -- row carrying the SAME column names, and an unqualified `domain = …`
      -- would be ambiguous between the two.
      where_clause := where_clause
        || format('%sverz_t.%I = %L', case when where_clause = '' then '' else ' and ' end, k, v #>> '{}');
    end loop;
  end if;

  if p_action = 'update' then
    if set_clause = '' then raise exception 'admin_audited_write: update on % has nothing to SET', p_table; end if;
    sql := format(
      'update public.%I as verz_t set %s from (select * from jsonb_populate_record(null::public.%I, $1)) as verz_src where %s',
      p_table, set_clause, p_table, where_clause
    );
    execute sql using p_set;

  elsif p_action = 'insert' then
    if col_list = '' then raise exception 'admin_audited_write: insert into % has no columns', p_table; end if;
    sql := format(
      'insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1) returning to_jsonb(%I.*)',
      p_table, col_list, col_list, p_table, p_table
    );
    execute sql into result_row using p_set;

  else
    sql := format('delete from public.%I as verz_t where %s', p_table, where_clause);
    execute sql;
  end if;

  audit_id := public.admin_record_audit(
    p_actor_type, p_actor_id, p_entity_table, p_entity_id, p_audit_action, p_before, p_after
  );

  return jsonb_build_object('ok', true, 'audit_id', audit_id, 'row', result_row);
end;
$$;

revoke all on function public.admin_audited_write from public;
grant execute on function public.admin_audited_write to service_role;
