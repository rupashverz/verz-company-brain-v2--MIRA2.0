-- Verz Company Brain — 0032: keep employees.email and employee_emails in step
--
-- Caught by testing 0031, not by reading it. The backfill copied every
-- EXISTING address into employee_emails and then nothing kept the two in
-- step, so a person created afterwards had employees.email set and no row in
-- employee_emails at all:
--
--   insert employees (email: 'alias-primary@…')  ->  employee_by_email() = null
--
-- Under whitelist mode that is not cosmetic. Anyone added through the console,
-- or by any future path that writes employees directly, would be recognised in
-- Lark (which matches on open_id) and refused on MIRA-Web (which matches on
-- email) — the confusing half-locked-out state this table existed to prevent.
--
-- WHY THIS DOES NOT LOOP
--
-- There are now triggers in both directions: employee_emails writes the
-- primary back to employees.email (0031), and this one writes a new
-- employees.email into employee_emails. The cycle terminates because the
-- insert here is ON CONFLICT DO NOTHING — the second pass finds the address
-- already present, writes nothing, and fires no further trigger.

create or replace function ensure_employee_email_row()
  returns trigger
  language plpgsql
as $$
begin
  if new.email is null or trim(new.email) = '' then
    return new;
  end if;

  -- Only when it actually changed. AFTER UPDATE fires even when the value is
  -- identical, and re-running this on every unrelated employee update is
  -- pointless work on a table the console writes to often.
  if tg_op = 'UPDATE' and old.email is not distinct from new.email then
    return new;
  end if;

  insert into employee_emails (employee_id, email, is_primary, source)
  values (
    new.id,
    lower(trim(new.email)),
    -- Primary only if they have none yet; otherwise this is an additional
    -- address and promoting it would silently demote the one someone chose.
    not exists (select 1 from employee_emails where employee_id = new.id and is_primary),
    'manual'
  )
  on conflict do nothing;

  return new;
end;
$$;

create trigger trg_ensure_employee_email_row
  after insert or update of email on employees
  for each row execute function ensure_employee_email_row();

comment on function ensure_employee_email_row() is
  'Mirrors employees.email into employee_emails so a person created or edited directly is still resolvable by email. Pairs with sync_primary_employee_email() (0031) writing the other way; the cycle terminates on ON CONFLICT DO NOTHING.';

-- Catch anyone created between 0031 and this migration.
insert into employee_emails (employee_id, email, is_primary, source)
select e.id, lower(trim(e.email)), true, 'manual'
from employees e
where e.email is not null
  and not exists (select 1 from employee_emails m where m.employee_id = e.id)
on conflict do nothing;
