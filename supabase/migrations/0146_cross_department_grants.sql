-- 0146 — §16.F.7. Cross-department access as a capability, granted and
-- logged.
--
-- ── WHAT WAS TRUE BEFORE THIS, MEASURED LIVE ON v2, 2026-08-25 ──────────────
--
--   departments                    1 row    'maintenance', active
--   capabilities like 'department%'  1 row  'department.maintenance' (0129 —
--                                            level 1, ASK the department's
--                                            agents. A different question
--                                            from this migration's, see below)
--   employee_departments           8 rows   all role_backfill, all maintenance
--   active, non-super-admin employees NOT in employee_departments: 117 of 125
--   knowledge_documents with a department_key: 15; unpublished (shared_at
--     null) and not soft-deleted: 0
--   roles: super_admin, support, sales, viewer, suspended, maintenance,
--     project_manager, digital_marketing, staff — 'sales' exists as a role,
--     the item's own illustrative example, with (per 0132's already-measured
--     precedent for project_manager) no reason to expect any real member yet
--
-- Exactly one department exists. The item's own example question — "which
-- maintenance clients has Sales quoted" — has no second department to reach
-- INTO today, the identical shape 0131 shipped `assistant_links` empty
-- against: "the day a second agent is registered, a real edge is a data
-- change here, not a schema change." Applied here: the day a second
-- department is registered (16.F.5, explicitly a separate, later item — not
-- this lane's to build), a real grant is a data change (one
-- `employee_adjustments` row), not a schema change. What ships now is the
-- MECHANISM, proven against a constructed case, matching 0129's and 0132's
-- own honest scoping — not a production-ready Sales-into-Maintenance feature,
-- because there is no Sales data to be honest about yet.
--
-- Zero knowledge_documents are currently unpublished-and-department-owned, so
-- there is also no REAL row today that this migration's grant would newly
-- reveal to anyone. The probe constructs one, inside a rolled-back
-- transaction — the same discipline `mistakes-probe.mjs` used the
-- immediately preceding wave.
--
-- ── THIS IS A DIFFERENT AXIS FROM 0129's `department.<key>`, ON PURPOSE ─────
--
-- 0129 built LEVEL 1 — "may this person address the named department's AGENTS
-- at all" — and its own header is explicit that this is a different question
-- from row visibility: *"department_row_visible()/employee_department_keys()
-- (0123), which govern ROW visibility inside the knowledge corpus and say
-- nothing about whether the agent may be addressed at all."*
--
-- 16.F.7 is the second half of that same sentence: ROW visibility, when the
-- default (own department's rows, plus whatever is published) is not enough
-- and a named person needs to see a SPECIFIC other department's unpublished
-- data. That is `employee_department_keys()` (0123) and `department_row_visible()`
-- (0123), not `employee_reaches_department()` (0129) — this migration touches
-- the first pair and leaves the ask-gate alone entirely.
--
-- The two capabilities LOOK similar (`department.maintenance` vs
-- `department.read.maintenance`) and mean different things, so they are
-- named to read that way side by side rather than sharing one prefix that
-- would make a console list ambiguous about which is which.
--
-- ── THE MECHANISM CLASS: A CAPABILITY, COMPOSING, NOT A FOURTH GATE ─────────
--
-- 0129's own header already made this case once and it applies again
-- unchanged: `department.<key>` is a capability rather than a new join table
-- because this schema already has a mechanism for exactly this shape —
-- `capabilities` -> `role_capabilities` -> `employee_adjustments`, resolved
-- once by `employee_capabilities()` (0029) and never reimplemented. Building
-- a parallel `department_grants` table with its own grant/deny/channel
-- columns would be a second copy of `employee_adjustments`, the exact
-- `readFixtureDates()` shape this repo keeps re-finding.
--
-- So `department.read.maintenance` is a CAPABILITY. Composing it costs
-- nothing new:
--
--   * a super admin already holds it by construction
--     (`employee_capabilities()`'s `is_super_admin` branch) — and
--     independently, `employee_department_keys()` already unions in every
--     department for a super admin directly (0123), so this migration adds
--     no super-admin special case at all, unlike 0123 which had to union one
--     in by hand for the base case;
--   * `employee_adjustments` already supports a per-person grant OR deny on
--     any capability key with a reason and a `created_by`, so "grant Jane
--     read access into Sales' private corpus" is one row against an EXISTING
--     table, and "deny it again" is the identical mechanism `employee_capabilities()`
--     already resolves with deny beating grant — inherited for free, not
--     re-proven per capability;
--   * `/admin/roles` already renders every `capabilities` row as a per-role
--     checkbox and `/admin/people` already renders every capability as a
--     per-person grant/deny control, so this is admin-editable with no new
--     UI code, the same free win 0129 named for its own capability.
--
-- **Exactly what "the resolver" in the roadmap text means, stated precisely**:
-- "role capabilities, grants, minus denies, deny wins" is `employee_capabilities()`
-- verbatim (0029). This migration adds ONE new capability key to that
-- vocabulary and ONE new place that key is consulted
-- (`employee_department_keys()`, below) — it does not add a second resolver
-- implementation anywhere.
--
-- ── SEEDED TO NOBODY, BY ROLE OR BY PERSON — THAT IS THE "EXPLICIT" IN THE ──
-- ── ITEM'S OWN TEXT, NOT AN OVERSIGHT ────────────────────────────────────────
--
-- 0129 seeded `department.maintenance` to every non-suspended role, because
-- that was BEHAVIOUR-PRESERVING — it recorded a reach 121 of 126 people
-- already had through level 2. This capability has no such precedent to
-- preserve: nobody has ever had cross-department row visibility, because
-- there has only ever been one department. So the correct seed is zero rows
-- in `role_capabilities`, verified below — "anything wider than shared + own
-- is an EXPLICIT grant" means explicit per person (or, if Rupash later
-- chooses, per role, since the mechanism does not care which table the
-- capability arrives through) — never a default anyone starts with,
-- including via a role that currently reaches everything else.
--
-- ── THE GRANT-ONLY SET, SPLIT OUT, BECAUSE "GRANTED" AND "LOGGED" NEED TO ───
-- ── AGREE ON WHAT COUNTS AS A CROSSING ───────────────────────────────────────
--
-- `employee_department_keys()` (below) unions membership, super-admin span,
-- and the new grant into ONE set, on purpose — every consumer of that
-- function (`department_row_visible()`, and through it `search_knowledge()`,
-- 0126) needs the union, not the parts. But "log every cross-department
-- ACCESS" needs to tell the parts apart: a row visible because someone is a
-- member of its department is not a boundary crossing and logging it would
-- make the log noise, not signal. So `employee_cross_department_grants()`
-- returns ONLY the third branch — departments reachable through this
-- capability and NOT through membership or super-admin span — so a caller
-- that already has a row's `department_key` can decide "was this visible
-- because of the grant" with one set-membership check, never by re-deriving
-- `employee_department_keys()`'s own union logic a second time.
--
-- ── LOGGING: A NEW FUNCTION THAT CALLS THE EXISTING ONE, NOT A NEW TABLE ────
--
-- `admin_record_audit()` (0076) already does exactly one thing — insert one
-- row into `audit_logs`, atomically, from inside a SECURITY DEFINER function
-- — and every admin-console mutation already goes through it or through
-- `admin_audited_write()`, which calls it. `log_cross_department_access()`
-- below is a thin wrapper naming the READ-time shape of the same call:
-- actor is always the employee whose grant fired (this item is about a
-- PERSON's reach, never an agent's — see 16.B.13/`assistant_links`, a
-- different axis, untouched here), `action = 'cross_department_access'` (a
-- new value in the same free-text column `admin_audited_write` already
-- writes 'create'/'update'/'delete'/'ai_action_executed' into — no CHECK
-- constraint exists on `audit_logs.action` to widen), `before`/`after` both
-- null because nothing was mutated, and `metadata` carries the department key
-- and channel so a future admin screen can filter by either without parsing
-- prose. The self-check below asserts this function's body actually calls
-- `admin_record_audit` rather than opening a second `insert into audit_logs`
-- — the exact decorative-column failure this repo has shipped more than once
-- (`client.money`, `model_providers.status`, three `channels.config` keys).
--
-- Deliberately NOT called from inside `department_row_visible()` or
-- `employee_department_keys()` themselves. Both are `stable`, called once PER
-- CANDIDATE ROW inside `search_knowledge()`'s ranking query (0126: "called
-- inside BOTH the strict and the loose pass") — an insert fired from there
-- would run once per candidate considered, not once per row actually
-- returned to the asker, turning "every cross-department access is logged"
-- into "every cross-department row this query merely looked at is logged",
-- which is not the same claim and would make the log unusable long before it
-- would make it wrong. Logging stays an explicit, separate step the CALLER
-- takes once it knows which rows actually reached the answer — the same
-- split as `resolveIdentityFromContext` deciding while `resolve_access_context`
-- only reports, one level further out.
--
-- ── THE HONEST GAP THIS INHERITS, NOT ONE IT INTRODUCES ─────────────────────
--
-- `search_knowledge()`'s own migration already named the gap this item runs
-- into: *"p_employee_id — no caller passes an identity yet"* (0126), repeated
-- for the closely related 16.B.14 ABAC mechanism at 16.B.14.8: *"this does
-- not yet reach the live reasoner loop... wiring the reasoner itself is a
-- named follow-up."* Measured again here, live, 2026-08-25: MIRA's
-- `knowledge_search` tool call and the admin console's `test_search` action
-- (`app/api/admin/knowledge/route.ts`) both still call `search_knowledge`
-- with no third argument, i.e. `p_employee_id = null` always. So today,
-- nothing on the real answering path can exercise EITHER `department_row_visible()`'s
-- membership branch OR this migration's new grant branch by identity — every
-- live call sees the published-only floor regardless of who is asking. That
-- is not a gap this migration opens; it is the SAME gap 0126 and 16.B.14
-- already carry, inherited rather than fixed, because fixing it means
-- threading a real employee id through `reasoner.ts` and
-- `app/api/brain/ask/route.ts` — explicitly out of this item's scope (the
-- lane brief says stay off `assistant_links`/agent-to-agent, and this file
-- does not touch the reasoner either). The mechanism is proven directly
-- against the real database, the same way `pm-scope-probe.mjs` already
-- proved 16.B.14 directly, bypassing the reasoner.

