-- 0113 — §16.B.16.4. Permission resolution becomes ONE round trip.
--
-- ── THE MEASUREMENT THIS IMPLEMENTS ─────────────────────────────────────────
--
-- 16.B.16 measured the pre-model path of every question and found permission
-- resolution costs FOUR round trips (six on Lark, where the webhook resolves
-- the channel and /api/brain/ask resolves it again), at 301ms per production
-- round trip: 1,204ms against a 28.4s median answer, 4.23%.
--
-- 16.B.16.3 then proved that the WORK is nearly free and the TRIPS are the
-- entire price. Against an empty round trip on the same warm connection:
--
--     employee_capabilities() for ONE person             +7ms
--     a four-table PostgREST composite                   +8ms
--     the same resolver for ALL 126 employees, one trip  +24ms
--
-- So the fix is not a faster query. It is fewer questions.
--
-- ── WHAT IT COLLAPSES ───────────────────────────────────────────────────────
--
-- Five questions the request path asked separately, in three waves:
--
--     employees            by lark_open_id           wave 1
--     employee_by_email    + employees by id         wave 1 (email askers only)
--     employee_capabilities(id, channel)             wave 2  ] concurrent
--     employee_reaches_assistant(id, agent)          wave 2  ] (15.3.3)
--     assistant_tools joined to permissions          wave 3
--
-- become one. The function takes the LARK OPEN_ID rather than an employee id,
-- and that is the whole reason it is one trip instead of two: an id-taking
-- function still needs somebody to look the id up first.
--
-- Counted rather than claimed, by instrumenting the client in
-- `npm run probe:access-context`: 4 trips for an open_id asker, 5 for an email
-- asker, 1 after. `resolveChannel` is a further trip before either and is
-- unchanged; see below.
--
-- ── WHAT IT DELIBERATELY DOES NOT COLLAPSE ──────────────────────────────────
--
-- `channels` stays its own trip, and it stays FIRST. `resolveChannel` produces
-- the channel key that this function takes as an argument, and per-person
-- adjustments in `employee_adjustments` are scoped by it, so the order is a
-- data dependency rather than a habit. Folding the channel lookup in here would
-- also mean this function decided whether a door is paused — a channel refusal
-- and a permission refusal are different findings with different fixes, which
-- is the entire subject of channels.ts's four distinct reasons.
--
-- ── THE ORDER OF THE REFUSALS IS LOAD-BEARING AND IS NOT DECIDED HERE ───────
--
-- This function REPORTS; `lib/brain/access.ts` DECIDES. It returns the facts —
-- who, which capabilities, does the role reach this agent, which tools — and
-- the resolver applies them in the order 15.3.3 fixed: a resolver error first,
-- then `agent_not_permitted`, then `suspended`. A suspended person's role
-- reaches no agent, so folding the decision in here would tell them "your role
-- does not reach this agent", which is true and useless.
--
-- That split is also why `reaches_assistant` is returned rather than applied.
-- It is NULL when no agent was named, which is what every caller before 15.3.3
-- did and what the eval suites and machine callers still do.
--
-- ── FAIL DIRECTION ──────────────────────────────────────────────────────────
--
-- This function cannot fail open: it returns facts, and an error returns no row
-- at all. `access.ts` fails CLOSED on any error, as it did before — a refusal
-- is visible and gets fixed, a silent grant is not.
--
-- One behaviour DOES change, in the safe direction, and it is named rather than
-- quietly enjoyed. The old identity lookups did not destructure `error`:
--
--     const { data } = await supabase.from("employees")...    // no error check
--
-- so a PostgREST failure on the employees read arrived as `data: null` and was
-- indistinguishable from "no such person" — refusing a real member of staff as
-- *not on the staff list* under whitelist, and in allow_all granting every
-- capability. That is the silent-error family CLAUDE.md records costing four
-- bugs in one day. Here the read is inside the same call whose error the
-- resolver already checks, so it can no longer be mistaken for an absence.
--
-- ── GRANTED TO service_role ONLY ────────────────────────────────────────────
--
-- Every caller of this is a server-side request path holding the service key —
-- /api/brain/ask, the Lark webhook and lib/admin/guard.ts all resolve through
-- `supabaseService()`, checked before writing this. A function that takes an
-- EMAIL and returns that person's capability set is not something to hand a
-- signed-in browser, let alone an anonymous one.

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
-- >>> BODY — extracted verbatim by apps/web/scripts/probe-access-context.mjs.
-- Do not re-type this SQL anywhere. The probe runs THIS text, so a probe that
-- passes is a statement about the migration and not about a copy of it. >>>
with by_open_id as (
  -- Lark first: an open_id is exact, where an email can be absent or shared.
  -- `lark_open_id` is UNIQUE (0029), so `limit 1` is a guard and not a choice.
  -- ACTIVE is required here, not afterwards: an inactive person matched on
  -- open_id must fall through to the email branch, exactly as the four-trip
  -- path did by checking `data?.active` and leaving `employee` null.
  select e.id, e.full_name, e.email, e.role_key, e.is_super_admin
    from public.employees e
   where coalesce(p_lark_open_id, '') <> ''
     and e.lark_open_id = p_lark_open_id
     and e.active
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
  -- THE resolver, called and not restated. 0029: "the single definition; never
  -- reimplement this in application code" — and re-implementing it in SQL a
  -- second time would be the same defect wearing the right language.
  select distinct c.capability_key
    from who w
    cross join lateral public.employee_capabilities(w.id, p_channel_key) as c
),
tools as (
  -- What allowedToolNames() computed in a fourth trip. `permission_key` is NOT
  -- NULL with an FK to `permissions`, so an inner join is what the PostgREST
  -- embed already resolved to; `enabled` is the console's off switch and is
  -- checked before the capability, as it was.
  select distinct t.tool_name
    from public.assistant_tools t
    join public.permissions pm on pm.key = t.permission_key
   where coalesce(p_assistant_key, '') <> ''
     and t.assistant_key = p_assistant_key
     and t.enabled
     and pm.capability_key in (select capability_key from caps)
)
select jsonb_build_object(
  'employee', (select to_jsonb(w) from who w),
  'capabilities', coalesce(
    (select jsonb_agg(c.capability_key order by c.capability_key) from caps c), '[]'::jsonb),
  -- NULL means "no agent was named, so nothing was asked" — distinct from
  -- FALSE, which means "asked, and the role does not reach it". The resolver
  -- treats only TRUE as permission, so an unexpected NULL refuses.
  'reaches_assistant', case
    when coalesce(p_assistant_key, '') = '' then null
    else (select public.employee_reaches_assistant(w.id, p_assistant_key) from who w)
  end,
  'tool_names', coalesce(
    (select jsonb_agg(t.tool_name order by t.tool_name) from tools t), '[]'::jsonb)
)
-- <<< BODY <<<
$fn$;

