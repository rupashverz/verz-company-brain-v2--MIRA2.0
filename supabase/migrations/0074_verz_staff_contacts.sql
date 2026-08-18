-- Verz Company Brain — 0074: a Verz employee is not the client's contact.
--
-- Rupash, 2026-08-19: "Move them out and also your sync codes are also updated
-- to ensure this will not happen in future syncing?"
--
-- 21 contacts across 12 clients carry a @verzdesign.com or @verzconsulting.com
-- address — the sales rep or PM recorded where the client's own person belongs.
-- 16 of them are is_primary, so they are what a screen or MIRA offers as THE
-- contact for that client: "who do I email about Yeo Law's site" answers with
-- Verz's own salesman.
--
-- WHY A GENERATED COLUMN AND NOT A ONE-OFF UPDATE PLUS A SYNC RULE.
--
-- The sync rule is written too (both scripts now skip these), but a rule in a
-- script is a rule somebody has to remember on the day they add a third sync,
-- or a fourth contact path. This repo already has the scar: rule S5 is broken
-- twice IN THE FILE THAT DOCUMENTS IT. A generated column cannot be forgotten
-- by a future writer, because it is computed on write by the database rather
-- than asserted by the caller — the same reasoning as websites.domain (0009),
-- searchable_name (0057) and maintenance_types.is_paid_service_credit (0028).
--
-- NOTHING IS DELETED, and that matters here more than usual: six of the twelve
-- clients have NO other contact at all, so deleting would leave them blank
-- rather than corrected. The rows stay, flagged, and the read paths present
-- them as Verz's team rather than as the client's people. Which is also the
-- honest answer — "Hou Feng handles this account" is real and useful, it is
-- just not a client contact.

create or replace function is_verz_staff_email(email text)
returns boolean
language sql
immutable
as $$
  select case
    when email is null or position('@' in email) = 0 then false
    else
      -- The domain, lower-cased, with any subdomain allowed: sg5.verzdesign.com
      -- and demo.verzdesign.com are Verz infrastructure too.
      (
        select bool_or(
          d = own or d like ('%.' || own)
        )
        from (select lower(split_part(email, '@', 2)) as d) x,
             (values
               ('verzdesign.com'),
               ('verzdesign.co'),
               ('verzconsulting.com'),
               ('verzdigital.com'),
               ('verzdigital.com.my'),
               ('verzdigital.com.ph'),
               ('verz1.com'),
               ('verzlab.com'),
               ('verzshop.com'),
               ('verztest.com')
             ) as owned(own)
      )
  end
$$;

comment on function is_verz_staff_email(text) is
  'True when an address belongs to Verz itself rather than to a client. IMMUTABLE '
  'so it is legal in a generated column — keep it that way. The JS twin is '
  'isVerzOwnDomain() in lib/verz-domains.ts, which the search paths use; change '
  'one, change the other.';

alter table contacts
  add column if not exists is_verz_staff boolean
  generated always as (is_verz_staff_email(email)) stored;

comment on column contacts.is_verz_staff is
  'Generated: this contact is a Verz employee (sales rep, PM), not the client''s '
  'own person. Read paths exclude these from the client''s contacts and from the '
  'primary-contact pick, and surface them separately as the Verz team. Computed '
  'by the database so no sync can forget it.';

create index if not exists idx_contacts_is_verz_staff
  on contacts (client_id)
  where is_verz_staff;

-- A Verz employee must never be the client's PRIMARY contact. The flag above
-- stops them being presented as one, but leaving the boolean set would keep the
-- wrong answer sitting in the row for anything reading the table directly —
-- the export, a future screen, a hand-written query.
update contacts
   set is_primary = false,
       role = case when role = 'primary' then 'verz_team' else role end
 where is_verz_staff
   and (is_primary or role = 'primary');
