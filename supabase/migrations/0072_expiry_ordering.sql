-- Verz Company Brain — 0072: order by what expires NEXT, and rank the dead last.
--
-- Rupash, 2026-08-18: "show those websites that are expiring soon orders.. like
-- days left in expirying service 1, 2, 3 so show them first.. those expired show
-- them at last." And for clients: "also order them those who has active
-- services".
--
-- 0070 and 0071 carry latest_plan_end / latest_line_expiry, which is the WRONG
-- END of the range for this. The latest date answers "when does our involvement
-- finally stop"; the question here is "what needs attention first", which is the
-- SOONEST date still in the future. On a site with hosting paid to 2027 and an
-- SSL lapsing on Friday, the latest date hides the only urgent thing.
--
-- EXPIRED IS NOT "0 DAYS LEFT". Sorting on a signed day count alone puts
-- something that lapsed 400 days ago above something lapsing tomorrow, so the
-- rank is explicit: live-and-dated first (soonest first), then undated, then
-- expired. Three buckets, because "urgent", "nothing to chase" and "already
-- gone" are three different jobs rather than one continuum.

-- CREATE OR REPLACE cannot insert a column before an existing one — Postgres
-- reads that as renaming site_status. Dropped and rebuilt instead; the whole
-- migration is one transaction, so nothing sees the view missing.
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
  -- The soonest thing still ahead of us, across BOTH contracts and service
  -- lines, because whoever is chasing renewals does not care which table it
  -- came from.
  least(ps.next_plan_end, ls.next_line_expiry)                           as next_expiry,
  (least(ps.next_plan_end, ls.next_line_expiry) - (select d from today)) as days_until_expiry,
  case
    when coalesce(ps.has_live_plan, false) then 'maintained'
    when coalesce(ls.has_live_line, false) then 'infrastructure'
    when ps.plan_count > 0 or ls.hosting_lines + ls.ssl_lines + ls.domain_lines + ls.cdn_lines > 0 then 'lapsed'
    else 'no_dated_records'
  end                                     as site_status,
  -- Sort key. ORDER BY expiry_rank, days_until_expiry puts "3 days left" above
  -- "40 days left" above undated above everything already gone.
  case
    when least(ps.next_plan_end, ls.next_line_expiry) is not null then 0
    when ps.plan_count > 0 or ls.hosting_lines + ls.ssl_lines + ls.domain_lines + ls.cdn_lines > 0 then 2
    else 1
  end                                     as expiry_rank
from websites w
left join plan_state ps on ps.website_id = w.id
left join line_state ls on ls.website_id = w.id;

comment on view v_website_status is
  'One row per website: status, and what expires NEXT (the soonest future date across contracts and service lines, not the latest). Order by expiry_rank then days_until_expiry: live-and-dated soonest-first, then undated, then already expired. Derived on read, Asia/Singapore per 0025; Lark-deleted lines (0067) excluded.';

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
  from maintenance_plans where client_id is not null group by client_id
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
  -- "Order them those who has active services": a live contract outranks live
  -- infrastructure, which outranks a client with nothing dated at all, and
  -- anything wholly lapsed goes last.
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
  'One row per client with record counts, lifecycle, and what expires NEXT. Order by lifecycle_rank then days_until_expiry for "live work first, lapsed last". THIS is the honest status: clients.status still reads active on rows with no live service at all, because the syncs set it once at creation and nothing revisits it.';
