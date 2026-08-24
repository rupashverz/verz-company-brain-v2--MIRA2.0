-- 0129 — §16.B.11, level 1. May this person ask this DEPARTMENT anything at
-- all — a gate separate from whether their role reaches this specific AGENT.
--
-- ── WHAT WAS TRUE BEFORE THIS ───────────────────────────────────────────────
--
-- 0123 built level 0 — row VISIBILITY: `employee_departments` says who belongs
-- to a department, `department_row_visible()` says whether a person may read
-- one department-owned ROW. 0108 built level 2 — `role_assistants` says which
-- ROLES reach which AGENTS, enforced on the request path. Neither answers "may
-- this person address this agent's owning department at all", and nothing else
-- does either: `grep -rn 'department' lib/brain/access.ts` before this
-- migration returns nothing.
--
-- docs/ARCHITECTURE_DECISION.md's own gateway diagram already names this as
-- gate ONE: `① department ② agent ③ data ④ agent→agent ⑤ fields`. ③ shipped in
-- 0117, ② in 0108, ⑤ has existed since 0046. ① is the gap this closes.
--
-- ── MEASURED FIRST, ON v2, 2026-08-24 (npm run department-gate:measure) ─────
--
--   departments                 1   maintenance
--   assistants                  1   mira, no department_key column
--   employee_departments        8 rows, all role_backfill, all maintenance
--   role_assistants             8 rows — every role except suspended reaches
--                               mira (digital_marketing, maintenance,
--                               project_manager, sales, staff, super_admin,
--                               support, viewer)
--   employees                 126, 126 active, 121 reach mira via level 2
--
-- THE ACCIDENT THE ITEM NAMES, CONFIRMED RATHER THAN ASSUMED: all 8 real
-- employee_departments members ALSO reach mira via level 2 today — not because
-- membership implies reach, but because level 2 alone already grants mira to
-- 121 of 126 people, so any subset of 8 necessarily overlaps it completely.
-- Nothing currently computes "may X ask the maintenance department", so the
-- question has never had an independent answer to diverge with.
--
-- ── THE DESIGN: A CAPABILITY, NOT A FOURTH JOIN TABLE ───────────────────────
--
-- `role_assistants` (level 2) is its own join table with no per-person
-- override, which is right for "reach THIS agent" — a narrow, per-agent
-- setting. Level 1 is broader — "may ask ANYTHING belonging to this
-- department" — and this schema already has a mechanism for exactly that
-- shape: `capabilities` -> `role_capabilities` -> `employee_adjustments`,
-- resolved once by `employee_capabilities()` (0029) and never reimplemented.
--
-- So `department.maintenance` is a CAPABILITY, not a new table. Three things
-- fall out of that for free, none of them built here:
--
--   * a super admin already holds every capability by construction
--     (`employee_capabilities()`'s `is_super_admin` branch) — no special case
--     needed, unlike `employee_department_keys()` in 0123 which had to union
--     one in by hand for row-visibility;
--   * `employee_adjustments` already supports a per-person grant or deny on
--     any capability key, so "deny Jane access to Maintenance specifically"
--     is one console row against an EXISTING mechanism, not a new one;
--   * `/admin/roles` already renders every row in `capabilities` as a
--     per-role checkbox, so this becomes admin-editable with no new UI code.
--
-- The next department (Phase F) repeats this migration's shape: a
-- `departments` row (0123's job), a `capabilities` row named
-- `department.<key>` (this migration's convention), and `role_capabilities`
-- grants — a recorded decision each time, the same as `employee_departments`
-- itself, never an auto-derivation from the department row alone. `roles` and
-- `capabilities` already work this way: 0046 added two roles by hand, and
-- 0123 said of `departments` itself, "a department is added when a department
-- is added."
--
-- ── ORDER: BEFORE THE AGENT CHECK, NOT AFTER ────────────────────────────────
--
-- docs/ARCHITECTURE_DECISION.md's diagram numbers department ① and agent ②.
-- Applied to `resolveIdentityFromContext` in lib/brain/access.ts: the new
-- `department_not_permitted` branch is checked BEFORE the existing
-- `agent_not_permitted` branch, both still before the final suspended
-- fallback. Reasoning, not habit: once Phase F has more than one department,
-- someone whose department access is refused needs "you may not ask
-- Maintenance anything", not "your role does not reach MIRA specifically" —
-- the second sentence sends them to fix one agent's grant when the actual gap
-- is department-wide, exactly the wrong-reason-for-the-right-refusal trap
-- CLAUDE.md already records for `eval:mention-gate`.
--
-- Both branches share the SAME guard the existing one already uses —
-- `capabilities.size > 0` — because `department.maintenance`, like every
-- capability, comes from `role_capabilities`, and `suspended` holds zero rows
-- there (0029: "'suspended' deliberately gets none"). Without the guard a
-- suspended person would be told "you may not ask Maintenance" instead of the
-- correct, more actionable `suspended` — the exact misdirection 15.3.3 already
-- fixed once for the agent-level check.
--
-- ── BEHAVIOUR-PRESERVING ON THE DAY IT LANDS, THE WAY 0108 AND 0117 WERE ────
--
-- The seed grants `department.maintenance` to every role except `suspended` —
-- the identical 8 roles `role_assistants` already grants mira to. Measured:
-- that seed covers 121 of 126 active employees, and 121 is exactly how many
-- reach mira via level 2 today. Gap: zero. Nobody who can ask MIRA today loses
-- that on the day this lands; what changes is that the permission is now a
-- real, separately-checked fact instead of an accident of level 2 being broad.
--
-- `ALL_CAPABILITIES` in lib/brain/access.ts (the service-caller exemption and
-- the allow_all unknown-person grant) gains the new key too, in the same
-- change — otherwise n8n, Dify and the eval suite would newly fail a gate
-- they passed yesterday, which is the regression this paragraph exists to
-- prevent.
--
-- ── assistants.department_key: NULLABLE, BACKFILLED, THEN NOT NULL ──────────
--
-- The exact shape 0123 used for `connections.scope`: existing rows get the
-- value they already had in practice, and a NEW agent cannot be registered
-- without declaring which department owns it. No default — a `default
-- 'maintenance'` would make every future agent Maintenance's by omission,
-- which is `isExternalDomain()`'s lesson pointed at a new column: absence has
-- to refuse, never inherit the permissive case.
--
-- ── FAIL DIRECTION ────────────────────────────────────────────────────────
--
-- `employee_reaches_department()` returns FALSE — never NULL, never an error —
-- for anything it cannot establish: an unknown assistant key, an assistant
-- with no department (cannot happen once the column is NOT NULL, guarded
-- anyway), or a person whose capabilities lack the department key. Mirrors
-- `employee_reaches_assistant()`'s exact contract (0108). The NULL-vs-FALSE
-- distinction that matters is in `reaches_department` on the jsonb: NULL only
-- when no agent was named at all, exactly like `reaches_assistant` — see 0113.
--
-- ── ONE DEFINITION, CALLED BY THE COMPOSITE, NOT RESTATED ───────────────────
--
-- `resolve_access_context()` calls `employee_reaches_department(w.id,
-- p_assistant_key)` the same way it already calls `employee_reaches_assistant`
-- — a fresh call inside the composite rather than a hand-inlined CTE reusing
-- `caps`, which would be a second copy of the rule sitting next to the
-- function version. That costs `employee_capabilities()` being evaluated
-- twice per request (once for `caps`, once inside the new function) — CPU
-- inside one Postgres execution, not a second network round trip, so it does
-- not touch 16.B.16.4's actual subject. `probe:sources` and
-- `probe:access-context` already accepted the identical trade for
-- `employee_reaches_assistant`.

-- ---------------------------------------------------------------------------
-- 1. The capability. First of its class — 'department.' || departments.key is
--    the naming convention for whichever comes next.
-- ---------------------------------------------------------------------------
insert into capabilities (key, label, description, sort_order) values
  ('department.maintenance', 'Ask Maintenance',
   'May address the Maintenance department''s agents (MIRA today) at all. Separate from being a member of the department (employee_departments, row visibility) and from a role reaching one specific agent (role_assistants).',
   5)
on conflict (key) do nothing;

-- Behaviour-preserving seed: every role except suspended — the identical set
-- role_assistants already grants mira to. Measured 2026-08-24: covers 121 of
-- 126 active employees, matching level 2's own reach exactly.
insert into role_capabilities (role_key, capability_key)
select r.key, 'department.maintenance'
  from roles r
 where r.key <> 'suspended'
on conflict do nothing;

comment on column capabilities.key is
  'Human-level permission groups. A department.<key> row is level 1 (16.B.11) — may this person address this department''s agents at all — distinct from employee_departments (row visibility, 0123) and role_assistants (may this role reach this ONE agent, 0108).';

-- ---------------------------------------------------------------------------
-- 2. Which department owns each agent. Nullable, backfilled, then NOT NULL
--    with no default — 0123's exact shape for connections.scope.
-- ---------------------------------------------------------------------------
alter table assistants
  add column if not exists department_key text references departments(key) on delete restrict;

update assistants set department_key = 'maintenance' where key = 'mira' and department_key is null;

alter table assistants alter column department_key set not null;

comment on column assistants.department_key is
  '16.B.11. The department this agent belongs to — the OWNER checked by employee_reaches_department() before this agent''s own role_assistants grant is even consulted. NOT NULL with NO DEFAULT: a new agent cannot be registered without declaring it, the same discipline connections.scope (0123) applies to a new data source.';

-- ---------------------------------------------------------------------------
-- 3. THE RULE, in one place, called by the composite and by the probe
-- ---------------------------------------------------------------------------
create or replace function public.employee_reaches_department(
  p_employee_id   uuid,
  p_assistant_key text
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.assistants a
     where a.key = p_assistant_key
       and a.department_key is not null
       and exists (
         select 1
           from public.employee_capabilities(p_employee_id) c
          where c.capability_key = 'department.' || a.department_key
       )
  );
$$;

revoke all on function public.employee_reaches_department(uuid, text) from public;
revoke all on function public.employee_reaches_department(uuid, text) from anon;
revoke all on function public.employee_reaches_department(uuid, text) from authenticated;
grant execute on function public.employee_reaches_department(uuid, text) to service_role;

comment on function public.employee_reaches_department(uuid, text) is
  '16.B.11 level 1. Does this employee hold ask-permission on the DEPARTMENT that owns this agent — as opposed to employee_reaches_assistant(), which checks reach to the agent itself, and department_row_visible()/employee_department_keys() (0123), which govern ROW visibility inside the knowledge corpus and say nothing about whether the agent may be addressed at all. Returns FALSE for anything it cannot establish: unknown assistant, no department on the assistant, capability not held. service_role only — Supabase grants EXECUTE to anon and authenticated BY NAME, so revoking PUBLIC alone leaves a definer function reachable with the browser key (0116, then ten more in 0120).';

-- ---------------------------------------------------------------------------
-- 4. The composite gains the department check and no round trip
-- ---------------------------------------------------------------------------
--
-- Byte-for-byte 0117's version, with one new key on the returned jsonb. Same
-- discipline 0117 stated for its own change: a key nobody reads would be the
-- exact defect this item exists to fix, recreated one field over — so
-- lib/brain/access.ts consumes `reaches_department` in the SAME change that
-- adds it here.
create or replace function public.resolve_access_context(
  p_lark_open_id  text default null,
  p_email         text default null,
  p_assistant_key text default null,
  p_channel_key   text default null
)
returns jsonb
language sql
stable
security definer
set search_path = public
as $fn$
-- >>> BODY — extracted verbatim by apps/web/scripts/probe-access-context.mjs,
-- the same way probe-sources.mjs extracts 0117's. The probe runs THIS text, so
-- a probe that passes is a statement about the migration and not a copy. >>>
with by_open_id as (
  select e.id, e.full_name, e.email, e.role_key, e.is_super_admin
    from public.employees e
   where coalesce(p_lark_open_id, '') <> ''
     and e.lark_open_id = p_lark_open_id
     and e.active
   limit 1
),
by_email as (
  select e.id, e.full_name, e.email, e.role_key, e.is_super_admin
    from public.employees e
   where not exists (select 1 from by_open_id)
     and coalesce(p_email, '') <> ''
     and e.id = (select public.employee_by_email(p_email))
     and e.active
   limit 1
),
who as (
  select * from by_open_id
  union all
  select * from by_email
),
caps as (
  select distinct c.capability_key
    from who w
    cross join lateral public.employee_capabilities(w.id, p_channel_key) as c
),
tools as (
  select distinct t.tool_name
    from public.assistant_permitted_tools(p_assistant_key) t
   where t.capability_key in (select capability_key from caps)
)
select jsonb_build_object(
  'employee', (select to_jsonb(w) from who w),
  'capabilities', coalesce(
    (select jsonb_agg(c.capability_key order by c.capability_key) from caps c), '[]'::jsonb),
  'reaches_assistant', case
    when coalesce(p_assistant_key, '') = '' then null
    else (select public.employee_reaches_assistant(w.id, p_assistant_key) from who w)
  end,
  -- 16.B.11 level 1. Same NULL-vs-FALSE contract as reaches_assistant: NULL
  -- only when no agent was named at all, FALSE for every other refusal shape.
  'reaches_department', case
    when coalesce(p_assistant_key, '') = '' then null
    else (select public.employee_reaches_department(w.id, p_assistant_key) from who w)
  end,
  'tool_names', coalesce(
    (select jsonb_agg(t.tool_name order by t.tool_name) from tools t), '[]'::jsonb)
)
-- <<< BODY <<<
$fn$;

revoke all on function public.resolve_access_context(text, text, text, text) from public;
revoke all on function public.resolve_access_context(text, text, text, text) from anon;
revoke all on function public.resolve_access_context(text, text, text, text) from authenticated;
grant execute on function public.resolve_access_context(text, text, text, text) to service_role;

comment on function public.resolve_access_context(text, text, text, text) is
  '16.B.16.4, bounded by sources in 16.B.12, gated by department in 16.B.11. Everything the request path needs to decide whether somebody may be answered, in ONE round trip: who they are, their effective capabilities, whether they may address the named agent''s owning DEPARTMENT at all, whether their role reaches the agent itself, and which of the agent''s tools they may be offered. It REPORTS; lib/brain/access.ts DECIDES — the refusal ORDER (resolver error, then department_not_permitted, then agent_not_permitted, then suspended) is load-bearing and lives there, not here. reaches_department and reaches_assistant are both NULL when no agent was named. service_role only, with anon and authenticated revoked by name.';

-- ---------------------------------------------------------------------------
-- 5. Assert what this migration is actually FOR
-- ---------------------------------------------------------------------------
--
-- Two ways this can land and look applied while doing nothing: the capability
-- seeded but never referenced by the new function, or the new function never
-- referenced by the composite. Both checked rather than left to a reader —
-- 0126's own precedent for exactly this shape of self-check.
do $$
declare
  body            text;
  n_seeded_roles  int;
  n_covered       int;
  n_no_department int;
begin
  select p.prosrc into body
    from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname = 'employee_reaches_department';
  if body is null or position('department.' in body) = 0 then
    raise exception '0129: employee_reaches_department does not reference the department.<key> capability shape — it would be decorative.';
  end if;

  select p.prosrc into body
    from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname = 'resolve_access_context';
  if position('employee_reaches_department' in body) = 0 then
    raise exception '0129: resolve_access_context does not call employee_reaches_department. The column and the function would both be decorative, which is the defect this item exists to fix.';
  end if;

  select count(*) into n_seeded_roles
    from role_capabilities where capability_key = 'department.maintenance';
  if n_seeded_roles <> (select count(*) from roles where key <> 'suspended') then
    raise exception '0129: department.maintenance is granted to % roles, expected every role except suspended (%).',
      n_seeded_roles, (select count(*) from roles where key <> 'suspended');
  end if;

  -- Behaviour-preserving: the seed must cover at least as many active people
  -- as role_assistants already grants mira to. Strictly fewer would be this
  -- item's own regression, on the day it lands, over real staff.
  select count(*) into n_covered
    from employees e
   where e.active
     and (e.is_super_admin or exists (
       select 1 from role_capabilities rc
        where rc.role_key = e.role_key and rc.capability_key = 'department.maintenance'));
  if n_covered < (
    select count(*) from employees e
     where e.active
       and (e.is_super_admin or exists (
         select 1 from role_assistants ra
          where ra.role_key = e.role_key and ra.assistant_key = 'mira'))
  ) then
    raise exception '0129: the department.maintenance seed covers fewer active employees (%) than role_assistants already grants mira to. That is a regression, not a gate.', n_covered;
  end if;

  select count(*) into n_no_department from assistants where department_key is null;
  if n_no_department <> 0 then
    raise exception '0129: % assistant(s) have no department_key after backfill.', n_no_department;
  end if;
end $$;
