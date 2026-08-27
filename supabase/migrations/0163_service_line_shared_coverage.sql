-- Verz Company Brain — 0163: a shared service line is covered by every
-- domain it names, not just the one website_id happens to point at.
--
-- REPORTED LIVE 2026-08-27. Rupash asked MIRA "is this website
-- https://www.tipex.com.sg/ hosted by us?" and was told no — no active
-- hosting line, status lapsed. The real record: an active GCE hosting plan
-- ("Business 40"), start 2023-03-08, EXPIRES 2027-03-10, `renew_note`
-- "Renewed". Its `remarks` field says outright what happened:
-- "1 hosting : 4 web [www.topseller.com.sg , fortunefood.com.sg ,
-- www.tipex.com.sg , psccorporation.com]" — one real purchase, deliberately
-- shared across four sites belonging to what are, per parent_company_name
-- "Hanwell", related but SEPARATE client records (PSC Corporation,
-- Fortune Food, Tipex) — the identical corporate-group shape CLAUDE.md's
-- own merge-rules already name as CP7 ("PSC Corporation" / "Hanwell" /
-- topseller.com.sg), now surfacing as a wrong ANSWER rather than a wrong
-- MERGE. `service_lines.website_id`/`client_id` can only point at ONE
-- covered site (topseller.com.sg, under Hanwell) — tipex.com.sg's own,
-- correctly-linked website row has zero directly-attached lines, and
-- website_360/v_website_status reported exactly that: a true statement
-- about one foreign key, and a wrong answer about actual coverage.
--
-- MEASURED, NOT ASSUMED RARE. Of 2,905 live service_lines rows carrying a
-- domain, exactly ONE has more than one comma-separated value in
-- domain_linked (3 "extra" domain references beyond the first, all on this
-- one row). sync-verify's own checks stayed green throughout — this is not
-- a sync defect on the scale of the earlier bundle-split contact/service-
-- line bugs, it is one real, deliberately-shared purchase the schema has
-- never had room to represent with a single website_id/client_id pair.
--
-- THE FIX IS COVERAGE, RESOLVED ON READ, NOT A SCHEMA CHANGE FOR ONE ROW.
-- v_service_line_coverage expands each service_line into every website it
-- actually covers: its own website_id (unchanged, the overwhelming
-- majority of rows), PLUS any other real website whose canonical_domain()
-- (0012) matches one of domain_linked's comma-separated values.
-- canonical_domain() already cuts a value at its first comma — built for
-- exactly this shape, per that function's own cut-at-bad-character regex —
-- which is WHY only the first-listed domain (topseller.com.sg) ever got
-- linked in the first place: nothing had split the rest out before
-- normalising them individually. Splitting first, then normalising each
-- fragment through the SAME function every other domain in this system is
-- read through, is the whole fix — no second normalisation rule to keep in
-- step with the first (0012's own stated reason for being one function).
--
-- client_id is read from websites.client_id, never service_lines.client_id
-- directly — "a line follows its own website's owner" is already this
-- codebase's stated invariant for exactly this reason (CLAUDE.md, "A
-- ONE-OFF DATA FIX THE SYNC WILL UNDO IS NOT A FIX"), and it is exactly as
-- true for a shared line's OTHER covered websites as it is for its own.
--
-- v_website_status and v_client_rollup both now read line coverage from
-- this one view instead of each re-deriving its own join against
-- service_lines directly — the same "the filter lives in the view, not in
-- each caller" rule v_service_expiry already established (0067), applied
-- here so the two views cannot go back to disagreeing the way this
-- incident's own two-questions-two-answers shape would otherwise recreate:
-- fixing website_360 alone would have made client_360 for "Tipex" the
-- CLIENT still say no coverage, a fresh version of the exact bug this
-- migration exists to close.

create or replace view v_service_line_coverage as
select sl.id as line_id, sl.website_id, w.client_id
from service_lines sl
join websites w on w.id = sl.website_id
where sl.website_id is not null
  and sl.source_deleted_at is null

union

select sl.id as line_id, w.id as website_id, w.client_id
from service_lines sl
cross join lateral unnest(
  string_to_array(coalesce(sl.domain_linked, ''), ',')
) as raw_fragment
join websites w on w.domain = canonical_domain(raw_fragment)
where sl.source_deleted_at is null
  and sl.domain_linked is not null
  and position(',' in sl.domain_linked) > 0
  and (sl.website_id is null or w.id <> sl.website_id);

comment on view v_service_line_coverage is
  'One row per (service_line, website it actually covers). Almost always '
  'identical to service_lines.website_id; a rare shared purchase '
  '(domain_linked holding several comma-separated domains, measured '
  '2026-08-27: 1 of 2,905 live rows) covers more than one website, and this '
  'is where that gets resolved once rather than in every caller separately.';

-- v_website_status, redefined to read coverage from the view above instead
-- of joining service_lines.website_id directly. Every other CTE, join and
-- output column is byte-for-byte unchanged from 0073.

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
  join service_lines sl on sl.id = cov.line_id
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
  'Line coverage resolved via v_service_line_coverage (0163), not '
  'service_lines.website_id directly, so a shared multi-domain line is seen '
  'from every website it actually covers.';

-- v_client_rollup, same treatment: line_counts now rolls up coverage
-- (each covered website's OWN client_id) rather than trusting
-- service_lines.client_id, so a client-level answer agrees with the
-- website-level one above instead of independently re-deriving a join that
-- would otherwise still miss a shared line's other covered clients.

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
  join service_lines sl on sl.id = cov.line_id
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
  'maintained. Line coverage resolved via v_service_line_coverage (0163).';

-- Verification — run at apply time against whatever this database actually
-- holds, not trusted from the migration's own intent (CLAUDE.md: "verified
-- by running it, not by reading the migration file's intent").

do $$
declare
  direct_count bigint;
  coverage_row_count_for_direct bigint;
  tipex_hosting_lines int;
  tipex_domain text := 'tipex.com.sg';
begin
  -- Structural invariant: every service_line with a real website_id and no
  -- comma in domain_linked contributes EXACTLY one coverage row (its own).
  -- This does not depend on today's specific data staying the same shape.
  select count(*) into direct_count
  from service_lines
  where website_id is not null and source_deleted_at is null;

  select count(*) into coverage_row_count_for_direct
  from v_service_line_coverage cov
  join service_lines sl on sl.id = cov.line_id
  where sl.website_id is not null
    and sl.source_deleted_at is null
    and (sl.domain_linked is null or position(',' in sl.domain_linked) = 0);

  if coverage_row_count_for_direct <> (
    select count(*) from service_lines
    where website_id is not null and source_deleted_at is null
      and (domain_linked is null or position(',' in domain_linked) = 0)
  ) then
    raise exception '0163: a single-domain (or domain-less) service_line did not carry through to v_service_line_coverage exactly once.';
  end if;

  -- The actual, real-data case this migration exists to fix. If it is ever
  -- rotated out (the line expires, the record is corrected upstream), this
  -- assertion simply has nothing to check — it does not fail on absence.
  if exists (select 1 from websites where domain = tipex_domain) then
    select coalesce(hosting_lines, 0) into tipex_hosting_lines
    from v_website_status
    where domain = tipex_domain;

    if tipex_hosting_lines < 1 then
      raise exception '0163: tipex.com.sg still reports 0 hosting_lines — the shared-coverage fix did not take effect for the incident it was written for.';
    end if;

    raise notice '0163: tipex.com.sg now reports % hosting line(s) via shared coverage.', tipex_hosting_lines;
  end if;
end $$;
