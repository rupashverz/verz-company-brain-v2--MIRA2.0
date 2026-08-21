-- 0091 — fix a mis-ranking in 0090, found by reading its own output.
--
-- 0090 put a site in the `contract_value` tier when a contract value EXISTED.
-- Checked against the live view: 709 of those 758 rows have a value of ZERO.
-- Only 49 have a real one.
--
-- So 709 sites were ranked above the "nothing to distinguish it" tier on the
-- strength of a number that says nothing. "This client pays zero" is not a
-- reason to watch a site, and a ranked list whose third tier is 93% noise is a
-- list whose ranking nobody trusts after the first page.
--
-- The fix is one clause. The reason it was worth chasing is that the view
-- LOOKED right: 1,401 candidates, four tiers, sensible names, and the top of
-- the list was genuinely the sites that keep falling over. The defect only
-- showed on reading the column VALUES rather than the row counts — the same
-- shape as the duplicate-insert test that "passed" because a different
-- constraint refused it first.
--
-- `create or replace` in a NEW migration rather than editing 0090: that one has
-- already run and the CLI keys on the filename, so an edited 0090 would leave
-- the file and the database saying different things. That is the failure mode
-- that made two `0059`s dangerous.

create or replace view v_watchlist_candidates with (security_invoker = true) as
with live_sites as (
  select
    sl.website_id,
    count(*)           as service_lines,
    min(sl.expires_at) as next_expiry
  from service_lines sl
  where sl.source_deleted_at is null
    and sl.expires_at >= (now() at time zone 'Asia/Singapore')::date
    and sl.website_id is not null
  group by sl.website_id
),
value as (
  select mp.website_id, sum(mp.contract_value) as contract_value
  from maintenance_plans mp
  where mp.source_deleted_at is null
    and mp.contract_value is not null
    and mp.website_id is not null
  group by mp.website_id
  -- A summed value of zero is not a value. 709 of 758 sites landed in the
  -- contract tier on the strength of one.
  having sum(mp.contract_value) > 0
)
select
  w.id                           as website_id,
  w.domain,
  c.id                           as client_id,
  c.name                         as client_name,
  ls.service_lines,
  ls.next_expiry,
  v.contract_value,
  coalesce(u.down_alerts, 0)     as down_alerts,
  coalesce(u.down_alerts_90d, 0) as down_alerts_90d,
  u.last_down_at,
  case
    when coalesce(u.down_alerts_90d, 0) > 0 then 'failed_recently'
    when coalesce(u.down_alerts, 0)     > 0 then 'failed_before'
    when v.contract_value is not null       then 'contract_value'
    else 'has_live_services'
  end                            as rank_reason,
  case
    when coalesce(u.down_alerts_90d, 0) > 0 then 1
    when coalesce(u.down_alerts, 0)     > 0 then 2
    when v.contract_value is not null       then 3
    else 4
  end                            as rank_tier
from live_sites ls
join websites w              on w.id = ls.website_id
left join clients c          on c.id = w.client_id
left join value v            on v.website_id = w.id
left join v_uptime_signal u  on u.website_id = w.id
where w.domain is not null
  and not exists (
    select 1 from site_watchlist sw
    where sw.active
      and split_part(sw.domain, '/', 1) = w.domain
  );

comment on view v_watchlist_candidates is
  '16.0.6. Sites worth ADDING to site_watchlist, ranked, reason named. Suggests only - Rupash adds rows, nothing auto-enrols, because on 2026-08-18 he chose depth on a named list over breadth on everything. Ranked on RECENT FAILURE not contract value: 41 of 1,401 candidates actually went down in the last 90 days. The contract tier requires a value ABOVE ZERO (0091) - 709 sites had a summed value of exactly zero and were ranked on it. In the bottom tier, next_expiry is the useful sub-order.';
