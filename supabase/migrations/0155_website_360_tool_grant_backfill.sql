-- 0155 — backfill the assistant_tools grant for website_360, which has never
-- had a migration despite being live.
--
-- Numbered 0155, not 0153: 0153/0154 landed on origin/main (openrouter
-- provider, models admin-write gap) while this migration was being written
-- and verified in a worktree, the exact "reserved number stops being usable
-- once a higher one is applied" shape this file's own history already names
-- for 0059. Renumbered forward before commit, per that same precedent.
--
-- Roadmap 15.1.1 marked this DONE on 2026-08-21: the live v2 database
-- (jevlmkmfchxuwpuehmgy) has carried ('mira','website_360','client.read')
-- ever since, reconfirmed directly against it while writing this migration.
-- But 15.1.1 was applied as a one-off write against the running database,
-- not as a migration, and nothing later happened to undo it — so the gap
-- sat there unnoticed rather than surfacing as drift. 0029 seeds six of
-- mira's nine tools, 0039 adds live_site_check, 0058 adds find_client —
-- eight rows across three migrations, and no fourth migration for the
-- ninth. `website_360` itself was never in doubt: it is dispatched in
-- executeBrainTool, has its own case in summariseToolResult, is named
-- across 0117/0130/0133 as one of mira's nine tools, and 0117 already
-- carries its tool_sources rows. Only the grant that makes it reachable was
-- never captured as code.
--
-- A fresh project restored from migrations alone — or a local `supabase db
-- reset` — would seed eight tools, not nine, and MIRA would silently drop
-- website_360 from every answer with no error anywhere: exactly the failure
-- mode `check-tool-reachability.mjs` (15.1.2) exists to catch. This
-- migration is that check's counterpart on the write side, making the
-- reachable set reproducible instead of relying on the memory of a manual
-- fix.
--
-- permission_key is `client.read`, matching 15.1.1's own reasoning:
-- website_360 is client_360's domain-scoped twin and returns what client_360
-- returns, so it inherits the permission of the most it can reveal — the
-- same rule 0058 states for find_client. Taken from the live row rather than
-- re-derived, so this migration cannot silently disagree with what is
-- actually running.
--
-- `on conflict do nothing`, not `do update` (contrast 0058/0039): this is
-- purely a reproducibility backfill, not a behaviour change, so it must be a
-- true no-op everywhere the row already exists — including production.
insert into assistant_tools (assistant_key, tool_name, permission_key, enabled)
values ('mira', 'website_360', 'client.read', true)
on conflict (assistant_key, tool_name) do nothing;

do $$
declare
  v_permission_key text;
begin
  select permission_key into v_permission_key
  from assistant_tools
  where assistant_key = 'mira' and tool_name = 'website_360';

  if v_permission_key is null then
    raise exception '0155: assistant_tools row for (mira, website_360) still missing after insert';
  end if;
  if v_permission_key <> 'client.read' then
    raise exception '0155: assistant_tools row for (mira, website_360) has permission_key %, expected client.read', v_permission_key;
  end if;
end $$;
