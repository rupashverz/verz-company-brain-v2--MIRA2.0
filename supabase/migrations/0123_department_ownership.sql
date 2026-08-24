-- 0123 — §16.B.9. Department ownership, set at INGEST. And §16.B.11 level 1,
-- user → department, which turned out not to be an ingest at all.
--
-- ── WHAT WAS TRUE BEFORE THIS ───────────────────────────────────────────────
--
-- Nothing. `grep -rn department supabase/migrations/` returned one comment
-- about NUS's sub-sites and no column. 16.B.16.4 had already reported that, and
-- it is still true at 0122: there is no department anywhere in this schema.
--
-- ── MEASURED FIRST, ON v2, 2026-08-24 (npm run measure:departments) ─────────
--
--   connections               6 rows   laravel · lark · freshdesk ·
--                                      lark_directory · live_checks · lark_wiki
--   employees               126 rows   126 active
--   employees.team          **0 of 126 set**
--   employees.role (0001)   **0 of 126 set**
--   teams                   **0 rows**
--   knowledge_documents      16 rows   15 from lark_wiki, 1 hand-seeded
--   clients / websites / contacts / tickets / service_lines / maintenance_plans
--                          3,486 / 3,608 / 5,131 / 30,447 / 6,221 / 4,544
--
-- ── WHICH SOURCES ARE A DEPARTMENT'S, AND WHICH ARE THE COMPANY'S ───────────
--
-- 16.B.9 names two classes and says the schema has one. Applied to the six
-- connections that exist, the split is 5–1 and it is not a judgement call:
--
--   laravel         clients, contacts, websites, maintenance_plans   COMPANY
--   lark            clients, contacts, websites, service_lines       COMPANY
--   freshdesk       tickets                                          COMPANY
--   live_checks     site_checks                                      COMPANY
--   lark_directory  employees, employee_emails, roles                COMPANY
--   lark_wiki       knowledge_documents                          **MAINTENANCE**
--
-- The first five write the tables 16.B.9 itself lists as shared — "clients,
-- websites, contacts, tickets, service_lines — what makes a second department
-- cheap". A client is not Maintenance's client; Sales will need the same row.
-- `lark_directory` is the strongest case of all: it is the table that CARRIES
-- the department, so it cannot be owned by one.
--
-- `lark_wiki` is the odd one and it is odd for a reason that is in this repo's
-- own history. Its two roots are "Support Team Knowledge Base" and the Domain &
-- Hosting price table, both from the Maintenance Team's Lark space, ingested on
-- Rupash's instruction — *"this is LARK Wiki and has many pages under this Lark
-- WIKI Maintenance"*. It is one department's operating procedure, and it is
-- exactly the shape 16.B.9's example describes: a Lark space registered against
-- a department, everything from it inheriting that.
--
-- So the class is a property of the SOURCE, declared once, and every row
-- inherits it. That is the whole item. It is also why `connections` is the
-- carrier rather than a per-row tag: tagging 30,447 tickets is the 2,421
-- service lines again, where the classification had to be re-derived from a
-- free-text description because nothing recorded it at the time.
--
-- ── WHAT A `connections` ROW CAN AND CANNOT EXPRESS ─────────────────────────
--
-- Checked rather than assumed, because the item says "a Lark base is registered
-- against a department".
--
-- It CAN express one department per source: two departments with two Lark bases
-- are two `connections` rows with two `department_key`s, and everything below
-- works unchanged.
--
-- It CANNOT express WHICH BASE. `sync-lark.mjs` holds
-- `BASE_TOKEN = 'ONS5b3T0RaFxcjsdq5buaQP1smd'` and `TABLE_ID` as string
-- constants, and `sync-lark-wiki.mjs` holds two wiki URLs in a `ROOTS` array.
-- The identity of the thing being read is in the SCRIPT, not in the row — so a
-- second department's base needs a second script, which is 16.F.6's source
-- registry and is deliberately not built here. **The department column does not
-- wait for it**: ownership is declared on the connection today, and 16.F.6 moves
-- the token next to the declaration later. 16.F.6.2 already says the two are one
-- mechanism seen at two moments.
--
-- ── `employees.team` IS THE SECOND FIELD, AND IT IS EMPTY ───────────────────
--
-- 0001 shipped `employees.team text` and a `teams` table. Measured today: the
-- column is set on **0 of 126** rows, the table holds **0 rows**, no sync writes
-- either (`sync-lark-users.mjs` writes identity only), and `grep -rn '\bteam\b'`
-- across `app/`, `lib/`, `components/`, `scripts/` and `evals/` returns not one
-- reference to either. `employees.role` — 0001's free-text role, superseded by
-- `role_key` in 0029 — is also 0 of 126.
--
-- **A second field meaning the same thing is the defect this repo keeps
-- finding.** Leaving `team` beside `department_key` would be `client.money`
-- gating nothing in a new place: a column that reads as though it records where
-- somebody works. Both are dropped here, in the same change that gives the
-- question one answer. They are empty, so the drop loses nothing, and 0001's
-- DDL is the undo.
--
-- ── AND LEVEL 1 IS NOT AN INGEST, WHICH IS THE THING I EXPECTED TO BE WRONG ─
--
-- `sync-lark-users.mjs` already walks `contact/v3/departments/.../children` and
-- calls `find_by_department` per department — and keeps only `u.open_id`,
-- discarding the department it came from. That reads exactly like 16.B.9's
-- thesis applied to people: the edge is crossing the wire at ingest and being
-- thrown away. **Measured, and it is the wrong tree.**
--
--   12 departments walked, 11 populated; 119 of 126 people carry exactly one,
--   nobody carries two, 7 carry none.
--   The 8 people holding role_key = 'maintenance' sit in **3 different Lark
--   departments** — 3 in a 35-person one, 3 in a 31-person one, 1 alone with
--   Rupash in a 2-person one.
--   Those departments mix @verzdesign.com, @verzconsulting.com and the offshore
--   Gmail accounts in every proportion, and one of them lists a conference room
--   as a member.
--
-- Lark's tree is the ORG CHART — offices, entities, reporting lines. 16.B.9's
-- department is a FUNCTION — Maintenance, Sales, Marketing, Web. **Two
-- partitions of the same people, and mapping one onto the other would put six
-- of the eight maintenance staff in whichever department the sync happened to
-- see first.** So `employee_departments` below is a RECORDED DECISION, not an
-- ingest, and that asymmetry is the finding: rows inherit from their source,
-- people do not.
--
-- Two supporting facts, both measured rather than reasoned about:
--   * `users/batch` under MIRA 2.0's granted scopes returns eight keys —
--     avatar, description, email, en_name, mobile_visible, name, open_id,
--     union_id. No `department_ids`, and no `status` either.
--   * `departments/<id>` returns no readable `name`, so even the labels would
--     have to be typed by hand. `departments.lark_open_department_id` exists
--     below for the day that changes; it is NULL on the one row seeded, because
--     guessing which opaque id is Maintenance is the fictional-"Ace"-client
--     failure in a new table.
--
-- ── BEHAVIOUR-PRESERVING ON THE DAY IT LANDS, THE WAY 0108 AND 0117 WERE ────
--
-- The corpus a department filter would bite is `knowledge_documents`, reached
-- through the `knowledge` capability. Measured: **8 of 9 roles hold it, and 121
-- of 126 active staff can read the SOPs today.** Under any seeding that exists,
-- switching a naive owner-only filter on would refuse:
--
--   seed from employees.team           121 - 0 = **121 people lose the SOPs**
--   seed from role_key='maintenance'   121 - 8 = **113 people lose the SOPs**
--
-- Both are unacceptable, and neither is necessary, because **ownership is not
-- visibility**. 16.B.9's other half — *"sharing is an ACT, not a default"* —
-- gives the second axis: a document belongs to one department and is readable
-- company-wide once somebody publishes it. So the backfill records what is
-- OBSERVABLY true today: all 16 documents are readable by everyone, therefore
-- all 16 are published, and `shared_at` says so. **Nobody loses anything.**
--
-- The gate is still real. A document arriving from the Maintenance wiki AFTER
-- this lands is owned and unpublished, so 16.B.10's filter will show it to
-- Maintenance and to nobody else — which is the item's intent and is stated
-- here so the first person to notice a new SOP not appearing finds the reason.
--
-- ── WHAT THIS DOES **NOT** DO, SAID PLAINLY ────────────────────────────────
--
-- `search_knowledge()` is unchanged. It has three callers — `lib/brain/tools.ts`
-- (MIRA), `app/api/knowledge/retrieval/route.ts` (Dify) and
-- `app/api/admin/knowledge/route.ts` (the console test box) — and adding a
-- parameter to it is 16.B.10, a different item on a different lane. What ships
-- here is the column, the ingest that writes it, the trigger that makes the
-- write non-optional, and `department_row_visible()` — ONE definition of the
-- rule, so that when 16.B.10 lands it adds a call and not a second copy of the
-- policy. That is the `readFixtureDates()` lesson applied before the fact
-- rather than after it.
--
-- Two readers DO ship and both fire today: the trigger below, which sets
-- ownership from the source on every write to `knowledge_documents`; and
-- `dept-ownership.mjs`, which both Lark syncs now call and which REFUSES to
-- write when a connection has not declared its class.

