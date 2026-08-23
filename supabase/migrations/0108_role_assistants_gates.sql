-- 0108 — §15.3.3. `role_assistants` starts gating.
--
-- ── WHAT WAS TRUE BEFORE THIS ───────────────────────────────────────────────
--
-- `role_assistants` has existed since 0029 and holds 8 rows. Every one of them
-- is read by an ADMIN SCREEN — `/admin/roles`, `/admin/assistants`, and the
-- per-assistant page — and by nothing on the request path. So the table said
-- which roles reach which agents, the console showed it, an administrator could
-- toggle it, and `/api/brain/ask` never looked.
--
-- That is the same object as `client.money` gating nothing for two days, as
-- `model_providers.status` changing nothing, and as the three `channels.config`
-- keys that sat unread since 0029. A control that looks configured and is not
-- is worse than an absent one, because somebody reads it and believes the
-- system is doing what it says.
--
-- ── MEASURED BEFORE WRITING IT, BECAUSE THIS REFUSES REAL PEOPLE ────────────
--
-- 9 roles, 8 grants, 126 active employees. The distribution decides whether a
-- gate is shippable at all:
--
--   staff                112   reaches mira
--   maintenance            8   reaches mira
--   suspended              5   REACHES NOTHING
--   super_admin            1   reaches mira
--   support / sales / viewer / project_manager / digital_marketing
--                          0   reaches mira
--
-- The ONLY role that reaches no agent is `suspended`, and its five holders are
-- the external contractors (`@dotsquares.com`, `@expericia.com`) whom the
-- whitelist already refuses. So this gate refuses exactly the people who are
-- already refused: **it changes nothing today**, which is the condition under
-- which a fail-closed control is safe to switch on.
--
-- Had one active staff role lacked a grant, this migration would have been a
-- lockout for that team on the next question, with the console showing a
-- perfectly reasonable-looking roles table throughout.
--
-- ── WHY A SEPARATE FUNCTION AND NOT A COLUMN ON employee_capabilities ───────
--
-- Folding the check into `employee_capabilities` would have been one fewer
-- round trip and would have made "your role does not reach this agent" arrive
-- as "you have no capabilities" — which the resolver already reports as
-- `suspended`. Two different problems collapsing into one message is how
-- somebody spends an afternoon looking for a suspension that was never set.
--
-- The cost is paid back by CONCURRENCY rather than by merging: the caller runs
-- this and `employee_capabilities` in one `Promise.all`, so two round trips
-- cost about what one does. 16.B.16 measured a production round trip at 301ms
-- and 16.B.16.4 will fold all five levels into one composite call; this
-- function is shaped to be absorbed by that rather than to survive it.
--
-- ── FAIL DIRECTION ──────────────────────────────────────────────────────────
--
-- FALSE on anything it cannot establish: no employee, no role, no grant. The
-- resolver already fails closed on a capability error for the reason stated
-- there — a refusal is visible and gets fixed, a silent grant is not.
--
-- A super admin is NOT exempted here, deliberately. `super_admin` holds a grant
-- like every other working role, so exempting it would add a bypass that is
-- never exercised and would hide the day somebody deletes that row.

create or replace function public.employee_reaches_assistant(
  p_employee_id uuid,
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
    from employees e
    join role_assistants ra on ra.role_key = e.role_key
    where e.id = p_employee_id
      and e.active
      and ra.assistant_key = p_assistant_key
  );
$$;

comment on function public.employee_reaches_assistant(uuid, text) is
  '15.3.3. Does this employee''s ROLE reach this AGENT? Reads role_assistants, which held 8 rows and gated nothing until 0108 — every reader was an admin screen. Returns FALSE for anything it cannot establish: no employee, no role, no grant, inactive. Deliberately separate from employee_capabilities so that "your role does not reach this agent" cannot arrive as "you have no capabilities", which the resolver reports as suspended; the extra round trip is paid back by running the two concurrently, and 16.B.16.4 folds both into one composite call.';

comment on table role_assistants is
  '15.3.3. Which ROLES reach which AGENTS — enforced on the request path since 0108 via employee_reaches_assistant(), not merely displayed. Before that it was read only by /admin/roles, /admin/assistants and the per-assistant page: a control that looked configured and was not, the same shape as client.money gating nothing and the three unread channels.config keys. Measured before switching it on: the only role reaching no agent was suspended, whose five holders the whitelist already refuses, so the gate refused nobody new on the day it landed.';
