-- Verz Company Brain — 0015: hosting_types lookup for hosting_type_raw
--
-- PROVENANCE
--
-- Laravel stores `maintenances.type_of_hosting` as a bare int and there is
-- no lookup table for it anywhere in the database — established by
-- enumerating all 31 tables in the full mysqldump. Unlike type_of_projects
-- (migration 0013), it could not be reconstructed from data either: hosting
-- names DO appear on 108 maintenance rows, but only inside `remarks` and
-- `login_details` as narrative ("migrated from Vodien to GCE", "Hosting
-- changed by client"), so "Business 40" correlates with ints 10, 1 AND 4 at
-- once. That describes history, not the row's own plan.
--
-- Rupash supplied the labels directly from the maintenance portal on
-- 2026-08-15, looking up one representative project per distinct stored
-- value. That makes these SOURCE-VERIFIED rather than inferred — the
-- opposite of 0013, where positions 2/4/5/6/7 remain display-order guesses.
--
-- Independently cross-checked against Lark's own hosting descriptions,
-- which have nothing to do with type_of_hosting, and the three
-- highest-signal values agree:
--   value 3  -> ISV20 mentions dominate (382, vs 222 for Business 40)
--   value 4  -> Business 40 dominates overwhelmingly (1,938 vs 209)
--   value 12 -> VPS mentions peak here (110), matching "Others - VPS Etc."
-- Value 15 (Shopify Hosting) has no Lark corroboration, which is expected:
-- a Shopify-hosted site has no Vodien/GCE hosting line in Lark to describe.
--
-- 9 and 14 are absent on purpose: no row in the live data uses either, so
-- there was nothing to look up and nothing to guess at.
--
-- Note that several values are not hosting plans at all but statements
-- about the absence of one — "Client's Own Hosting", "Not Available",
-- "No Hosting Records". `is_verz_hosting` makes that explicit so a renewal
-- sweep can tell "we host this and it needs renewing" apart from "we do
-- not host this", rather than every reader re-deriving it from the label.
--
-- Deliberately NO foreign key, same reasoning as 0013: this lookup cannot
-- be synced from Laravel, so an FK would make the sync fail outright if
-- Laravel ever added a fourteenth hosting type. sync-verify checks for
-- unmapped values instead.

create table hosting_types (
  id int primary key,
  title text not null,
  provider text,
  is_verz_hosting boolean not null
);

insert into hosting_types (id, title, provider, is_verz_hosting) values
  (1,  'Client''s Own Hosting',   null,     false),
  (2,  'Business 20 (GCE)',       'GCE',    true),
  (3,  'ISV20 (Vodien)',          'Vodien', true),
  (4,  'Business 40 (GCE)',       'GCE',    true),
  (5,  'Business 40 Plus (GCE)',  'GCE',    true),
  (6,  'ISV40 (Vodien)',          'Vodien', true),
  (7,  'Not Available',           null,     false),
  (8,  'BizValue (Vodien)',       'Vodien', true),
  (10, 'Business 80 (GCE)',       'GCE',    true),
  (11, 'Business 120 (GCE)',      'GCE',    true),
  (12, 'Others - VPS Etc.',       null,     true),
  (13, 'No Hosting Records',      null,     false),
  (15, 'Shopify Hosting',         'Shopify', true);

alter table hosting_types enable row level security;

create policy "hosting_types readable by authenticated"
  on hosting_types for select to authenticated using (true);

comment on table hosting_types is
  'Labels for maintenance_plans.hosting_type_raw, read from Laravel''s maintenance portal by Rupash on 2026-08-15 (the mapping exists only in PHP, not in the database). Values 9 and 14 are unused in live data. No FK on purpose: not synced from Laravel, so an unexpected new value must not break the sync — sync-verify catches it instead.';