-- ---------------------------------------------------------------------------
-- 1. Departments — one row, because one department exists
-- ---------------------------------------------------------------------------
--
-- Not seeded with sales / digital_marketing / web. `roles` already carries
-- those keys with ZERO people in them, and a departments table full of rows
-- nobody belongs to is `role_assistants` before 0108: it renders as though it
-- means something. A department is added when a department is added.
create table if not exists departments (
  key                     text primary key,
  name                    text not null,
  -- The Lark org-chart node, if one is ever mapped by hand. Deliberately NULL
  -- today: this app cannot read department NAMES, and the tree is a different
  -- partition anyway (see the header). Unique so two departments cannot claim
  -- the same node.
  lark_open_department_id text unique,
  status                  text not null default 'active' check (status in ('active','archived')),
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);

insert into departments (key, name) values ('maintenance', 'Maintenance')
on conflict (key) do nothing;

comment on table departments is
  '16.B.9. The functional departments of Verz — Maintenance today, Sales/Marketing/Web when they exist. NOT Lark''s org chart: measured 2026-08-24, Lark''s 11 populated departments split the 8 maintenance-role staff across 3 of them and mix every email domain, so the two are different partitions of the same people. NOT roles either: `roles` holds sales, digital_marketing, support and project_manager with zero people in them, and a role is a capability bundle while a department is who owns a row.';

