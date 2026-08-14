-- Verz Company Brain — 0004: Row Level Security
-- Baseline posture: RLS is ON everywhere. The Next.js API layer talks to
-- Supabase using the service role key (which bypasses RLS) for trusted
-- server-side operations; these policies are the fallback for anything that
-- ever queries with a user-scoped (anon/authenticated) key, e.g. a future
-- employee-facing dashboard using Supabase Auth directly.
--
-- Policy shape: authenticated employees can read everything (internal tool,
-- not a public app); writes are restricted to the service role. Tighten
-- per-table as real access requirements emerge (e.g. PM-only edit on their
-- own websites) — this is a safe, permissive-read / locked-write starting
-- point, not a finished policy set.
--
-- Requires the `authenticated` role. Supabase creates this (and `anon`,
-- `service_role`) automatically in every project — this migration only
-- runs as-is via the Supabase CLI/dashboard, or against a database where
-- those roles already exist. It will fail with "role authenticated does
-- not exist" on a bare Postgres/docker-compose instance unless you create
-- those three roles yourself first (verified locally: `create role
-- authenticated; create role anon; create role service_role;` before
-- running this file).

-- 'domains','hosting_plans','ssl_certificates','cloudflare_configs' and
-- 'service_credits' were in this array originally. Removed 2026-08-14:
-- the first four are replaced by service_lines in 0005 (which enables its
-- own RLS, since this migration predates that table); service_credits was
-- never created at all (see the comment in 0001 replacing it with running
-- totals on maintenance_plans). Listing a table here that 0005 goes on to
-- drop would still succeed — RLS/policies are dropped along with the table —
-- but it reads as if those four tables persist, which they do not.
do $$
declare t text;
begin
  foreach t in array array[
    'employees','teams','clients','contacts','websites',
    'maintenance_plans','tickets','ticket_notes','ticket_similarities',
    'incidents','knowledge_documents','knowledge_chunks','ai_conversations',
    'ai_decisions','ai_actions','audit_logs'
  ]
  loop
    execute format('alter table %I enable row level security;', t);

    execute format('drop policy if exists %I on %I;', t || '_read_authenticated', t);
    execute format(
      'create policy %I on %I for select to authenticated using (true);',
      t || '_read_authenticated', t
    );

    -- No insert/update/delete policy for `authenticated` is created deliberately:
    -- writes must go through the service role (server-side API), so RLS blocks
    -- direct client writes by default.
  end loop;
end $$;

comment on schema public is
  'Verz Company Brain. Writes should go through the API layer in apps/web,
   which is responsible for also inserting the matching audit_logs row.';
