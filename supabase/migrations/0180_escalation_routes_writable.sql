-- Verz Company Brain — 0180: let the console edit escalation routes.
--
-- ROADMAP 2.10.4.5: *"Escalation routes editor (0054 is a table with no UI)."*
--
-- 0054 put Rupash's real routing into a table — maintenance to the three
-- Freshdesk agents, maintenance-plan renewals to Jen, domain/hosting/SSL/email
-- renewals to Janice, Elly as supervisor for risk — precisely so that a person
-- changing roles would not need a deploy. **Two months later it still needs
-- one**, because nothing can write the table but a migration. The reason 0054
-- gives for being a table rather than a prompt constant is the reason this is
-- worth closing: *"people change roles, and a hardcoded name means a deploy to
-- fix a misdirected escalation."* A table only an engineer can edit is a
-- hardcoded name with extra steps.
--
-- ── NO NEW WRITE PATH. IT JOINS THE ONE THAT ALREADY EXISTS ─────────────────
--
-- This adds no function and no privilege. `admin_audited_write` (0076) already
-- performs every mutating admin action so that the change and its audit row
-- commit together, and it refuses any column not on these two allowlists:
--
--   admin_writable_fields  what may be SET or INSERTed
--   admin_writable_keys    what may appear in a WHERE
--
-- So the entire migration is two inserts. **That is the design working**: a new
-- editable table costs a data change rather than a new SECURITY DEFINER
-- function nobody reviews, and anything omitted here is refused loudly at the
-- moment of use rather than written unaudited.
--
-- ── WHAT IS DELIBERATELY NOT WRITABLE ──────────────────────────────────────
--
-- `id` and `created_at` are absent from the FIELDS list. An admin may not set
-- a row's identity or backdate when it appeared — `id` is `gen_random_uuid()`
-- and `created_at` is `now()`, and both are the kind of thing an audit trail
-- depends on being generated rather than supplied. `id` IS on the KEYS list,
-- because that is how a specific route is addressed for update or delete.
--
-- `active` is included: 0054 gave it a default of true and no way to flip it,
-- so a route could be created and never stood down. Deactivating beats
-- deleting for a person who has left a topic but may return to it, and it
-- keeps the audit trail pointing at a row that still exists.

insert into admin_writable_fields (table_name, column_name) values
  ('escalation_routes', 'assistant_key'),
  ('escalation_routes', 'topic'),
  ('escalation_routes', 'employee_id'),
  ('escalation_routes', 'priority'),
  ('escalation_routes', 'note'),
  ('escalation_routes', 'active')
on conflict do nothing;

insert into admin_writable_keys (table_name, column_name) values
  ('escalation_routes', 'id')
on conflict do nothing;

do $$
declare
  v_fields int;
  v_keys   int;
  v_bad    text;
begin
  select count(*) into v_fields from admin_writable_fields where table_name = 'escalation_routes';
  select count(*) into v_keys   from admin_writable_keys   where table_name = 'escalation_routes';
  if v_fields <> 6 then
    raise exception '0180: expected 6 writable fields on escalation_routes, found %.', v_fields;
  end if;
  if v_keys <> 1 then
    raise exception '0180: expected exactly 1 key column on escalation_routes, found %.', v_keys;
  end if;

  -- EVERY ALLOWLISTED NAME MUST BE A REAL COLUMN. A typo here does not fail
  -- when the migration runs; it fails months later as "x is not a writable
  -- field", on the one screen somebody is trying to use, and reads like the
  -- editor is broken rather than like a misspelling. The same shape as 0177
  -- guessing `config`/`key` when the columns were `condition`/`policy_key`.
  select string_agg(w.column_name, ', ') into v_bad
    from admin_writable_fields w
   where w.table_name = 'escalation_routes'
     and not exists (
       select 1 from information_schema.columns c
        where c.table_schema = 'public'
          and c.table_name = 'escalation_routes'
          and c.column_name = w.column_name
     );
  if v_bad is not null then
    raise exception '0180: these are not columns on escalation_routes: %', v_bad;
  end if;

  -- AND THE TWO THAT MUST STAY UNWRITABLE, asserted rather than assumed:
  -- an admin who could set `id` or `created_at` could rewrite what the audit
  -- trail points at, or when it claims a route appeared.
  if exists (
    select 1 from admin_writable_fields
     where table_name = 'escalation_routes' and column_name in ('id', 'created_at')
  ) then
    raise exception '0180: id/created_at must not be settable on escalation_routes.';
  end if;
end
$$;