comment on column departments.lark_open_department_id is
  'Reserved for a hand-made mapping onto a Lark org node. NULL on every row today and that is deliberate: under MIRA 2.0''s scopes departments/<id> returns no readable name, so choosing which opaque od-… id is "Maintenance" would be a guess, and this repo has already built a fictional client out of one.';

-- ---------------------------------------------------------------------------
-- 2. Level 1 — user → department. A recorded decision, not an ingest.
-- ---------------------------------------------------------------------------
--
-- A join table, not a column, for the reason 16.F.3.1 already gives about
-- allowed_roles: the relation is many-to-many the moment anyone works across
-- two departments, and an array column is the hand-maintained list this repo
-- has been bitten by. It costs nothing while everyone is in one.
create table if not exists employee_departments (
  employee_id    uuid not null references employees(id) on delete cascade,
  department_key text not null references departments(key) on delete restrict,
  -- Where the edge came from, so a later sync can tell its own rows from a
  -- human's — the same distinction `active_locked` draws in 0055, and the
  -- reason that column exists is that a sync silently undid an admin at 2am.
  source         text not null default 'manual' check (source in ('manual','role_backfill','lark_directory')),
  assigned_by    uuid references employees(id) on delete set null,
  created_at     timestamptz not null default now(),
  primary key (employee_id, department_key)
);

