-- Verz Company Brain — 0178: drop the agent layer. One MIRA, behind one door.
--
-- Rupash, 2026-08-30, choosing between three shapes offered to him:
-- *"Drop the agent layer entirely — one MIRA, specialisation lives purely in
-- tools - Yes this seems good which means the channel is MIRA (Door through
-- lark) and MIRA will then look the specilists."*
--
-- His own words are the architecture: **the channel is the door, MIRA is
-- behind it, and the specialists are TOOLS she picks — not agents she is
-- routed to.** That is CLAUDE.md's "MIRA is a door, not an agent" rule
-- resolved the other way round, and it is the correct way round: a door with
-- eight agents behind it needs a rule for picking one, and every rule tried
-- has been a guess about a question nobody had asked yet.
--
-- ── WHY THE AGENT LAYER IS THE WRONG AXIS, IN ONE OBSERVATION ───────────────
--
-- The system specialised on TWO axes at once. `hosting` was an agent AND
-- `get_hosting` a tool; `domains` an agent AND `get_domains` a tool. Two
-- taxonomies over the same concepts, and neither could say what it owned, so
-- the agents accumulated each other's tools until they were 73-85% identical
-- (measured 2026-08-30). The `domains` agent held 14 tools including
-- `get_hosting`, `get_ssl` and `get_maintenance`; the `hosting` agent held 4
-- and NOT `get_hosting`. A "Domains specialist" that reads hosting beside a
-- "Hosting specialist" that cannot is not a design that drifted -- it is a
-- design with no axis to drift along.
--
-- `assistant_links` says the same thing in its own words. Both rows exist to
-- patch a hole the split itself made: *"Troubleshooting holds no client_360,
-- so it cannot reach ticket history at all"* and *"Tickets holds no
-- knowledge_search, so it cannot reach an SOP."* Neither hole exists for an
-- agent holding every tool.
--
-- ── ONE ROW, AND IT TURNS OFF BOTH MECHANISMS ──────────────────────────────
--
-- `mira-lark` is the only unbound door (assistant_key IS NULL), and unbound
-- is the entire trigger for both behaviours:
--
--   route.ts:719   if not channel.boundAgentKey ... -> detectAgentSpan()  [fan-out]
--   door-agent.ts  decideAgentFromChannelBinding() -> null -> the cascade [routing]
--
-- So binding it to `mira` stops the router AND the fan-out, in one UPDATE,
-- with no code change and no deploy. **Reversing it is the same UPDATE with
-- NULL**, which is why this is one migration and not a refactor.
--
-- ── NOTHING BECOMES UNREACHABLE. MEASURED, NOT ARGUED ──────────────────────
--
-- The one thing a collapse could break is reach, so it was checked directly
-- against the live database before this file was written:
--
--   * mira holds 18 tools; the UNION across all 8 agents is 18. Every
--     specialist's set is a proper subset. Nothing is lost.
--   * every tool is granted under the SAME permission_key by every agent
--     that holds it, so absorbing changes no capability check.
--   * `tool_sources` is ALL-not-ANY (0117): a tool is refused unless the
--     agent holds EVERY connection it may touch. mira holds all five --
--     freshdesk, laravel, lark, lark_wiki, live_checks -- so not one of the
--     18 is refused to her.
--
-- This is also what `agent-router.ts` already concluded in its own header:
-- falling back from a refused specialist to mira *"hands the asker a WIDER
-- tool set, not a narrower one ... The fallback is literally the status quo."*
-- This migration makes the status quo the only path.
--
-- ── THE FAN-OUT IS WHAT THIS ACTUALLY BUYS, AND IT IS NOT CLOSE ────────────
--
-- Measured on the IDENTICAL question, which is the only honest comparison.
-- "check SNM's domain, hosting and SSL, in general terms" has run 28 times on
-- this door:
--
--   fanned out   23 runs (mostly 3 legs)   $0.1349 average   47-100s
--   one agent     5 runs                   $0.0626 average   38-52s
--
-- **2.15x the cost, and faster** -- one question became three model runs
-- across agents that between them hold the three tools MIRA holds together.
-- She answers it in one turn; the reasoner already dispatches a round's tool
-- calls in parallel, and the model emits all of them in one batch (6/6).
--
-- ** CORRECTED BEFORE ANYONE ACTED ON IT.** The first draft of this header
-- said **10.9x**, from the corpus-wide figures: fan-out 26 questions at
-- $0.1252 each against single-agent 53 questions at $0.0115 each. Both
-- numbers are true and they are NOT a comparison -- fan-out only ever fired
-- on complex multi-subject questions, so that ratio is measuring the question
-- MIX, not the mechanism. The same shape as CLAUDE.md's `used + bal =
-- man_hours` "drift" that was really 1,154 empty rows: two real numbers whose
-- ratio means nothing until the denominator is the same population.
--
-- Latency agrees: specialist turns averaged 41,876ms against mira's 32,440ms
-- on the same door -- roughly the one extra classifier round trip the cascade
-- spends deciding who should answer. Small sample on mira's side (4 turns),
-- and quoted as a direction rather than a figure; the cost gap is the one
-- measured over 79 real questions.
--
-- ── WHAT IS DELIBERATELY NOT DONE HERE ─────────────────────────────────────
--
-- The specialists are NOT retired in this file -- 0179 does that, separately,
-- so the behavioural change and the tidy-up can be reverted independently.
-- After this migration they are unreachable (nothing routes to them) but
-- intact, which is the state a rollback needs.

update channels
set assistant_key = 'mira'
where key = 'mira-lark' and assistant_key is null;

do $$
declare
  v_unbound int;
  v_mira_tools int;
  v_union_tools int;
  v_missing text;
begin
  -- 1. NO DOOR ROUTES ANY MORE. This is the property the whole migration is,
  --    stated as a fact about every channel rather than about the one edited.
  select count(*) into v_unbound from channels where assistant_key is null;
  if v_unbound <> 0 then
    raise exception '0178: % channel(s) still have no bound agent, so routing and fan-out are still live.', v_unbound;
  end if;

  if not exists (select 1 from channels where key = 'mira-lark' and assistant_key = 'mira') then
    raise exception '0178: mira-lark is not bound to mira.';
  end if;

  -- 2. MIRA COSTS NOBODY ANYTHING. Asserted rather than trusted, because this
  --    is the only way the collapse could take a capability away from a
  --    person -- and it would do so SILENTLY, as a tool that is simply never
  --    offered rather than as an error.
  select count(distinct tool_name) into v_mira_tools
    from assistant_tools where assistant_key = 'mira' and enabled;
  select count(distinct tool_name) into v_union_tools
    from assistant_tools where enabled;
  if v_mira_tools <> v_union_tools then
    select string_agg(distinct tool_name, ', ') into v_missing
      from assistant_tools t
     where t.enabled
       and not exists (
         select 1 from assistant_tools m
          where m.assistant_key = 'mira' and m.enabled and m.tool_name = t.tool_name
       );
    raise exception '0178: mira holds % of % tools -- these would become unreachable: %',
      v_mira_tools, v_union_tools, v_missing;
  end if;

  -- 3. AND EVERY ONE OF THEM CAN ACTUALLY BE OFFERED TO HER. tool_sources is
  --    ALL-not-ANY, so a tool mira holds but whose connections she does not
  --    is REFUSED at use -- declared, granted, and dead. The exact shape that
  --    left website_360 unreachable once.
  select string_agg(distinct t.tool_name, ', ') into v_missing
    from assistant_tools t
    join tool_sources ts on ts.tool_name = t.tool_name
   where t.assistant_key = 'mira' and t.enabled
     and not exists (
       select 1 from assistant_sources a
        where a.assistant_key = 'mira' and a.connection_key = ts.connection_key
     );
  if v_missing is not null then
    raise exception '0178: mira is granted these tools but lacks a connection they touch, so they would be refused: %', v_missing;
  end if;

  -- 4. A TOOL WITH NO tool_sources ROW IS ALSO REFUSED (0117). Counted
  --    separately from 3 because absence and mismatch are different repairs.
  select string_agg(distinct t.tool_name, ', ') into v_missing
    from assistant_tools t
   where t.assistant_key = 'mira' and t.enabled
     and not exists (select 1 from tool_sources ts where ts.tool_name = t.tool_name);
  if v_missing is not null then
    raise exception '0178: mira holds these tools but they declare no sources, so they would be refused: %', v_missing;
  end if;
end
$$;
