-- Verz Company Brain — 0026: the contracted allowance is man_hours, not
-- total_man_hours
--
-- Surfaced by rendering the morning digest against real data, where the
-- man-hours read as nonsense:
--
--   AITREAT — ends 2026-08-11 — 5/0h left
--
-- Five hours left out of a total of zero. The sync is not at fault; it
-- copies Laravel faithfully (Laravel row 4087: man_hours 5, total_man_hours
-- 0, used 0, bal 5, identical in both systems). The view was reading the
-- wrong column as "the total".
--
-- WHICH COLUMN ACTUALLY MEANS WHAT, established from the source data rather
-- than from the column names:
--
--   man_hours        populated on 3,216 of 4,537 rows   <- the allowance
--   total_man_hours  populated on    75 of 4,537 rows   <- effectively unused
--   bal_man_hours    populated on 1,884 rows
--
-- The arithmetic settles it. used + bal reconciles to man_hours on 2,060 of
-- the 3,216 rows that have one (Laravel row 86: 96 contracted, 81.5 used,
-- 14.5 left). Against total_man_hours it reconciles on 32 rows in total.
-- Where both columns are populated they usually agree, so total_man_hours
-- looks like a later addition that was never backfilled.
--
-- The remaining ~36% that do not reconcile are Laravel's own drift — the
-- four columns are independently editable running totals, not a computed
-- relationship — so this view reports what is stored and does not
-- recalculate. bal_man_hours is what the team maintains and what a client
-- conversation should quote.
--
-- total_man_hours is dropped from the view rather than renamed. Presenting a
-- column that is empty on 98% of rows next to one that is populated invites
-- exactly the reading that produced "5/0h left"; it remains on the table for
-- anyone who needs it.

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
  mp.man_hours                            as contracted_man_hours,
  mp.used_man_hours,
  mp.bal_man_hours,
  mp.contact_name,
  mp.contact_email,
  mp.contact_phone,
  pt.title                                as project_type,
  ht.title                                as hosting_type,
  ht.is_verz_hosting                      as hosted_by_verz,
  mp.maintenance_value,
  mp.remarks
from maintenance_plans mp
left join clients c        on c.id = mp.client_id
left join websites w       on w.id = mp.website_id
left join project_types pt on pt.id = mp.project_type_raw
left join hosting_types ht on ht.id = mp.hosting_type_raw
where mp.end_date is not null;

comment on view v_maintenance_expiry is
  'One row per maintenance contract period with the client, platform, hosting plan and man-hours, where "today" is Singapore''s date. contracted_man_hours is Laravel''s man_hours — the contracted allowance; total_man_hours is deliberately NOT exposed, being populated on only 75 of 4,537 rows and having caused balances to be reported against a total of zero. end_date in the past is normal and expected — Laravel keeps every renewal year as its own row, and that history must never be collapsed.';