create index if not exists idx_employee_departments_dept
  on employee_departments (department_key);

-- THE SEED, AND WHY IT IS EVIDENCE RATHER THAN TRUTH.
--
-- There is no upstream that holds this edge (see the header), so the only
-- recorded signal in the system is `role_key = 'maintenance'` — 8 people a
-- human put on that role, since `staff` has been the default since the role
-- table was reseeded. Marked `role_backfill` so it is distinguishable from
-- anything Rupash sets later, and it is a ONE-TIME read: nothing recomputes
-- department from role afterwards, because role and department are different
-- questions and coupling them is how they start disagreeing.
--
-- 8 of 126 is not a claim that only 8 people work in Maintenance. It is the
-- claim that 8 people are recorded as such, and the rest is Rupash's to say.
insert into employee_departments (employee_id, department_key, source)
select e.id, 'maintenance', 'role_backfill'
  from employees e
 where e.role_key = 'maintenance'
on conflict do nothing;

comment on table employee_departments is
  '16.B.11 level 1 — which departments a person belongs to. A RECORDED DECISION, not an ingest: measured 2026-08-24, Lark''s directory can supply a (person, department) edge but it is the org chart, and the 8 maintenance-role staff sit in 3 different nodes of it. Seeded once from role_key = ''maintenance'' because that is the only signal anybody has written down; nothing recomputes it from role afterwards. Empty for a person means they belong to no department, which under department_row_visible() means they see published rows and nothing private — the fail-closed direction.';

-- ---------------------------------------------------------------------------
-- 3. The carrier: a connection declares its class, and cannot decline to
-- ---------------------------------------------------------------------------
--
-- Added nullable, backfilled, then made NOT NULL **with no default**. That
-- ordering is the whole point: existing rows get the value they already had in
-- practice, and a NEW connection cannot be registered without saying which
-- class it is. A `default 'company'` would make every future source shared by
-- omission, which is precisely what 16.B.9 forbids — *"un-scoped means PRIVATE,
-- never shared, an allowlist like isExternalDomain, because the failure that
-- matters is a leak, not an inconvenience"*. A `default 'department'` would
-- fail the CHECK instead, which is the same refusal by a noisier route.
--
-- Nothing inserts a `connections` row at run time — `record-run.mjs` UPDATEs
-- `last_run_*` and three admin pages SELECT — so the only writer this can
-- inconvenience is a future migration, which is where the declaration belongs.
alter table connections
  add column if not exists scope          text,
  add column if not exists department_key text references departments(key) on delete restrict;

update connections set scope = 'company' where scope is null;

update connections
   set scope = 'department', department_key = 'maintenance'
 where key = 'lark_wiki';

alter table connections alter column scope set not null;

alter table connections drop constraint if exists connections_scope_ck;
alter table connections add constraint connections_scope_ck check (
  (scope = 'company'    and department_key is null) or
  (scope = 'department' and department_key is not null)
);

comment on column connections.scope is
  '16.B.9. ''company'' — everything this source brings in is the whole company''s (clients, websites, contacts, tickets, service_lines, the staff directory). ''department'' — everything it brings in is owned by connections.department_key. NOT NULL with NO DEFAULT on purpose: a source that has not declared its class cannot be registered, rather than inheriting the permissive one. What a row CANNOT say is which base or wiki it reads — those tokens are still constants in sync-lark.mjs and sync-lark-wiki.mjs, and moving them here is 16.F.6.';

comment on column connections.department_key is
  '16.B.9. The department that owns every row this connection ingests. Set on lark_wiki (Maintenance''s Support Team Knowledge Base and price table) and on nothing else, because the other five feed the tables 16.B.9 itself calls shared.';

