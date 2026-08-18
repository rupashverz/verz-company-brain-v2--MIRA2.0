-- Verz Company Brain — 0071: one row per client, rolled up.
--
-- The Clients list had a search box and nothing else, so "show me the lapsed
-- ones" or "which clients have no website" meant reading 3,493 rows. Rupash,
-- 2026-08-18: "we should have the top tools and filters on the listing page".
--
-- WHY A VIEW AND NOT AGGREGATES IN THE PAGE. The page cannot filter on "has a
-- live contract" without computing it, and computing it there would be a SECOND
-- definition of live sitting beside v_website_status's — the two would agree
-- until one of them was edited. It is also not expressible in PostgREST: "has
-- no website" is a NOT EXISTS over a to-many, and an embed cannot say it, so
-- the page would have to pull every website id and pass thousands back in an
-- .in() clause.
--
-- DERIVED ON READ, like v_website_status and v_service_expiry, and pinned to
-- Asia/Singapore for the same reason 0025 pinned those: current_date is the
-- session's date, Supabase's session is UTC, and for the eight hours between
-- Singapore midnight and 08:00 SGT every comparison would be a day out.
--
-- Lines deleted at source (0067) are excluded — a line that no longer exists in
-- the Lark Base must not make a client look live.
create or replace view v_client_rollup as
with today as (
  select (now() at time zone 'Asia/Singapore')::date as d
),
site_counts as (
  select client_id, count(*) as websites
  from websites
  where client_id is not null
  group by client_id
),
plan_counts as (
  select
    client_id,
    count(*)                                          as maintenance_plans,
    bool_or(end_date >= (select d from today))        as has_live_plan,
    max(end_date)                                     as latest_plan_end
  from maintenance_plans
  where client_id is not null
  group by client_id
),
line_counts as (
  select
    client_id,
    count(*)                                          as service_lines,
    bool_or(expires_at >= (select d from today))      as has_live_line,
    max(expires_at)                                   as latest_line_expiry
  from service_lines
  where client_id is not null
    and source_deleted_at is null
  group by client_id
),
ticket_counts as (
  select client_id, count(*) as tickets
  from tickets
  where client_id is not null
  group by client_id
),
child_counts as (
  select parent_account_id as client_id, count(*) as group_children
  from clients
  where parent_account_id is not null
  group by parent_account_id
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
  -- A member OR a parent. Someone filtering for "grouped" wants both halves;
  -- showing children while hiding the row they hang from would be a list that
  -- cannot explain itself.
  (c.parent_account_id is not null or coalesce(cc.group_children, 0) > 0) as in_group,
  pc.latest_plan_end,
  lc.latest_line_expiry,
  -- The same four states as v_website_status and in the same priority order, so
  -- a client and its sites can never be described by two different vocabularies.
  case
    when coalesce(pc.has_live_plan, false) then 'maintained'
    when coalesce(lc.has_live_line, false) then 'infrastructure'
    when coalesce(pc.maintenance_plans, 0) + coalesce(lc.service_lines, 0) > 0 then 'lapsed'
    else 'no_dated_records'
  end                                      as lifecycle
from clients c
left join site_counts   sc on sc.client_id = c.id
left join plan_counts   pc on pc.client_id = c.id
left join line_counts   lc on lc.client_id = c.id
left join ticket_counts tc on tc.client_id = c.id
left join child_counts  cc on cc.client_id = c.id;

comment on view v_client_rollup is
  'One row per client with its record counts and a lifecycle of maintained / '
  'infrastructure / lapsed / no_dated_records — the same vocabulary and priority '
  'order as v_website_status, so a client and its sites are never described two '
  'different ways. Derived on read (Asia/Singapore, per 0025); Lark-deleted '
  'lines (0067) excluded so a dead line cannot make a client look live.';
