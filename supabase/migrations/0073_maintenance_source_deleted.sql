-- Verz Company Brain — 0073: a maintenance record deleted in Laravel stops
-- being a live contract. Rule S7, second source.
--
-- 0067 did this for the Lark Base. The Laravel sync has the same hole and it is
-- worse placed: `maintenance_plans` is what decides whether a client counts as
-- MAINTAINED, so a contract deleted in the portal keeps its client at the top
-- of the "live work first" ordering and green-badged in the console, forever.
--
-- WHY THIS IS SIMPLER THAN 0067, AND WHERE IT IS NOT.
--
-- Lark is fetched page by page, so a record missing from the fetch might have
-- been deleted, or its page came back short, or the offsets shifted — which is
-- why 0067 confirms every candidate with a per-record `+record-get` before
-- writing a tombstone. Laravel is one statement, `SELECT * FROM maintenances
-- ORDER BY id`, so the returned set IS the table and absence needs no second
-- opinion.
--
-- What still needs guarding is the fetch itself: a `--limit` run, or a query
-- that failed halfway, would present a partial set as complete and tombstone
-- everything outside it. Those guards live in sync-laravel.mjs, and they are
-- the whole safety story here.
--
-- NOTHING IS DELETED. CP0: history is never collapsed. A contract that ran for
-- three years and was then removed from the portal is still the reason a client
-- has 300 tickets, and dropping the row would make that history unexplainable.

alter table maintenance_plans
  add column if not exists source_deleted_at timestamptz;

comment on column maintenance_plans.source_deleted_at is
  'Set when the row''s laravel_maintenance_id was absent from a full Laravel '
  'fetch, i.e. the record was deleted in the maintenance portal. Never hard '
  'deleted (CP0). Cleared automatically if the record reappears. Rows with no '
  'laravel_maintenance_id (the seed fixture) are never candidates.';

create index if not exists idx_maintenance_plans_source_deleted
  on maintenance_plans (source_deleted_at)
  where source_deleted_at is not null;

-- ---------------------------------------------------------------------------
-- THE READ PATHS ARE THE DANGEROUS HALF OF A SOFT DELETE, NOT THE COLUMN.
-- ---------------------------------------------------------------------------
-- 0062's lesson, restated by 0067: adding the column changes nothing on its own.
-- Every view that counts a contract has to stop counting the dead ones, or the
-- flag is decoration and the console keeps saying "maintained".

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
-- The one line this migration exists for. A contract deleted in the portal is
-- not something to chase a renewal on.
where mp.source_deleted_at is null;

comment on view v_maintenance_expiry is
  'Maintenance contracts with days_until_end, contracted/used/remaining hours '
  'and credit_type. EXCLUDES contracts deleted in the Laravel portal (0073) — '
  'the same rule v_service_expiry applies to Lark-deleted lines (0067).';

-- ---------------------------------------------------------------------------
-- And the two rollups, so "maintained" means a contract that still exists.
-- ---------------------------------------------------------------------------

drop view if exists v_website_status;

create view v_website_status as
with today as (
  select (now() at time zone 'Asia/Singapore')::date as d
),
plan_state as (
  select
    website_id,
    max(end_date) filter (where end_date is not null)                    as latest_plan_end,
    min(end_date) filter (where end_date >= (select d from today))       as next_plan_end,
    bool_or(end_date >= (select d from today))                           as has_live_plan,
    count(*)                                                             as plan_count
  from maintenance_plans
  where website_id is not null
    and source_deleted_at is null
  group by website_id
),
line_state as (
  select
    website_id,
    max(expires_at) filter (where expires_at is not null)                as latest_line_expiry,
    min(expires_at) filter (where expires_at >= (select d from today))   as next_line_expiry,
    bool_or(expires_at >= (select d from today))                         as has_live_line,
    count(*) filter (where line_type = 'hosting')                        as hosting_lines,
    count(*) filter (where line_type = 'ssl')                            as ssl_lines,
    count(*) filter (where line_type = 'domain')                         as domain_lines,
    count(*) filter (where line_type = 'cdn')                            as cdn_lines
  from service_lines
  where website_id is not null
    and source_deleted_at is null
  group by website_id
)
select
  w.id                                    as website_id,
  w.client_id,
  w.domain,
  w.primary_url,
  coalesce(ps.plan_count, 0)              as maintenance_plans,
  coalesce(ls.hosting_lines, 0)           as hosting_lines,
  coalesce(ls.ssl_lines, 0)               as ssl_lines,
  coalesce(ls.domain_lines, 0)            as domain_lines,
  coalesce(ls.cdn_lines, 0)               as cdn_lines,
  ps.latest_plan_end,
  ls.latest_line_expiry,
  least(ps.next_plan_end, ls.next_line_expiry)                           as next_expiry,
  (least(ps.next_plan_end, ls.next_line_expiry) - (select d from today)) as days_until_expiry,
  case
    when coalesce(ps.has_live_plan, false) then 'maintained'
    when coalesce(ls.has_live_line, false) then 'infrastructure'
    when ps.plan_count > 0 or ls.hosting_lines + ls.ssl_lines + ls.domain_lines + ls.cdn_lines > 0 then 'lapsed'
    else 'no_dated_records'
  end                                     as site_status,
  case
    when least(ps.next_plan_end, ls.next_line_expiry) is not null then 0
    when ps.plan_count > 0 or ls.hosting_lines + ls.ssl_lines + ls.domain_lines + ls.cdn_lines > 0 then 2
    else 1
  end                                     as expiry_rank
