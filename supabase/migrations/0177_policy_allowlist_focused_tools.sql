-- Verz Company Brain — 0177: vet the eight specialised tools.
--
-- 0176 declared them, dispatched them and offered them to agents. It did NOT
-- add them here, and `eval:policy` caught that before they ever ran:
--
--     every real tool in tools.ts is on the seeded allowlist — missing:
--     get_maintenance, get_service_credits, get_domains, get_hosting,
--     get_ssl, get_cdn, get_contacts, get_websites
--
-- `unvetted_tool_requires_approval` refuses anything not on this list, so all
-- eight would have been declared, offered, and blocked at the moment of use —
-- the same shape as `website_360` shipping unreachable, caught by a gate this
-- time instead of by a person months later.
--
-- ── WHY THEY QUALIFY, RATHER THAN BEING ADDED BECAUSE THEY ARE OURS ─────────
--
-- The list is not "tools we wrote"; it is tools established as safe. Each of
-- these issues a single SELECT against a view or table and returns rows —
-- strictly read-only, the same shape as the ten already here, and NARROWER
-- than the `client_360` they were split out of. Nothing here can write, and
-- money is redacted inside each function rather than by its caller.
--
-- They are also not new REACH: 0176 offers them only to the agents that
-- already hold `client_360`, under the same `client.read` permission key. A
-- specialist reads a subset of what those agents can already read.
--
-- COLUMN NAMES READ OFF 0159, NOT ASSUMED. The first version of this file
-- wrote `set config = …` and `where key = …`; the table uses `condition` and
-- `policy_key`, and Postgres refused it outright. A guessed column name is the
-- laravel_client_id shape in miniature -- except this one failed loudly
-- instead of being 0% populated for a month.

update policies
set condition = jsonb_build_object(
    'allowed_tool_names', jsonb_build_array(
      'search_clients', 'find_client', 'client_360', 'website_360', 'knowledge_search',
      'expiring_services', 'expiring_maintenance', 'portfolio_summary', 'live_site_check',
      'client_tickets',
      -- The specialists from 0176. One question each, one narrow read each.
      --
      -- NO PARENTHESES IN THIS COMMENT, deliberately. eval:policy extracts this
      -- list with a NON-GREEDY jsonb_build_array capture, so it stops at the
      -- FIRST closing paren it meets. An inline "0176" in brackets here
      -- truncated the captured list to the first ten names and reported all
      -- eight specialists as unvetted while the database held them correctly.
      -- The gate was right that something was wrong, and wrong about what.
      'get_maintenance', 'get_service_credits', 'get_domains', 'get_hosting',
      'get_ssl', 'get_cdn', 'get_contacts', 'get_websites'
    )
  ),
  reason = 'docs/PERMISSIONS.md: actions above the lowest risk tier require a named human approval before executing, and requires_approval defaults to true for anything not already established as safe. This is the read-only allowlist that default applies to today -- 18 tools as of 2026-08-29. The eight get_* entries are the specialised tools from 0176, built on Rupash''s instruction that "each tool should cover only one function": each is a single read against one view or table, narrower than the client_360 they were split out of, offered only to the agents that already hold client_360 and under the same client.read key. A tool call outside this list has not been vetted and is refused until 16.B.3''s approval workflow exists to actually clear one.'
where policy_key = 'unvetted_tool_requires_approval';

do $$
declare
  v_count int;
  v_missing text;
begin
  select jsonb_array_length(condition -> 'allowed_tool_names') into v_count
    from policies where policy_key = 'unvetted_tool_requires_approval';
  if v_count is null then
    raise exception '0177: the unvetted_tool_requires_approval policy has no allowed_tool_names.';
  end if;
  if v_count <> 18 then
    raise exception '0177: expected 18 allowed tools, found %.', v_count;
  end if;

  -- EVERY SPECIALIST, NAMED. A count alone would pass if one name were
  -- mistyped and another duplicated, which is exactly the kind of edit that
  -- leaves one tool silently refused.
  select string_agg(t, ', ') into v_missing
    from unnest(array[
      'get_maintenance','get_service_credits','get_domains','get_hosting',
      'get_ssl','get_cdn','get_contacts','get_websites'
    ]) as t
   where not exists (
     select 1 from policies p,
       lateral jsonb_array_elements_text(p.condition -> 'allowed_tool_names') a(name)
      where p.policy_key = 'unvetted_tool_requires_approval' and a.name = t
   );
  if v_missing is not null then
    raise exception '0177: these specialists are still unvetted and would be refused: %', v_missing;
  end if;
end
$$;
