-- 0090 — ROADMAP 16.0.6. A ranked candidate list for the site watchlist.
--
-- WHAT THIS IS NOT. It is not an auto-enrolment. The item this replaces
-- proposed deriving a watchlist of ~2,900 domains, which reversed a decision
-- Rupash had already made on 2026-08-18: "we don't really need site health to
-- run every website and should only do those websites that I will give the
-- list from backend". The sweep that preceded the curated list produced 520
-- findings nobody worked through, 376 of them the same kind.
--
-- So this view SUGGESTS, ranked, with a reason. He adds rows. Nothing enrols
-- itself.
--
-- THE RANKING, AND WHY IT IS NOT CONTRACT VALUE. 1,402 websites carry a live
-- service line and 809 of them have a contract value, which sounds like the
-- obvious rank until you notice that 41 of them ACTUALLY WENT DOWN in the last
-- 90 days. A site that has failed recently is a better reason to watch it than
-- a site that is merely expensive, and the 0089 uptime signal is what makes
-- that knowable. Four tiers, most actionable first:
--
--   1  failed_recently    a down-alert inside 90 days
--   2  failed_before      it has failed, but not lately
--   3  contract_value     no monitor history; rank on what the client pays
--   4  has_live_services  nothing to distinguish it but a live service line
--
-- Tier 2 is separate from 3 rather than collapsed into it because "has failed
-- before" is still evidence about the site, while no monitor history at all is
-- not evidence of health — it may simply never have been watched. Same
-- distinction 16.0.7.5 draws by omitting the uptime block rather than showing
-- zeroes.
--
-- ALREADY-WATCHED DOMAINS ARE EXCLUDED, NOT GREYED. A suggestion list that
-- shows things you have already done is a list you stop reading.
--
-- The join cuts at the first slash: `site_watchlist` holds
-- `wp.verzinc.com/live_beacons`, a host with a path, while `websites.domain`
-- is the canonical host. Comparing them raw would suggest a site already being
-- watched.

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
  '16.0.6. Sites worth ADDING to site_watchlist, ranked, with the reason named. Suggests only - Rupash adds rows and nothing auto-enrols, because on 2026-08-18 he chose depth on a named list over breadth on everything. Ranked on RECENT FAILURE rather than contract value: 1,402 sites carry a live service line and 41 actually went down in the last 90 days, which is the better reason to watch one. Already-watched domains are excluded rather than greyed; the join cuts at the first slash because site_watchlist holds paths and websites.domain does not.';
