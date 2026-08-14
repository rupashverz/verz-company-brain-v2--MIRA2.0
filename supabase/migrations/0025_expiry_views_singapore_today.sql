-- Verz Company Brain — 0025: "today" means today in Singapore
--
-- Found while verifying the PostgREST queries the n8n morning digest will
-- run, against live data, on 2026-08-15 SGT:
--
--   pohmeng.com   hosting   expires_at 2026-08-14   days_until_expiry 0
--
-- That line expired YESTERDAY in Singapore, and the view reported it as
-- expiring today. `current_date` resolves in the database session's
-- timezone, which on Supabase is UTC, and UTC was still on the 14th.
--
-- So for the eight hours between Singapore midnight and 08:00 SGT — which
-- includes the entire early shift, and includes the moment a morning digest
-- would most naturally be sent — every days_until number in the system was
-- one too high, and every "expires today" was actually "expired yesterday".
-- Nothing errored. It simply reported a renewal as still savable after the
-- date it lapsed.
--
-- This is the same class of defect as the Laravel one-day date error
-- (sync rule S1): a calendar date handled in the wrong timezone. That one
-- was caught by reconciling against the source; this one was invisible to
-- both reconcilers, because the stored dates were always correct — only the
-- arithmetic against "now" was wrong.
--
-- Every consumer of these views is in Singapore: staff asking the bot, the
-- morning digest, the renewal reports. None of them mean UTC when they say
-- today. Pinning the views to Asia/Singapore rather than leaving it to the
-- caller's session means a query cannot get a different answer depending on
-- where it came from, and nothing has to remember to convert.

drop view if exists v_service_expiry;

create view v_service_expiry with (security_invoker = true) as
select
  sl.id,
  sl.client_id,
  c.name                                   as client_name,
  sl.line_type,
  sl.description,
  sl.provider,
  coalesce(w.domain, sl.domain_linked, sl.domain_from_description) as domain,
  sl.start_date,
  sl.expires_at,
  -- now() is timestamptz, so "at time zone 'Asia/Singapore'" converts the
  -- instant into Singapore wall-clock time; the ::date then takes Singapore's
  -- calendar day. Not current_date, which is the session's.
  (sl.expires_at - (now() at time zone 'Asia/Singapore')::date) as days_until_expiry,
  sl.status,
  sl.renew_note,
  sl.price,
  sl.currency,
  sl.years_purchased
from service_lines sl
left join clients c  on c.id = sl.client_id
left join websites w on w.id = sl.website_id
where sl.expires_at is not null;

comment on view v_service_expiry is
  'One row per dated domain/hosting/SSL/CDN line with client name, domain and days_until_expiry, where "today" is Singapore''s date, not the database session''s. Lark''s reminder columns are not surfaced — ten were deleted at source (0019) and the remaining three are unused by the business. renew_note is the signal of where a renewal conversation stands.';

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
  mp.total_man_hours,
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
  'One row per maintenance contract period with the client, platform, hosting plan and man-hours, where "today" is Singapore''s date. end_date in the past is normal and expected — Laravel keeps every renewal year as its own row, and that history must never be collapsed.';
