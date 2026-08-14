-- Verz Company Brain — 0028: paid vs free service credits
--
-- Rupash, 2026-08-15: "man-hours in our case are service credits only ...
-- there are some entries which are maintenance type (packages like Basic,
-- Optimize etc) and they have hours inside and some are purely type as
-- Service Credits. Those hours found in types as service credits are
-- basically PAID Service Credits and those hours found within the maintenance
-- package are FREE Service Credits."
--
-- Two things follow, and the second is the one worth encoding.
--
-- FIRST: man-hours ARE service credits. They are the same quantity under two
-- names, and this repo previously said the opposite — a note claiming Verz has
-- no service-credit concept because `service_credits` was dropped from the
-- schema in 0001. The TABLE was redundant; the CONCEPT was never absent, it
-- lives in the four man-hours columns on the maintenance record. A future
-- reader should not repeat that inference.
--
-- SECOND: the same number means different things depending on what bought it.
--
--   hours on a PACKAGE           -> FREE credits, included in the plan
--   hours on a Service Credits   -> PAID credits, purchased separately
--   type
--
-- That distinction is commercial, not cosmetic. "This client has 12 hours
-- left" invites completely different conversations depending on whether those
-- hours were bought or came bundled — one is a balance being drawn down, the
-- other is an upsell that already happened.
--
-- Confirmed against the real data before encoding it:
--
--   PAID  (types 12, 18)   770 rows | 99% carry hours | 15,111h contracted
--   FREE  (all packages) 3,768 rows | 65% carry hours | 54,855h contracted
--
-- 99% of Service Credits rows carrying hours is exactly what a type that
-- exists to hold purchased hours should look like. The 65% on packages is the
-- non-hours types living there too — SEO, SEM, SMM, Annual Renewal Warranty.
--
-- WHY A GENERATED COLUMN AND NOT A FLAG SOMEONE SETS
--
-- `maintenance_types` is UPSERTED from Laravel on every sync, so a
-- hand-maintained boolean is something that can silently disagree with the
-- title next to it. Deriving it from the title cannot: the sync keeps `title`
-- current, and the classification follows. It also means a new
-- "Extra Service Credits" type added in Laravel is classified correctly with
-- no code change here — which is the failure mode that matters, since nobody
-- would think to come back and edit a list.
--
-- Both known types match: "Service Credits (SC)" and
-- "Custom Service Credits (CSC)". No package title contains the phrase.

alter table maintenance_types
  add column if not exists is_paid_service_credit boolean
  generated always as (lower(title) like '%service credit%') stored;

comment on column maintenance_types.is_paid_service_credit is
  'True when this type IS a service-credit purchase (ids 12, 18) rather than a maintenance package. Hours on such a record are PAID credits the client bought; hours on a package are FREE credits included in it. Generated from title so it cannot drift from the Laravel-synced value, and so a new service-credit type is classified without a code change.';

-- Surface it where the hours are already surfaced, so no caller has to
-- rediscover the rule.
drop view if exists v_maintenance_expiry;

create view v_maintenance_expiry with (security_invoker = true) as
select
  mp.id,
  mp.client_id,
  c.name                                  as client_name,
  mp.project_name,
  coalesce(w.domain, mp.project_url)      as domain,
  mp.plan_type,
  mp.start_date,
  mp.end_date,
  (mp.end_date - (now() at time zone 'Asia/Singapore')::date) as days_until_end,
  -- man_hours, NOT total_man_hours — see 0026.
  mp.man_hours                            as contracted_man_hours,
  mp.used_man_hours,
  mp.bal_man_hours,
  -- 'paid' when the client bought the hours outright, 'free' when they came
  -- with a package. Null only when the record has no resolvable type.
  case
    when mt.id is null then null
    when mt.is_paid_service_credit then 'paid'
    else 'free'
  end                                     as credit_type,
  mp.contact_name,
  mp.contact_email,
  mp.contact_phone,
  pt.title                                as project_type,
  ht.title                                as hosting_type,
  ht.is_verz_hosting                      as hosted_by_verz,
  mp.maintenance_value,
  mp.remarks
from maintenance_plans mp
left join clients c            on c.id  = mp.client_id
left join websites w           on w.id  = mp.website_id
left join maintenance_types mt on mt.id = mp.laravel_type_id
left join project_types pt     on pt.id = mp.project_type_raw
left join hosting_types ht     on ht.id = mp.hosting_type_raw
where mp.end_date is not null;

comment on view v_maintenance_expiry is
  'One row per maintenance contract period, with "today" in Singapore. contracted_man_hours is Laravel''s man_hours (see 0026). man-hours ARE service credits: credit_type says whether they were PAID (bought as a Service Credits record) or FREE (included in a maintenance package) — the same number carries a different commercial meaning either way. end_date in the past is normal; Laravel keeps every renewal year as its own row and that history must never be collapsed.';