-- REVOKING FROM `public` IS NOT ENOUGH ON SUPABASE, and this was checked rather
-- than assumed. Supabase ships ALTER DEFAULT PRIVILEGES that grant EXECUTE on
-- every new function in `public` to `anon`, `authenticated` and `service_role`
-- INDIVIDUALLY, so a revoke from PUBLIC leaves three named grants standing.
--
-- Verified by creating this function inside a transaction and reading
-- `pg_proc.proacl`, which came back with the revoke already in place as:
--
--     postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres
--
-- `anon` is the key published in the browser bundle. A security-definer
-- function that takes an EMAIL and returns that person's capability set,
-- callable by anybody holding that key, is the same shape as the RLS gap this
-- project has already shipped once: exposed by default, and nothing fails
-- loudly to say so.
revoke all on function public.resolve_access_context(text, text, text, text) from public;
revoke all on function public.resolve_access_context(text, text, text, text) from anon;
revoke all on function public.resolve_access_context(text, text, text, text) from authenticated;
grant execute on function public.resolve_access_context(text, text, text, text) to service_role;

comment on function public.resolve_access_context(text, text, text, text) is
  '16.B.16.4. Everything the request path needs to decide whether somebody may be answered, in ONE round trip: who they are (lark_open_id first, then email alias), their effective capabilities, whether their role reaches the named agent, and which of that agent''s tools they may be offered. Collapses the employees / employee_capabilities / employee_reaches_assistant / assistant_tools sequence measured at four trips and 301ms each. It REPORTS; lib/brain/access.ts DECIDES, because the refusal ORDER — resolver error, then agent_not_permitted, then suspended — is load-bearing and a suspended person must still be told they are suspended. reaches_assistant is NULL when no agent was named, which is what every caller did before 15.3.3. service_role only, with anon and authenticated revoked explicitly: Supabase default privileges grant those two by name, so revoking PUBLIC alone would leave this callable with the browser key.';
