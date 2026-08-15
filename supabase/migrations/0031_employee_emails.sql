-- Verz Company Brain — 0031: a person can have more than one email address
--
-- Rupash: "some people has two email address so should have ability to add
-- additional email address through backend."
--
-- WHY A SINGLE COLUMN WAS NEVER GOING TO HOLD
--
-- `employees.email` is one address, and identity resolution matched on it.
-- So somebody whose Lark account carries rupash@ but who signs in to
-- MIRA-Web with r.pratap@ resolves to NOBODY — and once whitelist mode is on,
-- that is not a cosmetic problem: it is a member of staff locked out of the
-- Brain with no obvious cause, because the Lark side keeps working (MIRA
-- identifies people by open_id, not email).
--
-- Every alias belongs to exactly one person, enforced on lower(email). Two
-- people sharing an address is not a real case, and letting it happen would
-- make "who asked this?" unanswerable.
--
-- employees.email SURVIVES as the primary/display address. It is what the
-- console shows, what Dify is handed as a user id, and what six existing
-- queries read; turning it into a view over this table would be tidier and
-- would break more than it fixed. The two are kept in step by a trigger below
-- rather than by remembering.

create table employee_emails (
  id          uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees(id) on delete cascade,
  email       text not null,
  -- Exactly one primary per person, enforced by index below. The primary is
  -- mirrored onto employees.email so display and legacy reads keep working.
  is_primary  boolean not null default false,
  -- 'lark' when the directory sync wrote it, 'manual' when added in the
  -- console. Worth recording: a manual alias must survive a sync that no
  -- longer sees it, and without the source there is no way to tell the two
  -- apart.
  source      text not null default 'manual' check (source in ('lark','manual')),
  created_at  timestamptz not null default now()
);

-- One person per address. Case-insensitive, because people type their own
-- email inconsistently and a duplicate here means two identities for one
-- human.
create unique index idx_employee_emails_unique on employee_emails (lower(email));
create index idx_employee_emails_employee on employee_emails (employee_id);
create unique index idx_employee_emails_one_primary
  on employee_emails (employee_id) where is_primary;

comment on table employee_emails is
  'Every email address that identifies a person. MIRA-Web matches a signed-in user against this table, so an alias works as well as the primary. MIRA in Lark matches on open_id and does not depend on it. source distinguishes addresses the Lark sync wrote from ones added by hand, so a sync cannot delete a manual alias.';

-- Backfill from what already exists, so nothing has to be re-entered.
insert into employee_emails (employee_id, email, is_primary, source)
select id, email, true, 'lark'
from employees
where email is not null
on conflict do nothing;

-- Keep employees.email pointing at the primary, in both directions, rather
-- than relying on every write path to remember.
create or replace function sync_primary_employee_email()
  returns trigger
  language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    if old.is_primary then
      update employees
         set email = (select email from employee_emails
                       where employee_id = old.employee_id
                       order by created_at limit 1)
       where id = old.employee_id;
    end if;
    return old;
  end if;

  if new.is_primary then
    -- Demote any previous primary first: the partial unique index would
    -- otherwise reject the new one, and "you already have a primary" is a
    -- useless error for something the system can resolve itself.
    update employee_emails
       set is_primary = false
     where employee_id = new.employee_id and id <> new.id and is_primary;
    update employees set email = new.email where id = new.employee_id;
  end if;
  return new;
end;
$$;

create trigger trg_sync_primary_employee_email
  after insert or update or delete on employee_emails
  for each row execute function sync_primary_employee_email();

alter table employee_emails enable row level security;
create policy "employee_emails readable by authenticated"
  on employee_emails for select to authenticated using (true);

-- ---------------------------------------------------------------------------
-- Resolve a person from ANY of their addresses
-- ---------------------------------------------------------------------------
--
-- One function so the API, the console and anything later cannot disagree
-- about who an address belongs to — the same reason employee_capabilities()
-- exists rather than the rule being re-expressed in TypeScript.
create or replace function employee_by_email(p_email text)
  returns uuid
  language sql
  stable
  security invoker
  set search_path = public
as $$
  select e.id
  from employees e
  join employee_emails m on m.employee_id = e.id
  where lower(m.email) = lower(trim(coalesce(p_email, '')))
    and e.active
  limit 1;
$$;

comment on function employee_by_email(text) is
  'The employee owning an email address, primary or alias. Returns null for an unknown address, which in whitelist mode is a refusal rather than an error.';

grant execute on function employee_by_email(text) to authenticated, service_role;
