-- Verz Company Brain — 0033: Staff is the default role, not Maintenance
--
-- Rupash: "Default Role is Staff."
--
-- The default matters more than any other role, because it is the one nobody
-- chooses — it is what every new joiner silently receives, and the one most
-- likely to be wrong for the longest without anyone noticing. Making
-- `maintenance` the default meant every new person got client financials on
-- their first day by accident.
--
-- Staff is deliberately useful but not privileged: enough to answer "what do
-- we do for this client, what is expiring, what did they last raise, how do
-- we handle X" — and not contract values, prices or service-credit balances.
-- Someone who needs those gets Maintenance or Sales, which is a decision
-- somebody makes rather than a default nobody reviewed.
--
-- All of this is editable in the console, and that is the point: the seed is
-- a starting position, not a policy.

-- DEMOTE FIRST, THEN INSERT. Only one role may be the default (partial unique
-- index, 0029), and the first draft of this migration inserted Staff as the
-- default while Maintenance still held it — rejected outright with 23505. The
-- constraint did its job; the ordering was mine to get right. Both statements
-- are in one transaction, so there is never a moment with two defaults nor a
-- moment with none.
update roles set is_default = false where is_default;

insert into roles (key, name, description, is_system, is_default, max_approval_tier)
values (
  'staff',
  'Staff',
  'Everyone by default: client records, renewals, tickets and SOPs. No financials.',
  false,
  true,
  'none'
)
on conflict (key) do update
  set name = excluded.name,
      description = excluded.description,
      is_default = true;

insert into role_capabilities (role_key, capability_key) values
  ('staff', 'client.records'),
  ('staff', 'renewals'),
  ('staff', 'tickets'),
  ('staff', 'knowledge')
on conflict do nothing;

insert into role_assistants (role_key, assistant_key)
values ('staff', 'mira')
on conflict do nothing;

-- Anyone already created with the old default becomes Staff. Only rows the
-- previous default gave them — a role somebody chose deliberately is left
-- alone, and so is the super admin.
update employees
   set role_key = 'staff'
 where role_key = 'maintenance'
   and not is_super_admin;
