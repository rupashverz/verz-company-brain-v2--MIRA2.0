-- 0120 — TEN ADMIN FUNCTIONS WERE CALLABLE WITH THE PUBLISHED BROWSER KEY.
--
-- ── WHAT WAS FOUND, AND IT IS WORSE THAN 0116 ───────────────────────────────
--
-- 0116 closed four functions after 16.B.16.4 found that Supabase's default
-- privileges grant EXECUTE to `anon`, `authenticated` and `service_role` BY
-- NAME — so `revoke all … from public` leaves three named grants standing.
--
-- 0116 fixed the four functions that were LOOKED AT. `check-anon-execute.mjs`,
-- written immediately afterwards because a rule written down is not a rule
-- enforced, then probed all 37 functions the migrations define and found ten
-- more — all `security definer`, all reachable with the anon key that ships in
-- the browser bundle:
--
--   admin_roles_create                  admin_people_set_role_bulk
--   admin_roles_set_default             admin_people_set_adjustment
--   admin_assistants_create             admin_audited_write
--   admin_assistants_save_text          admin_audited_toggle
--   admin_record_audit                  admin_site_checks_batch_acknowledge
--
-- ── THIS IS PRIVILEGE ESCALATION, AND IT WAS PROVEN RATHER THAN INFERRED ────
--
-- The first probe called each with all-null arguments, so every one failed on a
-- not-null or a `raise` — which shows the privilege check passed but not that
-- the body would do anything. So it was proven properly, without creating
-- anything: `admin_roles_create` was called AS ANON with an EXISTING role key,
-- and returned
--
--     23505  duplicate key value violates unique constraint "roles_pkey"
--
-- A unique violation is raised BY THE INSERT. The body executed as the function
-- owner and reached the write; only the duplicate key stopped it. **With a key
-- that does not exist, an anonymous caller creates a role.** The same grant
-- covers `admin_people_set_role_bulk`, which sets what role a person holds, and
-- `admin_audited_write`, a generic writer over an allowlist of tables.
--
-- None of these functions carries an internal authorisation check, and that was
-- a correct design under the assumption that only `/api/admin/*` could reach
-- them — each route calls `requireAdmin()` first. The assumption was wrong: the
-- gate was in the route, and the function was reachable without the route.
--
-- ── THE FIX IS BY PROPERTY, NOT BY LIST ─────────────────────────────────────
--
-- 0116 named four functions and was overtaken within the hour by ten more. So
-- this revokes on EVERY `security definer` function in `public` — the property
-- that makes the exposure dangerous, since a definer runs as its owner and RLS
-- does not apply inside it — and does the same for anything added later, via
-- `ALTER DEFAULT PRIVILEGES`.
--
-- Checked before revoking rather than assumed: every caller of every `admin_*`
-- function is a server-side route using the service role, and **no file that
-- imports `supabaseBrowser()` makes a single `.rpc()` call**. Nothing in the
-- browser loses anything.
--
-- ── WHAT IS DELIBERATELY LEFT ALONE ─────────────────────────────────────────
--
-- Non-definer functions keep their grants. They run as the caller, so RLS still
-- governs their reads — which is why the three harmless ones in 0116 returned
-- nothing to anon. That is a property of each function rather than of the
-- grant, and this migration does not pretend otherwise: `check:anon-execute`
-- still lists them every run, so the day one of them gains `security definer`
-- the check fails rather than the exposure returning in silence.

do $$
declare r record;
begin
  for r in
    select
      p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prosecdef                       -- security definer only
      and p.prokind = 'f'
  loop
    execute format('revoke all on function %s from anon, authenticated, public', r.sig);
    execute format('grant execute on function %s to service_role', r.sig);
    raise notice 'locked %', r.sig;
  end loop;
end $$;

-- Anything created from now on, in case a future migration forgets. This is the
-- belt to the loop's braces: the loop fixes what exists, this fixes what comes
-- next, and `check:anon-execute` catches whatever slips past both.
alter default privileges in schema public
  revoke execute on functions from anon, authenticated;
