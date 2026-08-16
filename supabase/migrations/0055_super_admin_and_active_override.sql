-- 0055 — two admin-console gaps Rupash named, 2026-08-16.
--
-- (1) "Super Admin - No one should be allowed to change the super admin."
-- (2) "user page should have add/edit active and inactive functions"
--
-- ============================================================================
-- 1. A SUPER ADMIN'S ROLE IS NOT CHANGEABLE
-- ============================================================================
--
-- `guard_last_super_admin()` (0029) only refuses to remove the LAST one. With
-- two super admins either could demote the other and the trigger would allow
-- it, because one would still remain. The API also explicitly permitted
-- `set_role` on a super admin.
--
-- Enforced in the DATABASE, not only in the route. The console is one caller;
-- a script, a future endpoint, or a hand-run SQL statement are others, and a
-- rule that only exists in a route handler is a rule that holds until somebody
-- writes a second way in. This project has already been bitten by exactly that
-- shape — the service-token exemption that made whitelist mode enforce nothing.
--
-- Deliberately NOT blocking `is_super_admin` changes outright: promoting a new
-- super admin must stay possible, and demoting the last one is already refused
-- by the 0029 trigger. What is blocked is quietly moving a super admin onto a
-- lesser ROLE, which reads as a smaller change than it is.

create or replace function guard_super_admin_role()
  returns trigger
  language plpgsql
  security definer
  set search_path = public
as $$
begin
  if old.is_super_admin and new.is_super_admin
     and coalesce(new.role_key, '') is distinct from coalesce(old.role_key, '') then
    raise exception
      'A super admin''s role cannot be changed. Remove the super-admin flag first, deliberately, if that is really what you mean.';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_guard_super_admin_role on employees;
create trigger trg_guard_super_admin_role
  before update on employees
  for each row
  execute function guard_super_admin_role();

comment on function guard_super_admin_role is
  'Refuses to move a super admin onto a lesser role. Enforced here rather than only in the admin route because a rule that lives in one caller holds only until somebody writes a second way in.';

-- ============================================================================
-- 2. A HUMAN'S ACTIVE/INACTIVE DECISION OUTRANKS THE SYNC
-- ============================================================================
--
-- `employees.active` is owned by the nightly Lark sync: it deactivates whoever
-- has left the tenant. Giving the console an Activate/Deactivate button without
-- this column would mean an admin deactivating someone at 10am and the sync
-- silently reactivating them at 2am, with nothing in the interface admitting it
-- happened. Worse than not offering the button.
--
-- So: a console change sets `active_locked`, and the sync leaves those rows
-- alone. The lock is per-person and reversible, and it records who and when so
-- "why is this person switched off" has an answer.
--
-- INACTIVE AND SUSPENDED ARE STILL DIFFERENT THINGS, and both should exist.
-- Inactive means "not here" — the resolver never finds them and MIRA says "I
-- don't have you on the staff list". Suspended (a role with no capabilities)
-- means "here, but not allowed" and says so. The second is the right tool for
-- someone still in the company; the first is what the sync uses for leavers.
alter table employees
  add column if not exists active_locked boolean not null default false,
  add column if not exists active_changed_by uuid references employees(id) on delete set null,
  add column if not exists active_changed_at timestamptz,
  add column if not exists active_note text;

comment on column employees.active_locked is
  'True when a human set active/inactive from the console. The Lark sync must skip these rows — otherwise an admin''s decision is silently undone at 2am and the console never admits it.';
comment on column employees.active_note is
  'Why this person was switched off by hand. Answers "why is this person deactivated" months later, which nothing else can.';