-- ---------------------------------------------------------------------------
-- 1. The capability. Zero role_capabilities rows — explicit means explicit.
-- ---------------------------------------------------------------------------
insert into capabilities (key, label, description, sort_order) values
  ('department.read.maintenance', 'Read Maintenance (cross-department)',
   'See Maintenance-owned rows that have not been published company-wide -- the SAME grant a Maintenance department member gets by belonging to it, held instead by an explicit person-level (or role-level) grant. Separate from department.maintenance (0129, "may ADDRESS Maintenance agents at all") and from employee_departments (0123, membership). Composes with employee_department_keys(). Seeded to no role and no person: shared-plus-own is the default, this is the explicit wider case.',
   6)
on conflict (key) do nothing;

comment on column capabilities.key is
  'Human-level permission groups. A department.<key> row (0129) is level 1 -- may this person address this department''s agents at all. A department.read.<key> row (0146, 16.F.7) is a DIFFERENT axis -- may this person see THIS department''s unpublished, owned ROWS, composing with employee_department_keys()/department_row_visible() (0123) rather than with the ask-gate. Distinct from employee_departments (row-visibility MEMBERSHIP, 0123) and role_assistants (may this role reach this ONE agent, 0108). The next department adds its own department.<key> AND department.read.<key> rows, in the same migration that seeds its departments row -- the same convention 0129 already established for the first of the pair.';

