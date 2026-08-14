-- Verz Company Brain — 0016: keep each maintenance row's own contact person
--
-- THE BUG THIS FIXES
--
-- Rupash, 2026-08-15: "there are many person with same name so you can't
-- just treat the person as same person unless you verify the email
-- addresses they are using, the phone number etc."
--
-- He is right, and the live data is emphatic. Laravel's `maintenances`
-- rows with client_name = 'Michelle' carry TEN different email addresses:
--
--   michelle.low@acez.com.sg          Acez Sensing / Blue Gizmo / Isolab / Taishio
--   michelle.neo@home101.sg           Aircold
--   michelle@ampersand-studio.com     Ampersand
--   ml@ignisa.com                     IGnesis Consultants
--   michelle@sandsglobal.com.sg       Sands Global
--   michelle.goh@v3smarttech.com      V3 Smart Tech
--   michelle_centeno@welcia.com.sg    Welcia Singapore
--   dr.michelle.ho@gmail.com          The Plastic & Aesthetic Practice
--   supergroomers.academy@gmail.com   Supergroomers Pet Academy
--   pohcp@seiko-mfg.sg                Seiko Instrument  (not a Michelle at all)
--
-- Nine or more different women named Michelle, at nine different companies.
-- Across the whole table, 294 client names cover more than one email
-- address — "David" spans 14, "Daniel" 11, "Chris" 11.
--
-- Two things were wrong as a result:
--
--   1. DATA LOSS. sync-laravel kept only the FIRST email seen per resolved
--      client, so of Michelle's ten people only one was written. Six
--      contacts existed on that client record against ten real people.
--
--   2. LOST ASSOCIATION. Even the contacts that survived were attached to
--      the client, not to the maintenance row they came from, so nothing
--      recorded WHICH Michelle belongs to WHICH company. The pending split
--      of bundled clients would then have copied every Michelle onto every
--      company — precisely the "treat them as the same person" mistake.
--
-- Keeping the contact on the maintenance row preserves the association
-- exactly as Laravel holds it: this contract period, this company, this
-- person. Contacts are still created in `contacts` for search, but they are
-- now derived per row and deduplicated on EMAIL (falling back to phone),
-- never on name.

alter table maintenance_plans
  add column contact_name text,
  add column contact_email text,
  add column contact_phone text;

create index idx_maintenance_plans_contact_email on maintenance_plans (lower(contact_email));

comment on column maintenance_plans.contact_email is
  'The contact email from THIS Laravel maintenances row. Authoritative for identifying the person: names collide constantly (10 different "Michelle" addresses across 9 companies), email does not.';
