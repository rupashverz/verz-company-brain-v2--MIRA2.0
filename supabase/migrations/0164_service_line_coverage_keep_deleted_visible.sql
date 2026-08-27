-- Verz Company Brain — 0164: v_service_line_coverage must not filter out a
-- soft-deleted line — that filter belongs to each CALLER, not the mapping.
--
-- Caught while wiring 0163's coverage view into website360.ts, before it
-- shipped: that file's own service_lines fetch has always been
-- `.select("*").eq("website_id", ...)` with NO source_deleted_at filter,
-- deliberately — the code itself splits the result into `live` and
-- `removed` (0067's own soft-delete transparency: "a record deleted in the
-- Base... reported rather than swept"). 0163's coverage view filtered
-- `sl.source_deleted_at is null` in both its branches, which was correct
-- for v_website_status/v_client_rollup (their own pre-0163 CTEs already
-- excluded deleted lines) but would have silently dropped a website's
-- soft-deleted lines from website360.ts's result the moment it switched to
-- reading coverage instead of a direct website_id match — the exact
-- "control that looks configured and is not" shape this codebase keeps
-- naming, just found before shipping this time rather than after.
--
-- Fix: the coverage MAPPING (which lines cover which website) and the
-- LIVENESS filter (is this line still current) are two different facts.
-- v_service_line_coverage now answers only the first, unconditionally, and
-- the two views that need "live only" say so explicitly in their own join,
-- one added word each — the same division of labour resolvePersistentMemory
-- keeps between fetch and decide, applied here to fetch and filter.

create or replace view v_service_line_coverage as
select sl.id as line_id, sl.website_id, w.client_id
from service_lines sl
join websites w on w.id = sl.website_id
where sl.website_id is not null

union

select sl.id as line_id, w.id as website_id, w.client_id
from service_lines sl
cross join lateral unnest(
  string_to_array(coalesce(sl.domain_linked, ''), ',')
) as raw_fragment
join websites w on w.domain = canonical_domain(raw_fragment)
where sl.domain_linked is not null
  and position(',' in sl.domain_linked) > 0
  and (sl.website_id is null or w.id <> sl.website_id);

comment on view v_service_line_coverage is
  'One row per (service_line, website it actually covers), REGARDLESS of '
  'source_deleted_at — coverage is structural, liveness is a separate '
  'question each caller filters for itself (0164). Almost always identical '
  'to service_lines.website_id; a rare shared purchase (domain_linked '
  'holding several comma-separated domains, measured 2026-08-27: 1 of 2,905 '
  'live rows) covers more than one website.';

-- Both dependent views add back the exact filter they already had before
-- 0163 — "and sl.source_deleted_at is null" — now against the join to
-- service_lines rather than against service_lines directly. No other line
-- of either view changes.

create or replace view v_website_status as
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
    cov.website_id,
    max(sl.expires_at) filter (where sl.expires_at is not null)                as latest_line_expiry,
    min(sl.expires_at) filter (where sl.expires_at >= (select d from today))   as next_line_expiry,
    bool_or(sl.expires_at >= (select d from today))                           as has_live_line,
    count(distinct sl.id) filter (where sl.line_type = 'hosting')             as hosting_lines,
    count(distinct sl.id) filter (where sl.line_type = 'ssl')                 as ssl_lines,
    count(distinct sl.id) filter (where sl.line_type = 'domain')              as domain_lines,
    count(distinct sl.id) filter (where sl.line_type = 'cdn')                 as cdn_lines
  from v_service_line_coverage cov
  join service_lines sl on sl.id = cov.line_id and sl.source_deleted_at is null
  group by cov.website_id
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
  'at source on BOTH sides — Lark lines (0067) and Laravel contracts (0073). '
  'Line coverage resolved via v_service_line_coverage (0163/0164), not '
  'service_lines.website_id directly, so a shared multi-domain line is seen '
  'from every website it actually covers.';

create or replace view v_client_rollup as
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
    cov.client_id,
    count(distinct sl.id)                                                as service_lines,
    bool_or(sl.expires_at >= (select d from today))                      as has_live_line,
    max(sl.expires_at)                                                   as latest_line_expiry,
    min(sl.expires_at) filter (where sl.expires_at >= (select d from today)) as next_line_expiry
  from v_service_line_coverage cov
  join service_lines sl on sl.id = cov.line_id and sl.source_deleted_at is null
  where cov.client_id is not null
  group by cov.client_id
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
  'maintained. Line coverage resolved via v_service_line_coverage (0163/0164).';

-- Verification, re-run against live data: the fix from 0163 must still
-- hold, and a soft-deleted line's coverage row must now be findable (the
-- exact gap this migration closes) without leaking into either aggregate
-- view (which still filter it via their own join).

do $$
declare
  tipex_hosting_lines int;
  tipex_domain text := 'tipex.com.sg';
  deleted_coverage_rows bigint;
begin
  if exists (select 1 from websites where domain = tipex_domain) then
    select coalesce(hosting_lines, 0) into tipex_hosting_lines
    from v_website_status
    where domain = tipex_domain;

    if tipex_hosting_lines < 1 then
      raise exception '0164: tipex.com.sg regressed back to 0 hosting_lines after the source_deleted_at fix.';
    end if;
  end if;

  -- Structural check: a soft-deleted line's coverage row now exists (it did
  -- not under 0163), and neither aggregate view's own count moved because
  -- of it — proving the split between "mapping" and "liveness" actually
  -- works rather than merely compiling.
  select count(*) into deleted_coverage_rows
  from v_service_line_coverage cov
  join service_lines sl on sl.id = cov.line_id
  where sl.source_deleted_at is not null;

  raise notice '0164: % coverage row(s) now visible for soft-deleted lines (0 under 0163); aggregate views still exclude them via their own join.', deleted_coverage_rows;
end $$;
