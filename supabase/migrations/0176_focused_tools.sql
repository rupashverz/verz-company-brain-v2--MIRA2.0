-- Verz Company Brain — 0176: the specialised tools.
--
-- Rupash, 2026-08-29: *"I do not want to create large, overlapping tools such
-- as a `Client_360` tool that retrieves everything about a client … Instead, I
-- prefer to have separate and purpose-specific tools … `Client 360` should be
-- an AI capability or workflow that orchestrates multiple specialised tools,
-- rather than being one large tool containing all the business logic."* And,
-- on the second pass: *"this is not just for client_360 but for all the tools
-- as I need exactly one tool doing one thing."*
--
-- Eight specialists, each answering one question about one client:
-- maintenance, service credits, domains, hosting, SSL, CDN, contacts,
-- websites. `client_tickets` already existed and already had exactly this
-- shape, so it is reused rather than duplicated.
--
-- ── THEY RUN ALONGSIDE client_360, DELIBERATELY ─────────────────────────────
--
-- Rupash: *"you can keep it alongside and then compare and then see if new is
-- faster or old. if new is faster then delete the old."* So nothing is removed
-- here. `npm run compare:tools` measures both paths on the same real questions,
-- and the old one is deleted on that evidence rather than on the argument.
--
-- The honest risk of the split, stated before it is measured: the specialists
-- take a `clientId`, so a cold question costs an extra model round —
-- `search_clients` first, then the specialists. The prefetch (16.A.7) already
-- fires `search_clients` speculatively at request start, which pays for some
-- of it. Whether it pays for all of it is exactly what the comparison is for.
--
-- ── NARROWER SOURCES IS A REAL WIN, NOT A SIDE EFFECT ───────────────────────
--
-- `tool_sources` is ALL-not-ANY by design (0117): a tool is offered only when
-- the agent holds EVERY connection its result can contain. `client_360`
-- declares four — freshdesk, laravel, lark, live_checks — so an agent must
-- hold all four to be offered it at all.
--
-- A specialist touches one or two. `get_domains` reads `v_service_expiry` and
-- nothing else, so it needs `lark` alone. **That makes these tools reachable
-- by agents that could never be offered `client_360`**, which is the same
-- split doing permission work as well as latency work.
--
-- Declared from what the IMPLEMENTATION touches, not from the description —
-- the rule tools.ts's header states, and the reason `client_360` carries
-- `live_checks` at all (client360.ts reads `site_checks`, which no reader of
-- its description would guess). Checked here rather than assumed:
-- `v_website_status` does NOT read `site_checks`, so `get_websites` does not
-- declare `live_checks`.

insert into tool_sources (tool_name, connection_key) values
  -- v_maintenance_expiry -> maintenance_plans, which only the Laravel sync writes.
  ('get_maintenance',      'laravel'),
  ('get_service_credits',  'laravel'),

  -- v_service_expiry -> service_lines, which only the Lark sync writes.
  ('get_domains',          'lark'),
  ('get_hosting',          'lark'),
  ('get_ssl',              'lark'),
  ('get_cdn',              'lark'),

  -- BOTH syncs write contacts and websites — the Laravel sync creates them
  -- from maintenance rows and the Lark sync from Base records, which is the
  -- whole reason `client_aliases` and the domain-bridging logic exist.
  ('get_contacts',         'laravel'),
  ('get_contacts',         'lark'),
  ('get_websites',         'laravel'),
  ('get_websites',         'lark');

-- Offered to the same agents that hold `client_360` today, under the same
-- permission key. A specialist is not a new capability — it is a narrower way
-- to reach data those agents can already read, so granting it more widely here
-- would be a permission change smuggled in as a refactor.
insert into assistant_tools (assistant_key, tool_name, enabled, permission_key)
select a.assistant_key, t.tool_name, true, 'client.read'
from (
  select distinct assistant_key from assistant_tools where tool_name = 'client_360'
) a
cross join (
  values
    ('get_maintenance'), ('get_service_credits'), ('get_domains'), ('get_hosting'),
    ('get_ssl'), ('get_cdn'), ('get_contacts'), ('get_websites')
) as t(tool_name);

do $$
declare
  v_sources int;
  v_offered int;
  v_agents  int;
begin
  select count(*) into v_sources from tool_sources
   where tool_name like 'get\_%';
  if v_sources <> 10 then
    raise exception '0176: expected 10 tool_sources rows for the specialists, found %.', v_sources;
  end if;

  -- A TOOL WITH NO tool_sources ROW IS REFUSED (0117), so a specialist that
  -- shipped without one would be declared, dispatched, and unreachable —
  -- exactly what happened to `website_360` once and is why
  -- check-tool-reachability.mjs exists.
  if exists (
    select 1 from assistant_tools at
     where at.tool_name like 'get\_%'
       and not exists (select 1 from tool_sources ts where ts.tool_name = at.tool_name)
  ) then
    raise exception '0176: a specialist is offered to an agent but declares no sources — it would be refused.';
  end if;

  select count(distinct assistant_key) into v_agents from assistant_tools where tool_name = 'client_360';
  select count(*) into v_offered from assistant_tools where tool_name like 'get\_%';
  if v_offered <> v_agents * 8 then
    raise exception '0176: expected % offers (% agents x 8 tools), found %.', v_agents * 8, v_agents, v_offered;
  end if;
end
$$;
