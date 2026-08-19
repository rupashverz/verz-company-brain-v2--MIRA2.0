-- 0080_rls_missing_tables.sql
--
-- Supabase's security advisor flagged rls_disabled_in_public: seven tables
-- created after the two migrations that originally swept RLS across the
-- schema (0004, 0029) were never added to either sweep, and Supabase grants
-- anon/authenticated broad table privileges by default — so RLS being off
-- was the only thing that would have stopped the public anon key (the one
-- shipped in every browser page load, NEXT_PUBLIC_SUPABASE_ANON_KEY) from
-- reading and writing them directly through the exposed PostgREST API.
--
-- CONFIRMED LIVE, NOT INFERRED FROM THE ADVISOR ALONE. Queried all seven with
-- the real anon key before writing this migration: every one returned real
-- rows with no error (assistant_chats, assistant_prompt_versions —
-- MIRA's actual system prompts — model_providers, models, escalation_routes,
-- site_checks, tool_calls: 336 rows). A zero-row-matching UPDATE against
-- escalation_routes came back with no permission error, meaning the write
-- grant was live too, not just the read.
--
-- SAME POLICY SHAPE AS EVERY OTHER TABLE IN THIS SCHEMA (0004/0029): RLS on,
-- one select policy for `authenticated`, no insert/update/delete policy —
-- this is an internal tool with a small, known set of signed-in admins, not
-- a public app, so read access for anyone who has cleared Supabase Auth is
-- the same posture every other table already carries. Writes stay restricted
-- to the service role, which is what the admin console's API layer already
-- uses server-side and is what RLS never applied to in the first place.
do $$
declare t text;
begin
  foreach t in array array[
    'assistant_chats', 'assistant_prompt_versions', 'model_providers',
    'models', 'escalation_routes', 'site_checks', 'tool_calls'
  ]
  loop
    execute format('alter table %I enable row level security;', t);
    execute format(
      'create policy "%s readable by authenticated" on %I for select to authenticated using (true);',
      t, t);
  end loop;
end $$;
