-- 0132 — §16.B.14. ABAC — the third leg of the policy engine, and the only
-- one genuinely absent.
--
-- ── WHAT WAS TRUE BEFORE THIS ───────────────────────────────────────────────
--
-- RBAC: role_capabilities, 40 rows across 9 roles (0029). Per-person overrides:
-- employee_adjustments, grant/deny (0029). Row-level department scoping for ONE
-- corpus: department_row_visible() + search_knowledge (0123/0126). Nowhere does
-- a rule exist that says "capability X, as held via role Y, only reaches rows
-- where column Z names the asker". "Can this PM see only their own projects?"
-- had no mechanism to express, only a capability held or not held.
--
-- ── ROWS FIRST, FIELDS SECOND (16.B.14.2) — AND A DIFFERENT AXIS FROM 0123 ───
--
-- department_row_visible() already narrows rows, so this is not the first
-- row-level filter in this schema — it is the first one keyed to the ASKER'S
-- OWN IDENTITY rather than to GROUP membership. A department question is "is
-- Maintenance allowed to see this SOP" — the same answer for all eight of
-- them. An attribute question is "is THIS PERSON named on THIS ROW" — a
-- different answer for every row, computed from a column ON the row rather
-- than from a membership table. Same family (rows, not fields — stripDeep
-- owns fields and is untouched), different shape of predicate, which is why
-- this is a new table rather than a parameter added to department_row_visible.
--
-- ── MEASURED FIRST, ON v2, 2026-08-24 (npm run pm-scope:measure) ────────────
--
-- The item's own text names the test case: "maintenance_plans.project_manager
-- is a REAL, populated column (4,514 of 4,537 rows)". That figure is real and
-- it is measuring the WRONG column for this purpose:
--
--   project_manager_raw   int, no FK    4,520 of 4,544 rows (99.5%), 70 distinct
--                                       values — Laravel's OWN internal user id.
--                                       0017's own comment: "there is nothing
--                                       here to make it a foreign key to, and
--                                       inventing a mapping would repeat the
--                                       type_of_hosting guessing mistake."
--   pm_name                text         28 of 4,544 rows (0.6%), 12 distinct
--                                       names. The column 0086 documents as
--                                       "populated and actually read" — true,
--                                       but sparse.
--   pm_id                  bigint       21 of 4,544 rows. Same unmapped-id
--                                       problem as project_manager_raw.
--
-- Of pm_name's 12 distinct values, exactly 2 case/space-normalise to a name
-- in today's 126-person `employees` table: "Jaideep Manocha" (role: staff) and
-- "Elly Noor" (role: maintenance). Neither holds role_key = 'project_manager'.
-- **role_key = 'project_manager' has ZERO active employees on it today** —
-- confirmed live, not assumed from 0123's comment about it (which already
-- said as much for a different item).
--
-- So the honest scope of this migration is the MECHANISM, proven against a
-- constructed case, not a production-ready "PM sees only their projects"
-- feature. The only column with any human-readable signal at all (pm_name) is
-- populated on 0.6% of rows. A real feature needs either a maintained
-- Laravel-PM-to-employee mapping (which does not exist, the same absence 0017
-- already declined to guess at) or materially better pm_name coverage. Both
-- are data-quality work, not an ABAC gap, and are named here rather than
-- solved by inventing a mapping this codebase has already been burned by
-- inventing once (type_of_hosting, and CP9's "shared brand is not shared
-- identity").
--
-- ── BEHAVIOUR-PRESERVING ON THE DAY THIS LANDS, MEASURABLY SO ───────────────
--
-- Zero active employees hold role_key = 'project_manager', so the seeded rule
-- below changes what precisely nobody currently sees. This is the same shape
-- 0108, 0117 and 0126 each landed in — a real, enforced rule whose population
-- is empty on day one — and it is reported here rather than left for a reader
-- to reconstruct: **this is a decision point for Rupash, not a silent
-- production change.** If a real person is ever assigned role_key =
-- 'project_manager', they will be scoped to maintenance_plans rows whose
-- pm_name names them — which, per the coverage above, means most of their
-- OWN plans (the ones with no pm_name at all) would also be invisible to
-- them. That is a real, known limitation of TODAY'S data, not of the
-- mechanism, and is why this ships switched on for a role nobody holds rather
-- than being proposed for a role anyone holds.
--
-- ── THE SHAPE: "THE FUNCTION REPORTS, THE CALLER DECIDES", ONE LEVEL LOWER ──
--
-- Same split as resolve_access_context (0113) and assistant_permitted_tools
-- (0117): a SQL function reports facts, lib/brain decides what to do with
-- them. Applied here to rows instead of capabilities —
-- employee_row_scope(employee, capability, table) returns the match column and
-- match value to filter on, or no rows when nothing narrows this person. The
-- caller (lib/brain/row-scope.ts, then client360.ts) turns that report into a
-- literal .ilike() call on the SAME query the tool already runs — a WHERE
-- clause addition, not a second retrieval path.
--
-- ── THE FAIL DIRECTION: ABSENCE DEFERS TO TODAY'S BEHAVIOUR, NOT TO A REFUSAL
--
-- This is the one place this codebase's usual "absence must refuse" rule
-- (0117's empty tool_sources, 0123's unowned-and-unpublished, 0126's
-- p_employee_id default null) does NOT apply, and the reason is what kind of
-- absence it is. Those all guard the FLOOR of a brand-new gate: nothing has
-- ever been allowed through them, so absence must mean nothing gets through.
-- This mechanism guards a NARROWING on top of a capability the resolver
-- ALREADY granted through the existing, unchanged RBAC path. "No row-scope
-- rule found" therefore means "this capability, as held by this person, is
-- not subject to any row-level narrowing" — which is what is true of every
-- capability in this system before today, and stays true for anyone this
-- migration does not name. Refusing on absence here would not add a floor; it
-- would silently narrow client.records for the other 125 people who were
-- never meant to be touched by a rule about role_key = 'project_manager'.
--
-- ── A SUPER ADMIN IS NEVER ROW-SCOPED, FOR THE SAME REASON AS EVERY OTHER GATE
--
-- 0029: "A super admin holds everything by definition, so no combination of
-- role edits and adjustments can lock them out." An attribute rule keyed to
-- role_key is a narrowing of a ROLE-held grant; the super admin's access does
-- not come from a role in this system's own model of itself, and excluding
-- them here is the same call employee_department_keys (0123) already makes by
-- spanning every department for a super admin.
--
-- ── WHAT THIS DOES NOT DO, SAID PLAINLY ─────────────────────────────────────
--
-- 1. It does not reach the live reasoner loop. `executeBrainTool` gains an
--    optional identity parameter and client_360's query is genuinely filtered
--    when one is supplied — proven directly in pm-scope-probe.mjs — but
--    reasoner.ts's call site (four positional arguments, unmodified) and
--    /api/brain/ask/route.ts are both outside this lane's file ownership, and
--    ReasonerRequest carries no employee id to thread through them today. This
--    is the EXACT gap 0126 already found and documented for search_knowledge:
--    "no caller passes an identity yet ... one line in each of three files
--    this lane may not edit." Completing that wiring is a follow-up, not a
--    silent partial claim here.
-- 2. It does not scope search_clients or which CLIENTS exist for a PM — only
--    the maintenance_plans rows inside client_360, which is the narrow,
--    targeted change this item asked for and the literal shape of its own
--    test case ("only clients/plans where I am the named project_manager").
-- 3. It does not invent a project_manager_raw -> employees mapping. See the
--    measurement above.

-- ---------------------------------------------------------------------------
-- 1. The rule table — an attribute rule, not a capability and not a role
-- ---------------------------------------------------------------------------
-- `if not exists`, matching 0129's own choice and for the same reason: this
-- lets pm-scope-probe.mjs apply this migration verbatim inside a rolled-back
-- transaction whether or not it has already been applied for real, rather
-- than erroring the moment it has.
create table if not exists capability_row_scopes (
  id             uuid primary key default gen_random_uuid(),
  capability_key text not null references capabilities(key) on delete cascade,
  -- NULL = applies to every role holding the capability. Non-null narrows to
  -- one role — the same nullable-narrows shape as employee_adjustments.channel_key
  -- (0029): the common case is unscoped, and naming a role is the exception.
  role_key       text references roles(key) on delete cascade,
  -- What is being narrowed. Not an FK to information_schema — Postgres has no
  -- such FK, and this mirrors tool_sources' own connection_key/tool_name pairs,
  -- which name real things by convention and are checked live by an eval
  -- rather than by a constraint the catalog cannot express.
  table_name     text not null,
  match_column   text not null,
  -- ONE strategy exists today. Deliberately a checked enum rather than free
  -- text, so a second strategy (e.g. a real employee-id match, once a Laravel
  -- PM mapping exists) is an ADD CONSTRAINT away, not a schema redesign — and
  -- so a typo here fails at migration time, not at question time.
  match_type     text not null check (match_type in ('full_name_ci')),
  reason         text not null,
  created_at     timestamptz not null default now()
);

-- One rule per (capability, role, table). Two rules for the same triple is
-- not a richer policy, it is two people who might disagree about what the
-- policy is — the same failure this repo keeps re-learning about permission
-- logic living in two places.
create unique index if not exists idx_capability_row_scopes_unique
  on capability_row_scopes (capability_key, coalesce(role_key, ''), table_name);

comment on table capability_row_scopes is
  '16.B.14. Attribute-based row scoping: "capability X, when held via role Y, is additionally scoped to rows where match_column matches the asker''s own identity." A rule with role_key NULL applies to every role holding the capability. No row here for a (capability, role, table) means that combination is unscoped — full access within whatever the capability already grants, which is every combination in this system before today. Read via employee_row_scope(); never queried directly by a tool.';

comment on column capability_row_scopes.match_type is
  'The ONLY strategy live today is full_name_ci: case/space-insensitive match against employees.full_name. Measured before shipping (npm run pm-scope:measure): the seeded rule''s match_column (maintenance_plans.pm_name) is populated on 28 of 4,544 rows, so this is a real but SPARSE signal, not a strong identity join — project_manager_raw is far better populated (4,520 of 4,544) and has no FK to employees at all (0017), and inventing one would repeat the type_of_hosting guessing mistake this codebase has already paid for once.';

-- ---------------------------------------------------------------------------
-- 2. The resolver — reports, does not decide. Same split as
--    resolve_access_context (0113) and assistant_permitted_tools (0117),
--    one level lower: rows, not capabilities.
-- ---------------------------------------------------------------------------
create or replace function public.employee_row_scope(
  p_employee_id    uuid,
  p_capability_key text,
  p_table_name     text
)
  returns table (
    match_column text,
    match_type   text,
    match_value  text
  )
  language sql
  stable
  security definer
  set search_path = public
as $$
  select
    s.match_column,
    s.match_type,
    -- The value to match against, resolved HERE from the asker's own record —
    -- never accepted as an argument, or a caller could name somebody else's
    -- identity and ask to see through it. Same reasoning as 0126's
    -- p_employee_id being a person rather than a caller-supplied department
    -- list: the thing being checked may not assert what it is being checked
    -- against.
    case s.match_type
      when 'full_name_ci' then e.full_name
    end as match_value
  from capability_row_scopes s
  join employees e on e.id = p_employee_id
  where s.capability_key = p_capability_key
    and s.table_name = p_table_name
    and (s.role_key is null or s.role_key = e.role_key)
    and e.active
    -- A super admin holds every capability unconditionally (0029) and is never
    -- narrowed by a rule keyed to a role — the same exemption
    -- employee_capabilities() already makes at the capability layer.
    and not e.is_super_admin;
$$;

revoke all on function public.employee_row_scope(uuid, text, text) from public;
revoke all on function public.employee_row_scope(uuid, text, text) from anon;
revoke all on function public.employee_row_scope(uuid, text, text) from authenticated;
grant execute on function public.employee_row_scope(uuid, text, text) to service_role;

comment on function public.employee_row_scope(uuid, text, text) is
  '16.B.14. Reports whether (employee, capability, table) is row-scoped and what value to match, or no rows when it is not. Empty is the ordinary case for every employee today, including every PM-role holder, since none exist yet — absence here means "unscoped", the opposite convention from resolve_access_context''s fail-closed absence, because this narrows a grant the resolver already made rather than guarding a new floor (see the migration header). A super admin never matches. service_role only — Supabase grants EXECUTE to anon/authenticated by function NAME on every new function in public, so revoking PUBLIC alone would leave this callable with the anon key (0116, then ten more in 0120).';

-- ---------------------------------------------------------------------------
-- 3. The seed — 16.B.14's own named test case, switched genuinely on
-- ---------------------------------------------------------------------------
insert into capability_row_scopes (capability_key, role_key, table_name, match_column, match_type, reason)
values (
  'client.records',
  'project_manager',
  'maintenance_plans',
  'pm_name',
  'full_name_ci',
  '16.B.14''s own concrete case: "can this PM see only their own projects". Live, not decorative — client_360 applies it when called with an employee id. Zero active employees hold role_key=project_manager today (npm run pm-scope:measure), so this changes nobody''s current access; it is switched on for the day someone is assigned the role, per Rupash''s decision, rather than proposed against a live population. pm_name is populated on 28 of 4,544 maintenance_plans rows (0.6%) — a real but sparse signal; see the column comment.'
)
-- Matches idx_capability_row_scopes_unique so a re-run (pm-scope-probe.mjs
-- applying this migration verbatim against an already-migrated database)
-- does not fail on the duplicate key. The expression must be spelled
-- identically to the index definition above for Postgres to recognise it as
-- the same arbiter.
on conflict (capability_key, coalesce(role_key, ''), table_name) do nothing;

-- ---------------------------------------------------------------------------
-- 4. RLS — a new table ships with it off unless stated (verz-supabase-rls-gap)
-- ---------------------------------------------------------------------------
alter table capability_row_scopes enable row level security;

drop policy if exists "capability_row_scopes_read_authenticated" on capability_row_scopes;
create policy "capability_row_scopes_read_authenticated"
  on capability_row_scopes for select to authenticated using (true);

-- ---------------------------------------------------------------------------
-- 5. Assert what this migration is actually FOR, in the migration
-- ---------------------------------------------------------------------------
do $$
declare
  n_functions int;
  n_rules     int;
  seeded      record;
begin
  select count(*) into n_functions
    from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname = 'employee_row_scope';
  if n_functions <> 1 then
    raise exception '0132: expected exactly one employee_row_scope, found %', n_functions;
  end if;

  select count(*) into n_rules from capability_row_scopes;
  if n_rules < 1 then
    raise exception '0132: capability_row_scopes has no rows — the mechanism would ship with nothing to prove it is not decorative.';
  end if;

  -- The seeded rule must reference rows that genuinely exist, not names typed
  -- by hand and hoped for — the exact failure class client.money shipped with
  -- for two days (a capability key with no tool mapped to it).
  select s.* into seeded
    from capability_row_scopes s
   where s.capability_key = 'client.records' and s.role_key = 'project_manager';
  if seeded.id is null then
    raise exception '0132: the project_manager seed row is missing.';
  end if;
  if not exists (select 1 from capabilities where key = seeded.capability_key) then
    raise exception '0132: seeded capability_key % does not exist in capabilities', seeded.capability_key;
  end if;
  if not exists (select 1 from roles where key = seeded.role_key) then
    raise exception '0132: seeded role_key % does not exist in roles', seeded.role_key;
  end if;

  -- The function must actually be able to produce the seeded rule for SOME
  -- employee shape, or it would be schema with nothing behind it — checked
  -- against a row that cannot exist (a fixed nil uuid), so this proves the
  -- QUERY shape compiles and returns the right zero-state without depending
  -- on any real employee row surviving future data changes.
  if exists (
    select 1 from public.employee_row_scope(
      '00000000-0000-0000-0000-000000000000'::uuid, 'client.records', 'maintenance_plans'
    )
  ) then
    raise exception '0132: employee_row_scope matched a nil employee id — the employees join is not filtering correctly.';
  end if;
end $$;
