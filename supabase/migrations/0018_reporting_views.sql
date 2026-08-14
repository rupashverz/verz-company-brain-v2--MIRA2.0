-- Verz Company Brain — 0018: reporting views for cross-client questions
--
-- WHY
--
-- Live testing exposed a real gap: asked "which renewals expire in the next
-- 30 days?", the deployed reasoner correctly refused, because every tool it
-- had worked on ONE client at a time. All the data was there — 178 active
-- renewals expire within 30 days — but nothing could reach across clients.
-- That is the single most valuable question this dataset supports, and it
-- was unanswerable.
--
-- These views are the join once, so the tools stay simple filtered selects
-- and PostgREST does the filtering and ordering. Defining them here rather
-- than assembling the same joins in TypeScript also means the renewal
-- definition lives in exactly one place — the lesson from canonical_domain,
-- where a second copy of one rule needed a dedicated parity test.
--
-- SECURITY: both views are created with security_invoker so they respect the
-- RLS of the caller rather than the definer. The API layer uses the service
-- role, but a view that silently bypassed RLS for a future authenticated
-- client would be a quiet hole.

-- ---------------------------------------------------------------------------
-- Renewals: domain / hosting / SSL / CDN lines with everything a human needs
-- to act, including WHAT HAS ALREADY BEEN CHASED. Lark's reminder trail is
-- the reason that matters: a sweep that ignores it will chase renewals the
-- team already chased, which is exactly the collision the programme plan
-- warns about (two reminder systems already exist).
-- ---------------------------------------------------------------------------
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
  (sl.expires_at - current_date)           as days_until_expiry,
  sl.status,
  sl.renew_note,
  sl.price,
  sl.currency,
  sl.years_purchased,
  -- The reminder trail, lifted out of the details blob so it can be filtered.
  (sl.details ->> 'Owner')                 as owner_raw,
  (sl.details ->> '1st Remind')            as first_reminded_at,
  (sl.details ->> '2nd Remind')            as second_reminded_at,
  (sl.details ->> '3rd Reminder')          as third_reminded_at,
  (sl.details ->> 'Final Reminder')        as final_reminded_at,
  ((sl.details ->> 'R1 Done')  = 'true')   as r1_done,
  ((sl.details ->> 'R2 Done')  = 'true')   as r2_done,
  ((sl.details ->> 'R3 Done')  = 'true')   as r3_done,
  ((sl.details ->> 'Final Done') = 'true') as final_done
from service_lines sl
left join clients c  on c.id = sl.client_id
left join websites w on w.id = sl.website_id
where sl.expires_at is not null;

comment on view v_service_expiry is
  'One row per dated domain/hosting/SSL/CDN line with client name, domain, days_until_expiry and the Lark reminder trail. Built for cross-client renewal questions. Never chase a renewal without checking r1/r2/r3/final_done — two reminder systems already exist and this must not become a third.';

-- ---------------------------------------------------------------------------
-- Maintenance contracts: the commercial side. Man-hours matter as much as
-- the end date — a plan with hours exhausted is an upsell conversation, and
-- a plan with hours untouched near renewal is a churn risk.
-- ---------------------------------------------------------------------------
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
  (mp.end_date - current_date)            as days_until_end,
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
  'One row per maintenance contract period with the client, platform, hosting plan and man-hours. end_date in the past is normal and expected — Laravel keeps every renewal year as its own row, and that history must never be collapsed.';

-- ---------------------------------------------------------------------------
-- Portfolio counts. Returns long-form rows (bucket, label, n) so one function
-- answers "how many clients on each hosting plan / platform / plan type",
-- rather than three near-identical endpoints.
-- ---------------------------------------------------------------------------
create or replace function portfolio_summary(dimension text)
returns table (bucket text, label text, n bigint)
language sql
stable
as $$
  select 'hosting_type'::text, coalesce(ht.title, 'Unknown'), count(*)
  from maintenance_plans mp left join hosting_types ht on ht.id = mp.hosting_type_raw
  where dimension = 'hosting_type' group by 2
  union all
  select 'project_type', coalesce(pt.title, 'Unknown'), count(*)
  from maintenance_plans mp left join project_types pt on pt.id = mp.project_type_raw
  where dimension = 'project_type' group by 2
  union all
  select 'plan_type', coalesce(mp.plan_type, 'Unknown'), count(*)
  from maintenance_plans mp
  where dimension = 'plan_type' group by 2
  union all
  select 'line_type', sl.line_type, count(*)
  from service_lines sl
  where dimension = 'line_type' group by 2
  union all
  select 'renewal_status', coalesce(nullif(sl.status, ''), 'No date'), count(*)
  from service_lines sl
  where dimension = 'renewal_status' group by 2
  order by 3 desc;
$$;

comment on function portfolio_summary(text) is
  'Counts across the portfolio for one dimension: hosting_type, project_type, plan_type, line_type or renewal_status.';
