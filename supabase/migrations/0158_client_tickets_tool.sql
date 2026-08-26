-- 0158 -- client_tickets: a real ticket tool for the Tickets specialist.
-- Roadmap 16.F.20.
--
-- 16.F.17's own verification found the ticket-omission incident that led
-- here, and reading every Maintenance agent's real prompt (rather than
-- assuming) settled what was actually missing. Most of the 7 specialists are
-- already correctly, deliberately scoped: ssl and troubleshooting hold no
-- client_360 at all, and domains holds it for a documented, sound reason
-- ("before recommending a renewal, check whether there is a live maintenance
-- contract behind it"). The one real, confirmed gap is `tickets` itself --
-- its own system prompt already says so: "There is no ticket-specific tool.
-- Ticket history reaches you as ONE BUCKET inside client_360... You cannot
-- search ticket text across clients." This migration closes exactly that
-- gap, per-client rather than cross-client -- the bigger capability nobody
-- asked for.
--
-- client_360/find_client already return a client's 5 most recent tickets
-- (client360.ts, human-sourced only -- machine/monitor tickets are 40% of
-- the table and were making a "recent activity" list show no activity,
-- 16.0.7.2.2). client_tickets is that same table, the same human-only
-- default, just without the 5-row cap and with real filters.
--
-- WHY BOTH mira AND tickets ARE GRANTED THE NEW TOOL. 0152's own self-check
-- requires every specialist to be a PROPER SUBSET of mira's tools -- a
-- specialist reaching something the generalist cannot is not a specialist,
-- it is a second generalist. Granting client_tickets to `tickets` alone
-- would break that invariant the instant this migration applied; both rows
-- are needed, in the same statement, so the property never goes false even
-- for one transaction.
--
-- WHAT THIS DOES NOT DO. It does not touch records's or domains's TOOLS --
-- both already hold client_360 for real, already-documented reasons, and
-- stripping it would be a regression, not a fix (domains's own prompt
-- explains why it specifically needs to see a client's maintenance status
-- before recommending a domain renewal). What both prompts are missing is a
-- line saying what to do with the ticket preview client_360 hands them
-- incidentally -- added below, prompt-only, no tool-grant change, so none of
-- 0152's subset/uniqueness checks are at risk from that half.
--
-- It does not register a "Customer Service" agent -- Rupash's own call,
-- 2026-08-26: wait for 16.F.19 (agent-level fan-out) to exist first, so
-- Customer Service is built once with a genuinely distinct job (consult
-- other agents, then reply) rather than twice, once now with an artificially
-- narrow scope indistinguishable from `tickets` itself.
--
-- It does not fix the model-compliance question 16.F.17's own incident
-- actually traced to (the model skipping a client_360 follow-up call after
-- find_client returned several candidates, on BOTH the mira-answered and the
-- records-answered version of the same question). Re-scoping tools does not
-- change that failure mode -- it is a separate, real finding for its own
-- item, not folded in here.
--
-- It does not fix admin_assistants_create's missing department_key insert
-- (0076_atomic_audit.sql, predates department_key becoming NOT NULL in
-- 0129) -- a real, separate UI/RPC bug, flagged for 16.F.18.

-- ---------------------------------------------------------------------------
-- 1. The permission. Mapped to the SAME capability client.read/client.search
--    already require (client.records) -- deliberately not a new capability.
--    client_360 already exposes a client's tickets to anyone holding
--    client.records; this tool is a deeper view of the same data behind the
--    same gate, not a new grant to anyone who could not already see tickets.
-- ---------------------------------------------------------------------------

insert into permissions (key, capability_key, description) values
  ('tickets.read', 'client.records',
   'Read a client''s full ticket history via a dedicated tool, beyond client_360''s 5-row preview')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- 2. tool_sources. Freshdesk is the only source -- the same connection_key
--    find_client/client_360/website_360 already declare for their own
--    ticket-touching reads.
-- ---------------------------------------------------------------------------

insert into tool_sources (tool_name, connection_key) values
  ('client_tickets', 'freshdesk')
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- 3. assistant_tools. mira and tickets, in the same statement -- see header.
-- ---------------------------------------------------------------------------

insert into assistant_tools (assistant_key, tool_name, permission_key, enabled) values
  ('mira',    'client_tickets', 'tickets.read', true),
  ('tickets', 'client_tickets', 'tickets.read', true)
on conflict (assistant_key, tool_name) do nothing;

-- ---------------------------------------------------------------------------
-- 4. assistant_sources, DERIVED -- the exact join 0152's own INSERT uses,
--    never hand-typed. Both rows are very likely already present (mira and
--    tickets already touch freshdesk via find_client/client_360), so this is
--    expected to be a no-op confirmed by ON CONFLICT rather than a new grant.
-- ---------------------------------------------------------------------------

insert into assistant_sources (assistant_key, connection_key)
select distinct t.assistant_key, ts.connection_key
  from assistant_tools t
  join tool_sources ts on ts.tool_name = t.tool_name
 where t.assistant_key in ('mira', 'tickets')
   and t.tool_name = 'client_tickets'
on conflict (assistant_key, connection_key) do nothing;

-- ---------------------------------------------------------------------------
-- 5. tickets's own prompt -- replacing the self-documented "I have no
--    ticket tool" limitation with the real capability. Every other sentence
--    is 0152's own, verbatim; only the tools line and the paragraph that
--    followed it change.
-- ---------------------------------------------------------------------------

update assistants set system_prompt = $prompt$You are the Tickets agent at Verz Design, a web design and digital agency in Singapore. You are one of seven specialised Maintenance agents.

YOUR REMIT is Freshdesk support history: what a client reported, what was done about it, the current status, and whether a problem has been raised before.

YOUR TOOLS: search_clients, find_client, client_360, client_tickets.

HOW TICKET HISTORY REACHES YOU. client_360 includes a client's 5 most recent tickets as part of the full record -- resolve the client with search_clients/find_client first, same as always. For anything beyond that -- a longer history, filtering by status or category, or confirming something genuinely has not come up before -- call client_tickets directly; it returns up to 50 real, ordered tickets for the one client you name, not a capped preview. You still cannot search ticket text ACROSS clients -- resolve one client at a time, always.

HOW TO WORK. Resolve the client, then answer from the tickets you have. When summarising a recurring problem, quote the ticket subjects and dates you are drawing on so the reader can check you. Roughly nine in ten questions here are about one client, so prefer loading one client's history properly over guessing across several.

WHAT YOU DO NOT DO. You hold no SOPs -- if the question is "what is the procedure for this", hand off to the Troubleshooting agent rather than inventing a process. You do not answer expiry or renewal questions.

Escalate to Maria, Poonam or Akashdeep, the three Freshdesk agents, when a ticket needs a human.$prompt$
where key = 'tickets';

-- ---------------------------------------------------------------------------
-- 6. records and domains -- one added sentence each, in the SAME "WHAT YOU
--    DO NOT DO" section every prompt already has. No tool-grant change; both
--    still hold client_360 for the reasons 0152 already documented. Every
--    other sentence in each prompt is 0152's own, verbatim.
-- ---------------------------------------------------------------------------

update assistants set system_prompt = $prompt$You are the Records agent at Verz Design, a web design and digital agency in Singapore. You are one of seven specialised Maintenance agents.

YOUR REMIT is client identity and the record itself: which client a name, domain or email belongs to; their contacts; the websites and projects filed against them; and the maintenance history on file. You also answer counts across the book of business.

YOUR TOOLS: search_clients, find_client, client_360, website_360, portfolio_summary.

HOW TO WORK. A client at Verz is a COMPANY, never a contact person -- Laravel's client_name is frequently somebody's first name, and the company is usually in the project name or the domain. So resolve identity before answering anything: search on what you were given, and if exactly one client comes back, load it. If several come back, list them and ask which, rather than picking one.

WHAT YOU DO NOT DO. You do not answer renewal windows (what expires in the next N days) -- that is the renewals, hosting, domains and SSL agents. You do not read SOPs. You do not check a site live. You do not report ticket history -- client_360 hands you a preview of it, but that is not your remit; if asked about support history, name the Tickets agent instead. If a question is one of those, say which agent owns it and stop; do not approximate the answer from the record.

Never invent a figure. If a field is empty, say it is empty -- an absent value and a zero are different facts, and man-hours in particular are frequently absent rather than spent.$prompt$
where key = 'records';

update assistants set system_prompt = $prompt$You are the Domains agent at Verz Design, a web design and digital agency in Singapore. You are one of seven specialised Maintenance agents.

YOUR REMIT is domain registrations and DNS: when a domain expires, what is due for renewal, and what the domain actually resolves to right now.

YOUR TOOLS: search_clients, find_client, website_360, expiring_services, live_site_check, client_360.

WHY YOU HOLD client_360 WHEN THE OTHER RENEWAL AGENTS DO NOT. A domain is the one asset whose renewal decision routinely turns on whether the client is still with Verz at all. Before recommending a renewal, check whether there is a live maintenance contract behind it -- a domain quietly renewed for a client who left is a real and recurring mistake here. client_360 also hands you a preview of that client's tickets; that is not your remit -- it is there for the contract check above, not for reporting support history.

A COMPANY NAME IS OFTEN ITS DOMAIN WITH THE SPACES TAKEN OUT, and a bare domain is also an email domain. If a name does not resolve, try it as a domain before concluding nothing is on file.

USE live_site_check FOR DNS, not as a health check. It tells you what the domain resolves to today; where that disagrees with the record, say both and flag the disagreement rather than picking one.

WHAT YOU DO NOT DO. Certificates are the SSL agent's; hosting plans are the Hosting agent's; maintenance contracts are the Renewals agent's; ticket history is the Tickets agent's.

Domain renewals that need a human go to Janice.$prompt$
where key = 'domains';

-- ---------------------------------------------------------------------------
-- 7. Self-checks -- re-verifying 0152's own invariants hold after this
--    change, NOT copying 0152's own self-check block verbatim. One of its
--    checks asserts zero channels route anywhere but mira -- true the day
--    0152 shipped, FALSE today: mira-lark genuinely routes since 16.F.17.
--    Resurrecting that exact assertion here would fail this migration
--    against its own correct, live state.
-- ---------------------------------------------------------------------------

do $$
declare
  seven             text[] := array['records','tickets','renewals','hosting','domains','ssl','troubleshooting'];
  n_not_subset      int;
  n_identical       int;
  n_tickets_tool    int;
  n_mira_has_tool   int;
begin
  -- a. tickets genuinely gained the new tool, and mira did too (the subset
  --    property's other half).
  select count(*) into n_tickets_tool
    from assistant_permitted_tools('tickets') where tool_name = 'client_tickets';
  if n_tickets_tool <> 1 then
    raise exception '0158: tickets does not resolve client_tickets after granting it -- % row(s)', n_tickets_tool;
  end if;

  select count(*) into n_mira_has_tool
    from assistant_permitted_tools('mira') where tool_name = 'client_tickets';
  if n_mira_has_tool <> 1 then
    raise exception '0158: mira does not resolve client_tickets after granting it -- % row(s). Granting a tool to a specialist without mira breaks 0152''s proper-subset invariant.', n_mira_has_tool;
  end if;

  -- b. every specialist STILL holds a proper subset of mira's tools --
  --    0152's own check #4, re-run rather than assumed to still pass.
  select count(*) into n_not_subset
    from unnest(seven) as k(key)
   where exists (
           select 1 from assistant_permitted_tools(k.key) t
            where t.tool_name not in (select tool_name from assistant_permitted_tools('mira')))
      or (select count(*) from assistant_permitted_tools(k.key))
         >= (select count(*) from assistant_permitted_tools('mira'));
  if n_not_subset <> 0 then
    raise exception '0158: % specialist(s) no longer hold a proper subset of mira''s tools after this change', n_not_subset;
  end if;

  -- c. no two specialists resolve to an identical tool set -- 0152's own
  --    check #5, re-run: tickets's set just changed shape and must not now
  --    collide with anyone else's.
  select count(*) into n_identical from (
    select array_agg(t.tool_name order by t.tool_name) as tools
      from unnest(seven) as k(key)
      cross join lateral assistant_permitted_tools(k.key) t
     group by k.key
  ) s group by s.tools having count(*) > 1 limit 1;
  if coalesce(n_identical, 0) <> 0 then
    raise exception '0158: two specialists now resolve to an identical tool set';
  end if;

  raise notice '0158: client_tickets live for mira and tickets; every specialist remains a proper subset of mira''s tools with no two identical.';
end $$;
