-- 0037 — resolve everyone's capabilities in one query instead of one per person.
--
-- WHY
--
-- The People screen called `employee_capabilities(id, null)` inside a loop:
--
--   for (const e of employees) {
--     const { data } = await supabase.rpc("employee_capabilities", { ... });
--   }
--
-- That was fine at one row. The directory now holds 126, so the page made 126
-- sequential round trips to Postgres before rendering — each one a separate
-- HTTP request through PostgREST, awaited in turn.
--
-- The reason to fix it in SQL rather than with Promise.all is that the loop is
-- only the visible half of the problem. `employee_capabilities` re-reads
-- `roles`, `role_capabilities` and `employee_adjustments` on every single call,
-- so 126 people meant 126 scans of tables that do not change between them. Set
-- logic belongs in the database; the fan-out was hiding that it had been taken
-- out of it.
--
-- This deliberately DOES NOT reimplement the resolution rules. It calls the
-- same `employee_capabilities()` that `/api/brain/ask` enforces with. Two
-- copies of "who can see what" is precisely how an admin screen starts
-- reassuring somebody about access they do not actually have — the whole reason
-- the People page resolves through the real function rather than joining the
-- tables itself.

create or replace function all_employee_capabilities(p_channel_key text default null)
returns table (employee_id uuid, capability_key text)
language sql
stable
as $$
  select e.id, c.capability_key
    from employees e
    cross join lateral employee_capabilities(e.id, p_channel_key) as c
   where e.active;
$$;

comment on function all_employee_capabilities is
  'Every active person''s resolved capabilities, in one call. Delegates to employee_capabilities() rather than restating the rules — a second implementation of "who can see what" is how an admin screen starts disagreeing with what is actually enforced.';