from websites w
left join plan_state ps on ps.website_id = w.id
left join line_state ls on ls.website_id = w.id;

comment on view v_website_status is
  'One row per website: status, and what expires NEXT. Excludes records deleted '
  'at source on BOTH sides — Lark lines (0067) and Laravel contracts (0073).';

drop view if exists v_client_rollup;

create view v_client_rollup as
with today as (
  select (now() at time zone 'Asia/Singapore')::date as d
),
site_counts as (
  select client_id, count(*) as websites from websites where client_id is not null group by client_id
),
plan_counts as (
  select
    client_id,
    count(*)                                                             as maintenance_plans,
    bool_or(end_date >= (select d from today))                           as has_live_plan,
    max(end_date)                                                        as latest_plan_end,
    min(end_date) filter (where end_date >= (select d from today))       as next_plan_end
  from maintenance_plans
  where client_id is not null
    and source_deleted_at is null
  group by client_id
),
line_counts as (
  select
    client_id,
    count(*)                                                             as service_lines,
    bool_or(expires_at >= (select d from today))                         as has_live_line,
    max(expires_at)                                                      as latest_line_expiry,
    min(expires_at) filter (where expires_at >= (select d from today))   as next_line_expiry
  from service_lines where client_id is not null and source_deleted_at is null group by client_id
),
ticket_counts as (
  select client_id, count(*) as tickets from tickets where client_id is not null group by client_id
),
child_counts as (
  select parent_account_id as client_id, count(*) as group_children
  from clients where parent_account_id is not null group by parent_account_id
)
select
  c.id                                     as client_id,
  c.name,
  c.status,
  c.parent_account_id,
  coalesce(sc.websites, 0)                 as websites,
  coalesce(pc.maintenance_plans, 0)        as maintenance_plans,
  coalesce(lc.service_lines, 0)            as service_lines,
  coalesce(tc.tickets, 0)                  as tickets,
  coalesce(cc.group_children, 0)           as group_children,
  (c.parent_account_id is not null or coalesce(cc.group_children, 0) > 0) as in_group,
  pc.latest_plan_end,
  lc.latest_line_expiry,
  least(pc.next_plan_end, lc.next_line_expiry)                           as next_expiry,
  (least(pc.next_plan_end, lc.next_line_expiry) - (select d from today)) as days_until_expiry,
  case
    when coalesce(pc.has_live_plan, false) then 'maintained'
    when coalesce(lc.has_live_line, false) then 'infrastructure'
    when coalesce(pc.maintenance_plans, 0) + coalesce(lc.service_lines, 0) > 0 then 'lapsed'
    else 'no_dated_records'
  end                                      as lifecycle,
  case
    when coalesce(pc.has_live_plan, false) then 0
    when coalesce(lc.has_live_line, false) then 1
    when coalesce(pc.maintenance_plans, 0) + coalesce(lc.service_lines, 0) > 0 then 3
    else 2
  end                                      as lifecycle_rank
from clients c
left join site_counts   sc on sc.client_id = c.id
left join plan_counts   pc on pc.client_id = c.id
left join line_counts   lc on lc.client_id = c.id
left join ticket_counts tc on tc.client_id = c.id
left join child_counts  cc on cc.client_id = c.id;

comment on view v_client_rollup is
  'One row per client with counts, lifecycle and next expiry. Excludes records '
  'deleted at source on both sides (0067 Lark lines, 0073 Laravel contracts), so '
  'a client whose only contract was removed from the portal stops reading as '
  'maintained.';