-- ---------------------------------------------------------------------------
-- 2. THE GRANT -- employee_department_keys() gains a third branch, composing
--    with employee_capabilities() rather than restating its resolver logic.
--    Byte-for-byte 0123's first two branches; only the third is new.
-- ---------------------------------------------------------------------------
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
   where ed.employee_id = p_employee_id
  union
  -- 16.F.7. An explicit cross-department GRANT: composes with
  -- employee_capabilities() (0029) -- role_capabilities and employee_adjustments
  -- grants minus denies, deny wins -- rather than a parallel check. A person
  -- whose grant was denied (employee_adjustments effect='deny') simply never
  -- gets this capability_key back from employee_capabilities(), so this
  -- branch contributes nothing for them; no separate deny-handling needed
  -- here.
  select d.key
    from public.departments d
   where d.status = 'active'
     and exists (
       select 1 from public.employee_capabilities(p_employee_id) c
        where c.capability_key = 'department.read.' || d.key
     );
$$;

revoke all on function public.employee_department_keys(uuid) from public;
revoke all on function public.employee_department_keys(uuid) from anon;
revoke all on function public.employee_department_keys(uuid) from authenticated;
grant execute on function public.employee_department_keys(uuid) to service_role;

comment on function public.employee_department_keys(uuid) is
  '16.B.11 level 1, extended 16.F.7 (0146). Every active department a person may see the unpublished rows of: a super admin spans all of them; a member of employee_departments gets their own; and -- new in 0146 -- anyone holding the department.read.<key> capability (role_capabilities and employee_adjustments grant minus deny, via employee_capabilities()) gets that department too, without being a member of it. Callers needing ONLY the grant-sourced subset (e.g. to decide whether a specific access is loggable as a cross-department event) should call employee_cross_department_grants() instead of re-deriving this union. service_role only.';

