-- 0116 — four security-sensitive functions were callable with the browser key.
--
-- ── WHAT WAS ACTUALLY WRONG ─────────────────────────────────────────────────
--
-- Supabase ships `ALTER DEFAULT PRIVILEGES` that grant EXECUTE on every new
-- function in `public` to `anon`, `authenticated` and `service_role` **by
-- name**. So the `revoke all … from public` that several migrations here carry
-- — including 0108, written today — leaves three named grants standing. PUBLIC
-- and "the roles Supabase names individually" are not the same set, and the
-- statement that reads like a lockdown is not one.
--
-- Found by 16.B.16.4 while reading `pg_proc.proacl` rather than trusting the
-- revoke, and verified live before writing this, with the anon key that is
-- published in the browser bundle:
--
--   employee_reaches_assistant   CALLABLE, and it ANSWERS
--   employee_capabilities        callable, returns nothing
--   employee_by_email            callable, returns nothing
--   all_employee_capabilities    callable, returns nothing
--
-- ── ONLY ONE OF THE FOUR ACTUALLY LEAKS, AND THE DIFFERENCE IS WHY ─────────
--
-- `employee_reaches_assistant` is `security definer`, so it runs as the owner
-- and RLS does not apply inside it. Measured against the same real person:
--
--   service role  reaches=true
--   ANON key      reaches=true      <-- the exposure
--
-- The other three are not definers, so their internal reads are still governed
-- by RLS and anon gets an empty result. They are callable and harmless today —
-- and one `security definer` added to any of them tomorrow turns each into the
-- first case, with no migration that looks like it changed permissions.
--
-- That is worth stating precisely rather than reporting "four functions
-- exposed": the count that matters is ONE, and the reason the other three are
-- safe is a property nobody wrote down and nothing enforces.
--
-- ── WHAT THE LEAK IS WORTH ──────────────────────────────────────────────────
--
-- Small and real. With the anon key plus a real employee id, an outsider learns
-- whether that person's role reaches a given agent — an oracle over
-- `role_assistants`, not a data dump. It returns no names, no capabilities and
-- no client data. It is recorded as a real finding because the MECHANISM is
-- what matters: the same default privileges apply to every function this
-- project ships next, and 0108's `revoke … from public` was written this
-- morning in the belief that it was sufficient.
--
-- ── WHY REVOKE FROM `authenticated` TOO ─────────────────────────────────────
--
-- Checked before revoking rather than assumed: every caller of all four is
-- server-side and uses the service role — `lib/brain/access.ts` and
-- `app/admin/people/page.tsx`. Nothing reaches them through `supabaseBrowser()`.
-- A signed-in Verz employee has no reason to resolve another employee's
-- capabilities directly; the console does that through the service role behind
-- `requireAdmin()`.
--
-- Same family as the RLS gap this project has already shipped once: a new
-- object arrives with a default more open than anybody intended, and nothing in
-- the migration says so.

revoke all on function public.employee_reaches_assistant(uuid, text) from anon, authenticated, public;
grant execute on function public.employee_reaches_assistant(uuid, text) to service_role;

revoke all on function public.employee_capabilities(uuid, text) from anon, authenticated, public;
grant execute on function public.employee_capabilities(uuid, text) to service_role;

revoke all on function public.employee_by_email(text) from anon, authenticated, public;
grant execute on function public.employee_by_email(text) to service_role;

revoke all on function public.all_employee_capabilities(text) from anon, authenticated, public;
grant execute on function public.all_employee_capabilities(text) to service_role;

comment on function public.employee_reaches_assistant(uuid, text) is
  '15.3.3, locked down in 0116. Does this employee''s ROLE reach this AGENT? Reads role_assistants, which held 8 rows and gated nothing until 0108. Returns FALSE for anything it cannot establish: no employee, no role, no grant, inactive. Deliberately separate from employee_capabilities so that "your role does not reach this agent" cannot arrive as "you have no capabilities", which the resolver reports as suspended. EXECUTE is service_role only: it is security definer, so RLS does not apply inside it, and until 0116 the anon key published in the browser bundle could call it and get a true/false oracle over role_assistants - Supabase grants EXECUTE to anon, authenticated and service_role BY NAME, so 0108''s revoke from PUBLIC left all three standing.';
