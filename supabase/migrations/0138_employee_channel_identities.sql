-- 0138 — §16.D.4. A per-channel identity table: employee x channel_kind x
-- external_id — because the trigger already fired.
--
-- ── THE INCIDENT THIS ITEM NAMES, CONFIRMED LIVE RATHER THAN RECALLED ───────
--
-- CLAUDE.md already tells this story once, about the BOT's own open_id
-- (eval:mention-gate hardcoding v1 MIRA's id and failing for the wrong
-- reason). `channel-identity-measure.mjs` finds the identical shape on the
-- PEOPLE side, in this same database, right now:
--
--     employees.is_super_admin = true, active = true  (Rupash)
--     open_id seeded in 0029 (v1's app, cli_aaf5e328dc389ee6):
--         ou_e8d9cdaf7c42935ad735b4a824876e92
--     live open_id today (v2's app, MIRA 2.0, cli_aa0cc727d379ded2):
--         ou_ec2266a8c6f74d23a0de8064011541c0
--
-- Different values. The row drifted silently the moment this deployment's
-- Lark app changed, and it was `sync-lark-users.mjs`'s OWN email-fallback
-- re-match (its comment: "open_id is scoped to the APP, not the tenant ...
-- pointing this repo at a second app therefore changes all 126 ids at once")
-- that repaired it on a later run — not the schema, which still has nowhere
-- to RECORD that an app changed under it. A single flat column overwrites its
-- only copy of the old value the moment the sync corrects it: no history, no
-- second slot for a second channel kind, and no way to tell "this open_id is
-- current" from "this open_id was issued by an app that no longer exists"
-- without cross-referencing a live Lark call by hand.
--
-- ── MEASURED FIRST, ON v2, 2026-08-24 (npm run channel-identity:measure) ────
--
--     employees                          126, all active
--     carrying a lark_open_id today       126  (100%)
--     duplicate open_ids                    0  (0029's UNIQUE constraint holds)
--     rows a straight backfill creates     126
--
-- Behaviour-preserving by construction: every employee who resolves via
-- `employees.lark_open_id` today has exactly one row to migrate, no collision
-- is possible (the column has carried a UNIQUE constraint since 0029), and the
-- new table is populated from exactly the values the live column holds right
-- now — not reconstructed, not re-derived.
--
-- ── WHY THE COLUMN IS NOT DROPPED IN THIS MIGRATION ──────────────────────────
--
-- `grep -rln lark_open_id apps/web` names 22 files. At least six read
-- `employees.lark_open_id` directly and sit outside 16.D.4's file ownership:
-- lib/brain/channels.ts (superAdminOpenIds — the Lark DM allowlist),
-- lib/brain/escalation.ts, app/api/integrations/lark/webhook/route.ts,
-- app/api/admin/people/route.ts (the admin console's OWN write path — the one
-- other place besides sync-lark-users.mjs that can set this column),
-- app/admin/people/** and app/api/admin/export/route.ts. Dropping the column
-- would break every one of them inside a migration scoped not to touch any of
-- them. So: KEPT, still written by both the sync and the admin console exactly
-- as before, deprecated in favour of the new table as what the live
-- RESOLUTION path prefers — the same staged retirement `resolveIdentityLegacy`
-- (0113) already uses for a schema/code change too large to land as one atomic
-- cutover. Delete the column once a release has passed with every one of those
-- six files migrated to the new table, in lanes of their own.
--
-- ── WHY MATCHING IS "NEW TABLE OR OLD COLUMN", NOT A REPLACEMENT ─────────────
--
-- Two live paths can currently SET `employees.lark_open_id`: sync-lark-users.mjs
-- (this migration teaches it to also write the new table) and the admin
-- console's people route (outside this lane, NOT taught to write the new table
-- today). Matching against the table alone would make an admin's hand
-- correction in /admin/people invisible to identity resolution the moment it
-- diverged from whatever the table last held — the "two copies of one rule"
-- shape CLAUDE.md already has scar tissue over (readFixtureDates(),
-- canonical-domain.mjs). Matching against BOTH can only ever resolve MORE
-- correctly than today, never less: the old column's checked path is
-- untouched, and the new table is additive on top of it.
--
-- ── THE FUTURE CHANNEL KINDS THIS DOES NOT HAVE TO BE REDESIGNED FOR ────────
--
-- `channel_kind` is a checked enum, not free text — the same choice
-- `capability_row_scopes.match_type` (0132) made and documented: "deliberately
-- a checked enum rather than free text, so a second strategy is an ADD
-- CONSTRAINT away, not a schema redesign — and so a typo fails at migration
-- time, not at question time." `channels.kind` (0029) already uses the
-- identical shape. Only 'lark' is live today; Slack and WhatsApp (Phase G,
-- LangBot) each add their OWN value to the check constraint and their OWN rows
-- when they exist — never a reason to widen this table's SHAPE, only its
-- permitted VALUES. Proven structurally in channel-identity-probe.mjs by
-- attempting an insert with an unrecognised kind and watching the schema
-- refuse it, the same proof department-gate-probe.mjs used for
-- assistants.department_key's NOT NULL.
--
-- ── RLS FROM CREATION (verz-supabase-rls-gap) ───────────────────────────────
--
-- This repo's single most-repeated real incident class: 0080 and 0105 both
-- exist because tables shipped without it and were live-readable through the
-- anon key shipped in every browser page load. Enabled in THIS migration,
-- matching every table since 0117.
--
-- ── `if not exists` / `on conflict` THROUGHOUT ──────────────────────────────
--
-- Matches 0129's and 0132's own choice, for the same reason: it lets
-- channel-identity-probe.mjs apply this file verbatim inside a rolled-back
-- transaction whether or not it has already been applied for real, rather than
-- erroring the moment it has.

create table if not exists employee_channel_identities (
  id           uuid primary key default gen_random_uuid(),
  employee_id  uuid not null references employees(id) on delete cascade,
  channel_kind text not null check (channel_kind in ('lark')),
  external_id  text not null check (length(trim(external_id)) > 0),
  -- Matches employee_emails.source (0031) exactly, for the same reason: a
  -- manual correction made in a future admin screen must be tellable apart
  -- from a value the sync wrote, even though nothing reads this column yet —
  -- the same "free to add now, costly later" call 0029 made for
  -- employee_adjustments.channel_key.
  source       text not null default 'manual' check (source in ('lark','manual')),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  -- One employee, one external id per channel kind — "can a person hold two
  -- different Lark open_ids at once" is almost certainly no, and 0029 already
  -- enforced exactly that (employees.lark_open_id text UNIQUE) for the single
  -- channel kind that has ever existed. Enforced structurally here, not by
  -- convention, so a future bug cannot silently attach a second identity.
  constraint employee_channel_identities_one_id_per_kind unique (employee_id, channel_kind),
  -- And the reverse: one external id names at most one employee per channel
  -- kind — the exact guarantee employees.lark_open_id's UNIQUE constraint gave
  -- the single-column version, carried forward rather than silently relaxed.
  constraint employee_channel_identities_one_owner_per_id unique (channel_kind, external_id)
);
create index if not exists idx_employee_channel_identities_employee
  on employee_channel_identities (employee_id);

do $$
begin
  if not exists (
    select 1 from pg_trigger
     where tgname = 'trg_set_updated_at' and tgrelid = 'employee_channel_identities'::regclass
  ) then
    create trigger trg_set_updated_at before update on employee_channel_identities
      for each row execute function set_updated_at();
  end if;
end $$;

comment on table employee_channel_identities is
  '16.D.4. Employee x channel_kind x external_id -- the identity a person is recognised by on ONE messaging surface. lark is the only live kind; Slack and WhatsApp (Phase G) each add a check-constraint value and real rows, never a schema change. Additive alongside employees.lark_open_id, not a replacement of it yet: six files outside this migration''s lane read that column directly (lib/brain/channels.ts, lib/brain/escalation.ts, the Lark webhook route, the admin people route/pages, the export route), so it stays live and still written by both sync-lark-users.mjs and the admin console. resolve_access_context() below matches against BOTH this table and the column, which can only resolve more correctly than before, never less.';

comment on column employee_channel_identities.channel_kind is
  'Checked enum, the same shape as channels.kind (0029) and capability_row_scopes.match_type (0132): a second kind is an ADD CONSTRAINT away, not a redesign. Only ''lark'' exists today.';

comment on column employee_channel_identities.external_id is
  'The id this channel issues for a person -- a Lark open_id today. Scoped to channel_kind, never assumed stable across an app change on that channel: this table is what lets that change be a data update instead of a silent staleness (see the migration header).';

alter table employee_channel_identities enable row level security;
drop policy if exists "employee_channel_identities readable by authenticated" on employee_channel_identities;
create policy "employee_channel_identities readable by authenticated"
  on employee_channel_identities for select to authenticated using (true);

-- ---------------------------------------------------------------------------
-- Backfill -- exactly what the live column holds today, nothing re-derived.
-- The ON CONFLICT branch only ever fires when this migration is re-applied
-- against a database where it already ran for real (channel-identity-probe.mjs,
-- or a genuine re-run) -- it re-syncs from the column rather than erroring,
-- matching every sync in this codebase treating a re-run as safe by design.
-- ---------------------------------------------------------------------------
insert into employee_channel_identities (employee_id, channel_kind, external_id, source)
select id, 'lark', lark_open_id, 'lark'
  from employees
 where lark_open_id is not null
on conflict (employee_id, channel_kind) do update
  set external_id = excluded.external_id, source = excluded.source
 where employee_channel_identities.external_id <> excluded.external_id;

-- ---------------------------------------------------------------------------
-- The resolver -- mirrors employee_by_email() (0031) one level down, "which
-- employee" narrowed to "which employee, on which channel". SECURITY DEFINER
-- and locked to service_role, UNLIKE employee_by_email's older invoker/
-- authenticated grant -- deliberately not copying that shape. Nothing in this
-- lane needs a browser session to call this directly, and the newer, stricter
-- convention every function since 0116/0120 documents applies: Supabase grants
-- EXECUTE to anon and authenticated BY NAME on every new function in public,
-- so revoking PUBLIC alone would leave an identity-resolving function callable
-- with the browser key.
-- ---------------------------------------------------------------------------
create or replace function public.employee_by_channel_identity(
  p_channel_kind text,
  p_external_id  text
)
  returns uuid
  language sql
  stable
  security definer
  set search_path = public
as $$
  select ci.employee_id
    from public.employee_channel_identities ci
    join public.employees e on e.id = ci.employee_id
   where ci.channel_kind = p_channel_kind
     and ci.external_id = p_external_id
     and e.active
   limit 1;
$$;

revoke all on function public.employee_by_channel_identity(text, text) from public;
revoke all on function public.employee_by_channel_identity(text, text) from anon;
revoke all on function public.employee_by_channel_identity(text, text) from authenticated;
grant execute on function public.employee_by_channel_identity(text, text) to service_role;

comment on function public.employee_by_channel_identity(text, text) is
  '16.D.4. The employee owning an external id on one channel kind, mirroring employee_by_email()''s shape one level down -- unlike that function, SECURITY DEFINER and service_role-only (see the CREATE statement''s comment for why the two differ). Returns null for an unrecognised (kind, id) pair. Called by resolve_access_context(), not restated inline, matching this file''s existing rule for employee_by_email/employee_reaches_assistant/employee_reaches_department: one definition, called by the composite.';

-- ---------------------------------------------------------------------------
-- resolve_access_context() gains the new match path -- byte-for-byte 0129's
-- version, with `by_open_id` now matching the table OR the legacy column.
-- Nothing else in the function changes: the argument list, the department
-- gate and the tool resolution are untouched from 0129.
-- ---------------------------------------------------------------------------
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
-- >>> BODY -- 0113 introduced this function and probe-access-context.mjs
-- extracts THAT version verbatim. 0129 and this migration each replace the
-- whole body in turn; channel-identity-probe.mjs (16.D.4) applies THIS FILE
-- verbatim, so what it proves is a statement about this migration, not a
-- transcription of it. >>>
with by_open_id as (
  -- Lark first: an open_id is exact, where an email can be absent or shared.
  -- Matches EITHER the legacy column OR the new per-channel table -- see the
  -- migration header for why this is a union, not a cutover: the admin
  -- console's people route can still set the column directly and is outside
  -- this lane's file ownership, so the column is not merely a fallback for
  -- rows the backfill missed, it is a second live write path this function
  -- must keep honouring.
  select e.id, e.full_name, e.email, e.role_key, e.is_super_admin
    from public.employees e
   where coalesce(p_lark_open_id, '') <> ''
     and e.active
     and (
       e.lark_open_id = p_lark_open_id
       or e.id = public.employee_by_channel_identity('lark', p_lark_open_id)
     )
   limit 1
),
by_email as (
  -- Through employee_by_email(), so an ALIAS resolves as well as a primary.
  -- Someone whose Lark account carries one address but who signs in to
  -- MIRA-Web with another would otherwise resolve to nobody.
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
  '16.B.16.4, bounded by sources in 16.B.12, gated by department in 16.B.11, matched against per-channel identity in 16.D.4. Everything the request path needs to decide whether somebody may be answered, in ONE round trip: who they are (lark_open_id OR employee_channel_identities, then email alias), their effective capabilities, whether they may address the named agent''s owning DEPARTMENT at all, whether their role reaches the agent itself, and which of the agent''s tools they may be offered. It REPORTS; lib/brain/access.ts DECIDES -- the refusal ORDER (resolver error, then department_not_permitted, then agent_not_permitted, then suspended) is load-bearing and lives there, not here. reaches_department and reaches_assistant are both NULL when no agent was named. service_role only, with anon and authenticated revoked by name.';

comment on column employees.lark_open_id is
  'The open_id MIRA actually receives on an event. NOT the same as lark_user_id, and open_ids are PER APP -- an id issued to a different Lark app matches nobody here. DEPRECATED as of 16.D.4 (migration 0138): resolve_access_context() now prefers employee_channel_identities (channel_kind=''lark'') and falls back to this column only as a second match path, kept because lib/brain/channels.ts, lib/brain/escalation.ts, the Lark webhook route, the admin people route/pages and the export route all still read it directly and sit outside 16.D.4''s file ownership. Still written by sync-lark-users.mjs and the admin console exactly as before. Delete this column once a release has passed with every direct reader moved to the new table.';

-- ---------------------------------------------------------------------------
-- Assert what this migration is actually FOR, in the migration -- 0129's own
-- precedent for exactly this shape: two ways this can land and look applied
-- while doing nothing (the table populated but never read by the live
-- function, or the backfill silently incomplete), both checked here rather
-- than left to a reader.
-- ---------------------------------------------------------------------------
do $$
declare
  body                 text;
  n_employees_with_id  int;
  n_table_rows         int;
  n_mismatch           int;
  spot_employee_id     uuid;
  spot_open_id         text;
  spot_resolved        uuid;
begin
  select p.prosrc into body
    from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname = 'resolve_access_context';
  if position('employee_by_channel_identity' in body) = 0 then
    raise exception '0138: resolve_access_context does not call employee_by_channel_identity -- the new table would be decorative, populated but never consulted by the live path.';
  end if;

  select count(*) into n_employees_with_id from employees where lark_open_id is not null;
  select count(*) into n_table_rows from employee_channel_identities where channel_kind = 'lark';
  if n_table_rows <> n_employees_with_id then
    raise exception '0138: backfill mismatch -- % employees carry lark_open_id, % rows landed in employee_channel_identities. These must be equal: the backfill is a straight copy of the live column, not a re-derivation.',
      n_employees_with_id, n_table_rows;
  end if;

  select count(*) into n_mismatch
    from employees e
    join employee_channel_identities ci on ci.employee_id = e.id and ci.channel_kind = 'lark'
   where ci.external_id <> e.lark_open_id;
  if n_mismatch <> 0 then
    raise exception '0138: % row(s) in employee_channel_identities disagree with employees.lark_open_id right after backfill -- the two must start in agreement.', n_mismatch;
  end if;

  select e.id, e.lark_open_id into spot_employee_id, spot_open_id
    from employees e where e.lark_open_id is not null and e.active limit 1;
  if spot_employee_id is not null then
    select public.employee_by_channel_identity('lark', spot_open_id) into spot_resolved;
    if spot_resolved is distinct from spot_employee_id then
      raise exception '0138: employee_by_channel_identity does not resolve a real employee (%) back to itself.', spot_employee_id;
    end if;
  end if;

  if not exists (
    select 1 from pg_class where relname = 'employee_channel_identities' and relrowsecurity
  ) then
    raise exception '0138: employee_channel_identities shipped without RLS enabled.';
  end if;
end $$;