-- ---------------------------------------------------------------------------
-- 3. THE GRANT, ISOLATED -- so "was this visible via the grant" is one
--    set-membership check, not a re-derivation of the union above.
-- ---------------------------------------------------------------------------
create or replace function public.employee_cross_department_grants(p_employee_id uuid)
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
       select 1 from public.employee_capabilities(p_employee_id) c
        where c.capability_key = 'department.read.' || d.key
     );
$$;

revoke all on function public.employee_cross_department_grants(uuid) from public;
revoke all on function public.employee_cross_department_grants(uuid) from anon;
revoke all on function public.employee_cross_department_grants(uuid) from authenticated;
grant execute on function public.employee_cross_department_grants(uuid) to service_role;

comment on function public.employee_cross_department_grants(uuid) is
  '16.F.7 (0146). ONLY the departments this person reaches through an explicit department.read.<key> capability -- never through employee_departments membership or super-admin span. Deliberately narrower than employee_department_keys(), which unions all three: this function exists so a caller holding a row''s department_key can decide whether the GRANT specifically made a row visible (loggable as a cross-department access) versus the person already belonging there (not a boundary crossing, not loggable) with one set-membership check. service_role only.';

-- ---------------------------------------------------------------------------
-- 4. LOGGED -- a thin wrapper over admin_record_audit() (0076), never a
--    second insert path into audit_logs.
-- ---------------------------------------------------------------------------
create or replace function public.log_cross_department_access(
  p_employee_id   uuid,
  p_department_key text,
  p_entity_table  text,
  p_entity_id     text,
  p_channel_key   text default null
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  if p_employee_id is null or p_department_key is null or p_entity_table is null or p_entity_id is null then
    raise exception 'log_cross_department_access: employee_id, department_key, entity_table and entity_id are all required -- a cross-department access event is always about a specific person reading a specific row.';
  end if;

  -- Reuses admin_record_audit() (0076) verbatim -- the SAME function every
  -- admin-console mutation writes its audit row through -- rather than a
  -- second insert into audit_logs. Asserted below rather than trusted.
  v_id := public.admin_record_audit(
    'employee',
    p_employee_id::text,
    p_entity_table,
    p_entity_id,
    'cross_department_access',
    null,
    null,
    jsonb_build_object(
      'department_key', p_department_key,
      'channel_key', p_channel_key,
      'via', 'department.read.' || p_department_key
    )
  );
  return v_id;
end;
$$;

revoke all on function public.log_cross_department_access(uuid, text, text, text, text) from public;
revoke all on function public.log_cross_department_access(uuid, text, text, text, text) from anon;
revoke all on function public.log_cross_department_access(uuid, text, text, text, text) from authenticated;
grant execute on function public.log_cross_department_access(uuid, text, text, text, text) to service_role;

comment on function public.log_cross_department_access(uuid, text, text, text, text) is
  '16.F.7 (0146). Records one cross-department READ: this employee, exercising a department.read.<key> grant, was shown this row. Wraps admin_record_audit() (0076) rather than inserting into audit_logs a second way. Deliberately NOT called from department_row_visible()/employee_department_keys() themselves (both stable, called once per CANDIDATE row inside search_knowledge()''s ranking) -- the caller who knows which rows actually reached the answer calls this once per such row, matching resolveIdentityFromContext deciding while resolve_access_context only reports. No live caller does yet: search_knowledge() has no caller passing p_employee_id today (0126, 16.B.14.8''s same named gap) -- this ships as the ready primitive, proven directly in scripts/cross-department-grant-probe.mjs, for the day that gap closes.';

-- ---------------------------------------------------------------------------
-- 5. Assert what this migration is actually FOR -- the 0126/0129/0131/0132
--    shape: a decorative column or an inert function reads as shipped and
--    changes nothing, so each load-bearing claim above is checked, not
--    trusted.
-- ---------------------------------------------------------------------------
do $$
declare
  body              text;
  n_role_seed       int;
  n_departments     int;
  n_cap             int;
begin
  select count(*) into n_cap from capabilities where key = 'department.read.maintenance';
  if n_cap <> 1 then
    raise exception '0146: capabilities.department.read.maintenance was not inserted.';
  end if;

  -- Explicit means explicit: zero role_capabilities rows for this capability.
  -- Unlike 0129's department.maintenance (seeded broadly, behaviour-preserving
  -- for an existing reach), this capability has no prior reach to preserve --
  -- nobody has ever had cross-department row visibility. A non-zero seed here
  -- would be "anything wider is an explicit grant" broken in the very
  -- migration that states the rule.
  select count(*) into n_role_seed from role_capabilities where capability_key = 'department.read.maintenance';
  if n_role_seed <> 0 then
    raise exception '0146: department.read.maintenance must be granted to nobody by default -- found % role_capabilities row(s). This capability is an explicit per-grant, never a role-wide default.', n_role_seed;
  end if;

  select p.prosrc into body
    from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname = 'employee_department_keys';
  if body is null or position('department.read.' in body) = 0 then
    raise exception '0146: employee_department_keys does not reference the department.read.<key> capability shape -- the grant would be decorative.';
  end if;
  if position('employee_capabilities' in body) = 0 then
    raise exception '0146: employee_department_keys does not call employee_capabilities -- the grant branch would be a second, parallel resolver rather than composing with the existing one.';
  end if;

  select p.prosrc into body
    from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname = 'employee_cross_department_grants';
  if body is null or position('employee_capabilities' in body) = 0 then
    raise exception '0146: employee_cross_department_grants does not call employee_capabilities -- it would be a second, parallel resolver.';
  end if;

  select p.prosrc into body
    from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname = 'log_cross_department_access';
  if body is null or position('admin_record_audit' in body) = 0 then
    raise exception '0146: log_cross_department_access does not call admin_record_audit -- it would be a second audit-log write path rather than reusing the one this repo already has.';
  end if;

  -- Asserted as a fact about TODAY (departments holds one row), the same way
  -- 0131 asserted assistants held exactly one row before shipping
  -- assistant_links empty -- not a permanent invariant. If this fires, 16.F.5
  -- has landed and this migration's own "no second department to grant reach
  -- INTO yet" framing needs re-reading, not silencing.
  select count(*) into n_departments from departments where status = 'active';
  if n_departments <> 1 then
    raise exception '0146: this migration''s own header claims exactly one active department exists today (maintenance); found %. The scope described here may no longer be the honest state -- re-read before assuming it still is.', n_departments;
  end if;
end $$;