-- ---------------------------------------------------------------------------
-- 4. The stamp: ownership and publication on the corpus
-- ---------------------------------------------------------------------------
--
-- Two columns, not one, because they answer different questions and 16.B.9
-- asks both. `department_key` is WHO OWNS IT and is written by the ingest.
-- `shared_at` is WHETHER IT HAS BEEN PUBLISHED and is written by a person —
-- *"sharing is an ACT, not a default … a recorded decision with an author"*.
-- Folding them into one nullable column would make "owned by Maintenance" and
-- "readable by everyone" the same state, which is the leak.
alter table knowledge_documents
  add column if not exists department_key text references departments(key) on delete restrict,
  add column if not exists shared_at      timestamptz,
  add column if not exists shared_by      uuid references employees(id) on delete set null;

create index if not exists idx_knowledge_documents_department
  on knowledge_documents (department_key);

-- BOTH BACKFILLS RUN WITH `trg_set_updated_at` OFF, AND THAT IS NOT FUSSINESS.
--
-- 0002 puts a BEFORE UPDATE trigger on this table that overwrites `updated_at`
-- with now() — the same trigger whose existence made `tickets.updated_at` mean
-- "when we last wrote this row" for two months while the sync believed it was
-- storing Freshdesk's timestamp. Backfilling two columns through it would stamp
-- all 16 documents with one identical `updated_at`, which (a) is shown on
-- /admin/knowledge as when the document last changed, and it did not, and (b)
-- collapses `search_knowledge()`'s tie-break — it orders by `score desc,
-- updated_at desc`, so 16 identical timestamps turn a deterministic order into
-- an arbitrary one. Neither is large. Both are the kind of thing that gets
-- diagnosed as a retrieval bug six weeks later.
--
-- Disabled and re-enabled inside the migration, which is one transaction, so a
-- failure anywhere below leaves the trigger on rather than off.
alter table knowledge_documents disable trigger trg_set_updated_at;

-- Ownership, from the source. `knowledge_documents.source` already holds the
-- connection key for everything ingested ('lark_wiki' on 15 of 16 rows), so
-- this is a join and not a guess.
update knowledge_documents d
   set department_key = c.department_key
  from connections c
 where c.key = d.source
   and c.scope = 'department'
   and d.department_key is null;

-- Publication, from the observed status quo. Every one of these 16 documents is
-- readable by all 121 people who hold the `knowledge` capability, today, right
-- now. Recording that as a publication is what makes 16.B.10 land without
-- taking the SOPs away from 113 people; NOT recording it and calling the column
-- "behaviour-preserving because nothing reads it yet" would just move the
-- breakage one migration later, which is the same trick as a CHECK constraint
-- that refuses a write instead of mis-recording it.
--
-- shared_by is NULL and stays NULL on these rows: the author of this decision
-- is the state of the system on 2026-08-24, and inventing an employee id for it
-- would be a fabricated audit trail. Every publication AFTER this one has a
-- real author.
update knowledge_documents
   set shared_at = now()
 where shared_at is null;

alter table knowledge_documents enable trigger trg_set_updated_at;

comment on column knowledge_documents.department_key is
  '16.B.9. The department that owns this document, inherited from the connection named in `source` and forced there by trg_knowledge_department_from_source. NULL means no ingest declared one — true of exactly one row today, the hand-seeded Cloudflare note, which has no source to inherit from. NULL is NOT "everyone": see department_row_visible().';

comment on column knowledge_documents.shared_at is
  '16.B.9. When this document was published company-wide. NULL means private to department_key. All 16 rows were stamped at 0123 because all 16 were readable by every capability-holder on the day the column landed — recording the status quo, not granting anything. shared_by is NULL on exactly those rows and non-null on every publication since.';

-- ---------------------------------------------------------------------------
-- 5. THE READER THAT FIRES TODAY — ownership is a property of the SOURCE
-- ---------------------------------------------------------------------------
--
-- 16.B.9's argument is that tagging after the fact does not work. A column the
-- ingest is merely EXPECTED to fill is tagging after the fact with extra steps:
-- the day a second script writes a document, or somebody edits one in the
-- console, the tag is whatever that caller thought. So the source decides, at
-- the boundary, on every write.
--
-- FORCED, not merely defaulted. An UPDATE that tries to move a lark_wiki
-- document into another department is overwritten back, because ownership
-- follows the wiki it came from and re-classifying means re-registering the
-- source. `shared_at` is untouched here — publication IS a human act and must
-- stay editable, and a trigger that reset it would silently unshare 15 SOPs on
-- the next sync run.
--
-- A `source` that is not a connection key ('manual') is left alone. There is no
-- ingest to inherit from, so a person assigns it — which is the thing 16.B.9
-- rules out at scale and the only thing available for a single hand-written
-- row. Said out loud rather than left as a hole.
create or replace function public.knowledge_department_from_source()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_scope text;
  v_dept  text;
begin
  select c.scope, c.department_key into v_scope, v_dept
    from public.connections c
   where c.key = new.source;

  if v_scope = 'department' then
    new.department_key := v_dept;
  elsif v_scope = 'company' then
    -- A company source cannot own rows. Anything a caller put here is wrong.
    new.department_key := null;
  end if;

  return new;
end;
$$;

revoke all on function public.knowledge_department_from_source() from public;
revoke all on function public.knowledge_department_from_source() from anon;
revoke all on function public.knowledge_department_from_source() from authenticated;

drop trigger if exists trg_knowledge_department_from_source on knowledge_documents;
create trigger trg_knowledge_department_from_source
  before insert or update of source, department_key on knowledge_documents
  for each row execute function public.knowledge_department_from_source();

comment on function public.knowledge_department_from_source() is
  '16.B.9. Ownership is set at ingest and is a property of the SOURCE, not of the caller: on every write to knowledge_documents the department is taken from the connections row named by `source`. Forced rather than defaulted, so a console edit cannot re-tag a document into another department. Leaves shared_at alone — publication is a human act, and a trigger that reset it would unshare 15 SOPs on the next sync run. A source that is not a connection key is untouched.';

-- ---------------------------------------------------------------------------
-- 6. THE RULE, in one place, before it has two callers
-- ---------------------------------------------------------------------------
--
-- 16.B.10 adds the filter to search_knowledge(); 16.B.12/16.B.14 will want the
-- same predicate for other row types. Defining it once now is cheaper than
-- reconciling two copies later — the readFixtureDates() failure, which this
-- repo has re-learned enough times to pre-empt.
--
-- A super admin spans every active department. Not for tidiness: Rupash is one
-- of the 7 people Lark places in no department at all, and locking the
-- administrator out of the private corpus on the day the filter lands is the
-- same failure 0055's guard_last_super_admin and the soft prompt gate both
-- exist to avoid.
create or replace function public.employee_department_keys(p_employee_id uuid)
returns table (department_key text)
language sql
stable
security definer
set search_path = public
as $$
  select d.key
    from public.departments d
   where d.status = 'active'
     and exists (
       select 1 from public.employees e
        where e.id = p_employee_id and e.is_super_admin)
  union
  select ed.department_key
    from public.employee_departments ed
    join public.departments d on d.key = ed.department_key and d.status = 'active'
   where ed.employee_id = p_employee_id;
$$;

revoke all on function public.employee_department_keys(uuid) from public;
revoke all on function public.employee_department_keys(uuid) from anon;
revoke all on function public.employee_department_keys(uuid) from authenticated;
grant execute on function public.employee_department_keys(uuid) to service_role;

comment on function public.employee_department_keys(uuid) is
  '16.B.11 level 1. Every active department a person belongs to; a super admin spans all of them, because Rupash is one of the seven people Lark files under no department and locking the administrator out of the private corpus is the failure 0055 and the soft prompt gate both exist to avoid. service_role only — Supabase grants EXECUTE to anon and authenticated BY NAME, so revoking PUBLIC alone leaves a definer function callable with the key in the browser bundle (0116, then ten more in 0120).';

-- Rows first, fields second (16.B.14.2). This decides WHICH ROWS; stripDeep
-- already decides which FIELDS, and neither substitutes for the other.
--
-- THE FAIL DIRECTION. Unowned and unpublished is FALSE, not true. "No
-- department" must not read as "everyone's", for the same reason a tool with no
-- tool_sources row is refused in 0117: absence has to be a refusal or a new row
-- ships unbounded by default, and the failure that matters here is a leak.
create or replace function public.department_row_visible(
  p_employee_id    uuid,
  p_department_key text,
  p_shared_at      timestamptz
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case
    -- Published company-wide. An explicit act with an author, recorded on the
    -- row; this is the only branch that ignores department membership.
    when p_shared_at is not null then true
    -- Owned, unpublished: members of the owning department only.
    when p_department_key is not null then exists (
      select 1 from public.employee_department_keys(p_employee_id) k
       where k.department_key = p_department_key)
    -- Neither owned nor published. Private.
    else false
  end;
$$;

revoke all on function public.department_row_visible(uuid, text, timestamptz) from public;
revoke all on function public.department_row_visible(uuid, text, timestamptz) from anon;
revoke all on function public.department_row_visible(uuid, text, timestamptz) from authenticated;
grant execute on function public.department_row_visible(uuid, text, timestamptz) to service_role;

comment on function public.department_row_visible(uuid, text, timestamptz) is
  '16.B.9 / 16.B.10. The ONE definition of whether a person may see a department-owned row: published company-wide, or a member of the owning department. Unowned AND unpublished is FALSE — absence is a refusal, the same call 0117 makes about a tool with no tool_sources row, because the failure that matters is a leak. NOT yet on the answering path: search_knowledge() is unchanged in 0123 and gains this call in 16.B.10, which is a different lane. It exists now so that item adds a call rather than a second copy of the policy.';

-- ---------------------------------------------------------------------------
-- 7. RLS on the new tables, because a new table ships with it OFF
-- ---------------------------------------------------------------------------
--
-- The anon key is published in the browser bundle. A table created without RLS
-- is readable with it, and nothing in the migration would say so — this repo
-- has already found tables shipped that way. Same policy shape as 0004 and
-- 0117: SELECT for `authenticated`, no write policy at all, service_role
-- bypassing both.
alter table departments           enable row level security;
alter table employee_departments  enable row level security;

drop policy if exists "departments_read_authenticated" on departments;
create policy "departments_read_authenticated"
  on departments for select to authenticated using (true);

drop policy if exists "employee_departments_read_authenticated" on employee_departments;
create policy "employee_departments_read_authenticated"
  on employee_departments for select to authenticated using (true);

-- ---------------------------------------------------------------------------
-- 8. Drop the field that means the same thing and has never been written
-- ---------------------------------------------------------------------------
--
-- Measured above: 0 of 126, 0 rows, 0 references anywhere in the app. Nothing
-- selects `*` from `employees`, no view names the column, no FK points at
-- `teams`. The backup job discovers tables from PostgREST's own OpenAPI
-- document rather than from a hardcoded list, so it picks up `departments` and
-- `employee_departments` and stops looking for `teams` without any change; the
-- export allowlist never named either.
alter table employees drop column if exists team;
drop table if exists teams;

-- `employees.role` — 0001's free-text role, 0 of 126 set, superseded by
-- `role_key` in 0029 — is the SAME defect one column over, and it is
-- deliberately NOT dropped here. It duplicates `role_key`, not `department_key`,
-- so it is a different cleanup, and widening a migration to sweep up every dead
-- column on a table three other lanes may be touching this wave is how a
-- schema change acquires a blast radius nobody asked for. Named so the next
-- person finds it already measured.
comment on column employees.role is
  'DEAD. 0001''s free-text role ("pm", "developer"), superseded by role_key in 0029 and set on 0 of 126 rows as of 2026-08-24. Nothing reads it. Left in place by 0123 only because dropping it is a separate cleanup from that migration''s subject; do not start writing to it.';
