-- Verz Company Brain — 0070: per-domain status, and a group link for the
-- companies that are deliberately several client rows.
--
-- Two things, both of which exist because a CLIENT-level answer is the wrong
-- shape for a question every source system asks per DOMAIN.

-- ---------------------------------------------------------------------------
-- 1. v_website_status — is THIS site live, and on what?
-- ---------------------------------------------------------------------------
--
-- `clients.status` is a single value per client, but a client can hold one live
-- domain and one lapsed: 178 clients hold more than one website. Rolling those
-- up to one word loses the only thing the reader wanted to know.
--
-- DERIVED, NEVER STORED. Every input is a date compared against today, so a
-- stored column would be wrong by morning, and a nightly job to refresh it
-- would be a second source of truth for "is this live". Same reasoning as
-- v_service_expiry, and the same timezone trap: `current_date` is the session's
-- date and Supabase's session is UTC, so between Singapore midnight and 08:00
-- SGT every comparison would be a day out. Pinned to Asia/Singapore explicitly,
-- exactly as 0025 pinned the two expiry views.
--
-- `source_deleted_at is null` matters: 0067 marks lines deleted in the Lark
-- Base rather than removing them, and a line that no longer exists at source
-- must not make a site look live.
create or replace view v_website_status as
with today as (
  select (now() at time zone 'Asia/Singapore')::date as d
),
plan_state as (
  select
    p.website_id,
    max(p.end_date) filter (where p.end_date is not null)            as latest_plan_end,
    bool_or(p.end_date >= (select d from today))                     as has_live_plan,
    count(*)                                                          as plan_count
  from maintenance_plans p
  where p.website_id is not null
  group by p.website_id
),
line_state as (
  select
    l.website_id,
    max(l.expires_at) filter (where l.expires_at is not null)        as latest_line_expiry,
    bool_or(l.expires_at >= (select d from today))                   as has_live_line,
    count(*) filter (where l.line_type = 'hosting')                   as hosting_lines,
    count(*) filter (where l.line_type = 'ssl')                       as ssl_lines,
    count(*) filter (where l.line_type = 'domain')                    as domain_lines,
    count(*) filter (where l.line_type = 'cdn')                       as cdn_lines
  from service_lines l
  where l.website_id is not null
    and l.source_deleted_at is null
  group by l.website_id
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
  -- The four states a site can be in, in priority order. "maintained" outranks
  -- "infrastructure" deliberately: a live contract is the commercially
  -- meaningful fact, and a maintained site almost always has hosting too, so
  -- reporting the lesser of the two would bury the answer.
  case
    when coalesce(ps.has_live_plan, false) then 'maintained'
    when coalesce(ls.has_live_line, false) then 'infrastructure'
    when ps.plan_count > 0 or ls.hosting_lines + ls.ssl_lines + ls.domain_lines + ls.cdn_lines > 0 then 'lapsed'
    else 'no_dated_records'
  end                                     as site_status
from websites w
left join plan_state ps on ps.website_id = w.id
left join line_state ls on ls.website_id = w.id;

comment on view v_website_status is
  'One row per website: is THIS site maintained, on infrastructure only, lapsed, '
  'or carrying no dated records. Derived on read because every input is a date '
  'compared against today (Asia/Singapore, per 0025). Lines deleted at source '
  '(0067) are excluded so a dead line cannot make a site look live.';

-- ---------------------------------------------------------------------------
-- 2. clients.parent_account_id — a group link, NOT a merge
-- ---------------------------------------------------------------------------
--
-- ESR is four client rows (ESR, ESR Real Estate Services, ESR Funds Management,
-- ESR Real Estate Services Management). NUS departments, Kumon's country sites,
-- Terumo, Solis and Verz Design/Verz Consulting are the same shape.
--
-- Rupash has ruled on this twice and both times the answer was SEPARATE:
-- "NUS are also sepeartes but they are sister companies", and 2026-08-18,
-- "Divorce Bureau and Yeo Law are two different company... similarly,
-- verzconsulting and verzdesign are sister companies". So merging them is
-- wrong, and leaving them unrelated means nobody can see the group. This is
-- the third option: separate rows that display together.
--
-- Nullable and unenforced beyond the FK, because membership is a human
-- judgement. Nothing infers it — a sync that guessed group membership from a
-- shared brand word would recreate CP9, which exists precisely because a shared
-- brand is not a shared identity.
alter table clients
  add column if not exists parent_account_id uuid references clients(id) on delete set null;

comment on column clients.parent_account_id is
  'Optional link to the parent company when one real group is deliberately held '
  'as several client rows (ESR, NUS, Kumon, Terumo, Verz Design/Consulting). A '
  'GROUP LINK, NOT A MERGE: Rupash has ruled twice that sister companies stay '
  'separate records. Set by a human, never inferred — guessing membership from a '
  'shared brand word is the CP9 mistake.';

create index if not exists idx_clients_parent_account on clients (parent_account_id)
  where parent_account_id is not null;

-- A row cannot be its own parent. One level is all this is for; a chain would
-- reintroduce the transitive-blob problem CP4 refuses.
alter table clients drop constraint if exists clients_parent_not_self;
alter table clients add constraint clients_parent_not_self
  check (parent_account_id is null or parent_account_id <> id);
