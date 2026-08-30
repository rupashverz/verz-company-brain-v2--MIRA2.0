-- Verz Company Brain — 0179: retire the seven specialist agents.
--
-- 0178 made them unreachable by binding the only routing door to `mira`.
-- This removes them from the roster, which is the half Rupash actually asked
-- for: *"it seems very confusing as we have assistants - Domain, Hosting etc
-- and then evside every assistant, we have tools etc which almost all
-- assiatnant have simmilar tools maybe slight difference."*
--
-- Unreachable is not the same as gone. After 0178 the console still lists
-- eight agents with eight near-identical tool lists, and the next person to
-- read that screen learns the same wrong thing about the architecture. The
-- confusion IS the roster, so the roster is what changes here.
--
-- ── RETIRED, NEVER DELETED, AND THE SCHEMA ALREADY DECIDED THIS ────────────
--
-- `assistants.status` allows 'active' | 'paused' | 'retired' (0029). Retired
-- is correct and delete is not, for a reason 0092 wrote down in a column
-- comment two months ago:
--
--   ai_conversations.assistant_key -- "Which agent answered, as it was AT THE
--   TIME - no FK, so the history survives an agent being renamed or retired."
--
-- 123 real answers on `mira-lark` carry a specialist key. They keep it, and
-- the per-agent screens keep working, precisely because that column was
-- deliberately built without a foreign key.
--
-- **A DELETE would have been quietly destructive.** Eleven tables reference
-- `assistants(key) ON DELETE CASCADE` -- role_assistants, assistant_tools,
-- assistant_chats, assistant_prompt_versions, escalation_routes,
-- assistant_links, assistant_capabilities. Dropping seven rows here would
-- silently take every grant, prompt version and escalation route with them,
-- and there would be nothing left to restore from if this decision is
-- revisited. Retiring keeps all of it and is reversed by one UPDATE.
--
-- ── role_assistants IS LEFT ALONE, DELIBERATELY ────────────────────────────
--
-- 49 rows still grant eight roles the right to address agents that no door
-- can now reach. That looks like leftovers and is the rollback: those grants
-- are the only record of who was allowed to address what, they cannot be
-- reconstructed from anything else, and a retired agent is unreachable
-- regardless of who holds a grant to it. `resolve_access_context()` gates on
-- reach, not on this table alone. Deleting them would make 0178+0179 a
-- one-way door for no gain.
--
-- ── THE TWO agent_links GO, BECAUSE THEY ONLY EXISTED FOR THE SPLIT ────────
--
-- Both edges are paused rather than deleted, and their own `reason` text is
-- the argument for it:
--
--   troubleshooting -> tickets  "Troubleshooting holds no client_360, so it
--                                cannot reach ticket history at all."
--   tickets -> troubleshooting  "Tickets holds no knowledge_search, so it
--                                cannot reach an SOP."
--
-- Both describe a hole created by splitting one agent into seven. MIRA holds
-- `client_360` AND `knowledge_search` AND the other sixteen, so neither hole
-- exists for her and delegation between agents has nothing left to bridge.
-- `status` on that table allows only 'active' | 'paused' (0131), so paused is
-- the retirement it offers.

update assistants
set status = 'retired'
where key <> 'mira' and status = 'active';

update assistant_links
set status = 'paused'
where status = 'active';

do $$
declare
  v_active int;
  v_active_keys text;
  v_bad text;
  v_history int;
begin
  -- 1. EXACTLY ONE AGENT, AND IT IS MIRA. The whole point, asserted as a
  --    count rather than as seven separate row checks so an agent added
  --    later by another migration cannot slip past this file.
  select count(*), string_agg(key, ', ' order by key) into v_active, v_active_keys
    from assistants where status = 'active';
  if v_active <> 1 or v_active_keys <> 'mira' then
    raise exception '0179: expected exactly one active agent (mira), found %: %', v_active, coalesce(v_active_keys, '(none)');
  end if;

  -- 2. NO DOOR POINTS AT A RETIRED AGENT. 0178 bound mira-lark to mira, but
  --    this file retires agents and must prove it did not strand a channel --
  --    a door bound to a retired agent answers nothing, and it would fail at
  --    request time rather than here.
  select string_agg(c.key || ' -> ' || c.assistant_key, ', ') into v_bad
    from channels c
    join assistants a on a.key = c.assistant_key
   where a.status <> 'active';
  if v_bad is not null then
    raise exception '0179: these doors point at a non-active agent: %', v_bad;
  end if;

  -- 3. AND EVERY DOOR STILL NAMES ONE. Checked separately from 2 because a
  --    null binding passes that join silently -- it is the unbound state 0178
  --    exists to remove, and it would turn routing and fan-out back on.
  select string_agg(key, ', ') into v_bad from channels where assistant_key is null;
  if v_bad is not null then
    raise exception '0179: these doors have no bound agent, so routing is live again: %', v_bad;
  end if;

  -- 4. THE HISTORY SURVIVED. The one thing a retirement could quietly take,
  --    and the reason 0092 left this column without a foreign key. Asserted
  --    as a non-zero count rather than an exact one: a conversation written
  --    while this migration runs would make an exact figure flaky, and the
  --    property that matters is that specialist-attributed history still
  --    exists at all.
  select count(*) into v_history
    from ai_conversations
   where assistant_key is not null and assistant_key <> 'mira';
  if v_history = 0 then
    raise exception '0179: no specialist-attributed conversations remain -- retiring an agent must never remove its history.';
  end if;

  raise notice '0179: one active agent (mira); % specialist-attributed conversations preserved.', v_history;
end
$$;
