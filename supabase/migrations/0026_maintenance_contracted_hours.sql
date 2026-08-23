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
-- THE REMAINING ~36% ARE NOT DRIFT. THEY ARE EMPTY.
--
-- **CORRECTED 2026-08-24, roadmap 16.0.8.6.** This paragraph used to read:
-- "The remaining ~36% that do not reconcile are Laravel's own drift — the four
-- columns are independently editable running totals, not a computed
-- relationship". That is what sent the whole 16.0.8 investigation hunting a
-- sync fault in data that is simply absent, and it is the more expensive kind
-- of wrong: it describes a system that is working as one that is broken, so
-- the search goes to the wrong place and finds nothing.
--
-- Re-measured over all 4,544 plans, paginated with .range() and checking
-- `error` on every page rather than trusting a capped .select():
--
--   contracted rows (man_hours > 0)               3,220
--     used + bal = man_hours                      2,063   64.1%
--     does NOT reconcile                          1,157   35.9%
--       of those, used = 0 AND bal = 0            1,154   99.7% of the gap
--       genuine drift, used > 0 and bal = 0           3    0.3% of the gap
--
-- **The two denominators are both worth stating, because quoting one figure
-- against the other is its own defect** (roadmap 16.A.7): those 3 rows are
-- 0.3% of the non-reconciling gap and 0.09% of all contracted rows. They are
-- Fixwerks/Shoppewerks (24.5 contracted, 0.5 used, 0 bal), Ledgen (22/3/0) and
-- Love for Craft (18/7/0) — three records, nameable, not a class of fault.
--
-- So `used + bal = man_hours` is an **emptiness detector, not an integrity
-- check**, and "2,063 of 3,220 reconcile" should be read as "1,154 records
-- hold no hours data at all".
--
-- The counts higher up this header were taken at 4,537 rows and said 2,060 of
-- 3,216; the table has since grown by 7. They are left as written — the
-- conclusion they support, that man_hours is the allowance, is unchanged and
-- still correct. Only the reading of the residual was wrong.
--
-- What that means downstream: bal_man_hours is still what the team maintains
-- and what a client conversation should quote, and this view still reports
-- what is stored rather than recalculating it. But on 1,154 contracted plans
-- that balance is zero because nothing was ever logged, NOT because the
-- allowance is spent, and `lib/brain/hours-tracking.ts` is what stops that
-- zero being described to a reader as a full allowance (16.0.8.5).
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
