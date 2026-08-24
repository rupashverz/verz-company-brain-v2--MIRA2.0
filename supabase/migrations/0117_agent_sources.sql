-- 0117 — §16.B.12. `assistant_sources` starts bounding what an agent reads.
--
-- ── WHAT WAS TRUE BEFORE THIS ───────────────────────────────────────────────
--
-- `assistant_sources` has existed since 0029 and holds three rows — mira →
-- laravel, lark, freshdesk. It is read in exactly one place:
-- `app/admin/assistants/[key]/page.tsx:72`, the admin page that RENDERS it
-- under the heading "Data sources — What MIRA reads". No tool consults it.
--
-- That is worse than unread. `role_assistants` sat unread until 0108 and said
-- nothing to anybody; this one is read IN ORDER TO BE DISPLAYED, so the console
-- states an agent's reach as though it bounded the agent while every tool
-- reaches every connection. Same family as `client.money` gating nothing for
-- two days, `model_providers.status` changing nothing, and the three unread
-- `channels.config` keys — a control that looks configured and is not.
--
-- ── WHAT A "SOURCE" IS IN THIS SCHEMA, MEASURED RATHER THAN ASSUMED ─────────
--
-- A source is a `connections` row: an EXTERNAL SYSTEM the Brain syncs from. It
-- is not a knowledge document and not a table. Measured on v2 2026-08-24:
--
--     connections            5 rows   laravel · lark · freshdesk ·
--                                     lark_directory · live_checks
--     assistant_sources      3 rows   all of them mira → {laravel,lark,freshdesk}
--     assistants             1 row    mira
--     assistant_tools        9 rows   all enabled
--
-- and each connection's sync writes a known set of tables, which is what makes
-- the tool → source map below a measurement instead of an opinion:
--
--     laravel         sync-laravel.mjs      clients, contacts, websites,
--                                           maintenance_plans, maintenance_types
--     lark            sync-lark.mjs         clients, contacts, websites,
--                                           service_lines
--     freshdesk       sync-freshdesk.mjs    tickets
--     live_checks     check-live-vs-records.mjs   site_checks
--     lark_directory  sync-lark-users.mjs   employees, employee_emails, roles
--
-- ── TWO CONNECTIONS THE CONSOLE WAS NOT DECLARING, AND ONE IT SHOULD NOT ────
--
-- `knowledge_search` reads `knowledge_documents`, 16 rows, 15 of them ingested
-- from a Lark Wiki by `sync-lark-wiki.mjs` (R7, 2026-08-16). **There has never
-- been a `connections` row for it**, so the most-used non-client corpus in the
-- system was reachable by a tool and invisible to the screen that claims to
-- list what MIRA reads. This migration adds it.
--
-- `client_360` and `website_360` read `site_checks`, which the `live_checks`
-- sweep writes — and 0041 says of that connection "Deliberately NOT linked into
-- assistant_sources", on the reasoning that the sweep is platform-wide while
-- MIRA calls `live_site_check` on demand. **That reasoning was right about the
-- SWEEP and this migration reverses the conclusion**, because the question the
-- table answers has changed: it used to mean "which syncs belong on this
-- agent's page" and now means "which stores may this agent's tools reach". By
-- the second meaning MIRA plainly reaches live-check data — `client_360`
-- returns `live_findings` out of `site_checks` on every call. Recorded as a
-- reversal rather than quietly done, because 0041's sentence is still in the
-- tree and a reader who finds it should find this too.
--
-- `lark_directory` is deliberately NOT linked, and that decision stands: it
-- feeds access control, spans every assistant, and no tool reads `employees`.
-- Checked, not assumed — `grep 'from("employees")' lib/brain/tools.ts` is empty.
--
-- ── THE PATTERN IS THE ONE ALREADY THERE, NOT A FOURTH MECHANISM ────────────
--
-- 16.B.12: *"`allowedToolNames` already has the right shape: the agent's tools
-- ∩ the asker's capabilities, so a tool the agent has and the person does not
-- is simply absent. That intersection generalises to sources."* So it does, and
-- it stays ONE intersection with a third term rather than a second gate:
--
--     offered = assistant_tools(agent)
--             ∩ {t : sources(t) ⊆ assistant_sources(agent)}     <- new
--             ∩ {t : capability(t) ∈ capabilities(person)}
--
-- The first two terms are per-AGENT and are what `assistant_permitted_tools()`
-- below computes; the third is per-PERSON and stays in `lib/brain/access.ts`
-- where it already is.
--
-- ── ONE DEFINITION OF THE RULE, TWO CALLERS ────────────────────────────────
--
-- `allowedToolNames` has two paths — the set precomputed by
-- `resolve_access_context` (0113) and the query it falls back to when the
-- identity was resolved without naming an agent. Writing the source rule into
-- the composite alone would leave the fallback unbounded, and writing it into
-- both would be two implementations of one rule: the `readFixtureDates()`
-- failure this repo keeps re-learning, applied to a permission check.
--
-- So the rule lives in `assistant_permitted_tools()` and BOTH call it. The
-- fallback swaps one round trip for one round trip; the composite absorbs it
-- with no extra trip at all, which is what 16.B.16.4 requires of anything added
-- to this path.
--
-- ── WHY tool_sources IS A TABLE AND NOT A CONSTANT IN tools.ts ──────────────
--
-- Because `assistant_tools` already is one. That table has mapped tool_name →
-- permission_key since 0029: a tool's REQUIREMENTS are data in this schema
-- already, and a second tool-requirement list in a different language, read by
-- a different layer, is how the two disagree. It is also the only shape SQL can
-- read, and the rule has to be in SQL for the paragraph above to hold.
--
-- The risk a table carries is that somebody edits it into disagreeing with the
-- code. `npm run eval:sources` is the answer, in both directions — a tool with
-- no row is unreachable, a row with no tool is a bound over something that does
-- not exist. Exactly the assertion `check-tool-reachability.mjs` already makes
-- about `assistant_tools`, for exactly the reason it exists: `website_360` was
-- built, dispatched, documented and unreachable, and nothing failed.
--
-- ── MEASURED BEFORE SWITCHING IT ON, BECAUSE THIS REFUSES REAL TOOLS ────────
--
-- The condition 0108 shipped under: a fail-closed control is safe to switch on
-- when it refuses nobody who is not already refused. Run against the live rows,
-- with the three sources that existed and no new ones, this gate would have
-- removed TWO of MIRA's nine tools from all 126 staff:
--
--     knowledge_search   needs lark_wiki    — no connections row existed
--     live_site_check    needs live_checks  — not in assistant_sources
--     client_360         needs live_checks  — same
--     find_client        needs live_checks  — same
--     website_360        needs live_checks  — same
--
-- five, in fact, and `client_360` is the most-used tool in the system. That is
-- a behaviour change, so the seeds below exist to make it not one: with
-- `lark_wiki` added as a connection and both it and `live_checks` linked to
-- mira, all nine tools remain offered and **nobody loses anything today**.
--
-- The gate is still real: `npm run probe:sources` removes one source inside a
-- transaction it rolls back and shows the tools going away, with real ids.
--
-- ── FAIL DIRECTION ──────────────────────────────────────────────────────────
--
-- A tool is offered only when every source it reads is one the agent holds AND
-- it declares at least one source. The second half is not redundant: "every
-- element of the empty set is permitted" is TRUE, so a tool with no
-- `tool_sources` row would sail through the subset test and be offered by
-- default. That is CP8 in this file's own vocabulary — an empty row cannot
-- corroborate — and it is why a new tool is refused until it is declared,
-- rather than being unbounded until somebody notices.
--
-- A connection being `paused` or `error` does NOT withdraw a tool. That is a
-- statement about whether the sync ran, not about whether the agent may read
-- what it already brought in; conflating them would take `client_360` away from
-- everybody the morning the Laravel VPS is down, which is the morning it is
-- most needed.

-- ---------------------------------------------------------------------------
-- 1. The Lark Wiki is a connection. It has been feeding MIRA since 2026-08-16.
-- ---------------------------------------------------------------------------
insert into connections (key, name, kind, status, schedule)
values (
  'lark_wiki',
  'Lark Wiki SOP library',
  'lark_wiki',
  'active',
  'manual — scripts/sync-lark-wiki.mjs, under Rupash''s own lark-cli OAuth'
)
on conflict (key) do update
  set name = excluded.name, schedule = excluded.schedule;

-- ---------------------------------------------------------------------------
-- 2. Declare what MIRA actually reads, so the gate below refuses nobody today
-- ---------------------------------------------------------------------------
insert into assistant_sources (assistant_key, connection_key)
values ('mira', 'lark_wiki'), ('mira', 'live_checks')
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- 3. Which connections a tool's results can contain
-- ---------------------------------------------------------------------------
--
-- Read off the implementations rather than guessed. `lib/brain/tools.ts`,
-- `client360.ts` and `website360.ts` between them touch:
--
--   search_clients        clients, contacts, maintenance_plans,
--                         client_aliases, websites            laravel + lark
--   find_client           search_clients then client_360      all four
--   client_360            + service_lines, tickets, site_checks,
--                         v_client_rollup, v_website_status   all four
--   website_360           + v_uptime_signal (over tickets)    all four
--   knowledge_search      knowledge_documents                 lark_wiki
--   expiring_services     v_service_expiry ← service_lines    lark
--   expiring_maintenance  v_maintenance_expiry ← maintenance_plans  laravel
--   portfolio_summary     maintenance_plans + service_lines   laravel + lark
--   live_site_check       the live server, and the connection
--                         row that already models that sweep  live_checks
--
-- THE LIMIT OF THIS MECHANISM, SAID OUT LOUD RATHER THAN DISCOVERED LATER.
-- These rows are a claim about what the CODE reads, and nothing detects the day
-- a tool starts reading one more store. `eval:sources` catches an undeclared
-- TOOL; it cannot catch an undeclared TABLE. The narrowest example is already
-- in the tree: `search_clients` queries `v_client_rollup`, a view that joins
-- `tickets` — but it selects only `client_id, lifecycle`, and `lifecycle` is
-- derived from `maintenance_plans` and `service_lines` alone. So it is laravel
-- + lark today and one added column away from needing freshdesk, with nothing
-- that would fail. Re-read the implementation when you change what a tool
-- selects, the same standing obligation as `summariseToolResult`.
--
-- ALL, not ANY. `client_360` returns Lark service lines beside Laravel
-- contracts beside Freshdesk tickets, so an agent that may not read Lark may
-- not be handed `client_360` — the result would carry Lark rows. Returning the
-- tool minus the buckets it may not show is row-and-field scoping, which is
-- 16.B.14.2's "rows first, fields second" and is a different item; this one
-- enforces at the granularity the system actually has, which is the tool.
create table if not exists tool_sources (
  tool_name      text not null,
  connection_key text not null references connections(key) on delete restrict,
  primary key (tool_name, connection_key)
);

insert into tool_sources (tool_name, connection_key) values
  ('search_clients',       'laravel'),
  ('search_clients',       'lark'),
  ('find_client',          'laravel'),
  ('find_client',          'lark'),
  ('find_client',          'freshdesk'),
  ('find_client',          'live_checks'),
  ('client_360',           'laravel'),
  ('client_360',           'lark'),
  ('client_360',           'freshdesk'),
  ('client_360',           'live_checks'),
  ('website_360',          'laravel'),
  ('website_360',          'lark'),
  ('website_360',          'freshdesk'),
  ('website_360',          'live_checks'),
  ('knowledge_search',     'lark_wiki'),
  ('expiring_services',    'lark'),
  ('expiring_maintenance', 'laravel'),
  ('portfolio_summary',    'laravel'),
  ('portfolio_summary',    'lark'),
  ('live_site_check',      'live_checks')
on conflict do nothing;

alter table tool_sources enable row level security;
drop policy if exists "tool_sources readable by authenticated" on tool_sources;
create policy "tool_sources readable by authenticated"
  on tool_sources for select to authenticated using (true);

comment on table tool_sources is
  '16.B.12. Which connections a TOOL''s results can contain — read off the implementations in lib/brain/tools.ts, client360.ts and website360.ts, not declared by hand. A property of the code, kept as data because assistant_tools already keeps a tool''s permission_key as data and because assistant_permitted_tools() has to read it in SQL. A tool with NO row here is REFUSED, not unbounded: "every element of the empty set is permitted" is true, so absence has to be a refusal or a new tool would ship unbounded by default. npm run eval:sources asserts both directions against the tool list in the source file.';

comment on table assistant_sources is
  '16.B.12. Which CONNECTIONS an agent may draw on — enforced on the request path since 0117 via assistant_permitted_tools(), not merely displayed. Before that its only reader was app/admin/assistants/[key]/page.tsx, which renders it as "What MIRA reads": worse than unread, because the console stated the agent''s reach as though it bounded the agent while every tool reached every connection. Same shape as role_assistants before 0108 and client.money before 0046. Measured before switching it on: enforcing the three rows that existed would have removed five of MIRA''s nine tools, so 0117 first adds the lark_wiki connection nobody had modelled and links live_checks (reversing 0041''s "deliberately NOT linked", which was right about the sweep and wrong once this table became enforcement) — after which the gate refuses nobody on the day it lands.';

comment on table connections is
  'External systems the Brain reads. An agent''s DATA sources are the ones linked to it through assistant_sources, which bounds what its tools may reach (0117). lark_directory is platform-wide and deliberately not linked: it feeds access control and no tool reads employees.';

-- ---------------------------------------------------------------------------
-- 4. THE RULE, in one place, called by both readers
-- ---------------------------------------------------------------------------
--
-- Returns the agent's tools that are enabled AND bounded by its sources, each
-- with the capability its caller must hold. It stops there deliberately: the
-- per-person half of the intersection stays in lib/brain/access.ts, because
-- this function does not know who is asking and 0113's split — the function
-- REPORTS, the resolver DECIDES — is what keeps the refusal ORDER load-bearing
-- in one place.
create or replace function public.assistant_permitted_tools(p_assistant_key text)
returns table (tool_name text, capability_key text)
language sql
stable
security definer
set search_path = public
as $$
  select distinct t.tool_name, pm.capability_key
    from public.assistant_tools t
    join public.permissions pm on pm.key = t.permission_key
   where coalesce(p_assistant_key, '') <> ''
     and t.assistant_key = p_assistant_key
     -- the console's off switch, checked first, exactly as it was
     and t.enabled
     -- DECLARED. Not redundant with the subset test below: an undeclared tool
     -- has an empty source set, and the empty set is a subset of everything.
     and exists (
       select 1 from public.tool_sources ts where ts.tool_name = t.tool_name)
     -- BOUNDED. Every connection this tool can return rows from is one this
     -- agent draws on. ALL of them, not any — see the note above the table.
     and not exists (
       select 1
         from public.tool_sources ts
        where ts.tool_name = t.tool_name
          and not exists (
            select 1
              from public.assistant_sources s
             where s.assistant_key = t.assistant_key
               and s.connection_key = ts.connection_key));
$$;

revoke all on function public.assistant_permitted_tools(text) from public;
revoke all on function public.assistant_permitted_tools(text) from anon;
revoke all on function public.assistant_permitted_tools(text) from authenticated;
grant execute on function public.assistant_permitted_tools(text) to service_role;

comment on function public.assistant_permitted_tools(text) is
  '16.B.12. The agent half of the tool intersection: which of an agent''s enabled tools are bounded by the connections it draws on. Called by resolve_access_context (no extra round trip) and by allowedToolNames''s fallback (one trip for one trip), so the source rule has ONE definition rather than one per path. Returns the capability each tool needs and stops there — the per-person half stays in lib/brain/access.ts, keeping 0113''s split between reporting and deciding. A tool with no tool_sources row is refused; a paused connection is not a refusal. EXECUTE is service_role only: Supabase''s default privileges grant anon, authenticated and service_role BY NAME, so revoking PUBLIC alone would leave this callable with the key published in the browser bundle (0116''s lesson).';

-- ---------------------------------------------------------------------------
-- 5. The composite gains the source bound and no round trip
-- ---------------------------------------------------------------------------
--
-- 0113's function, unchanged except that its `tools` CTE now calls the function
-- above instead of joining assistant_tools itself. Everything else — the
-- identity resolution, `caps`, the NULL-vs-FALSE meaning of
-- `reaches_assistant`, the jsonb shape — is byte-for-byte what 0113 shipped,
-- because this migration is about what BOUNDS the tools and not about who is
-- asking. `probe-access-context.mjs` compares the composite against the legacy
-- path on `allowed`, `reason`, the matched employee and the capability set, and
-- none of those move.
--
-- No new key on the returned jsonb, deliberately. A `source_keys` field would
-- read nicely in a trace and would be read by nothing — which is the exact
-- defect this migration exists to close, recreated one table over.
create or replace function public.resolve_access_context(
  p_lark_open_id  text default null,
  p_email         text default null,
  p_assistant_key text default null,
  p_channel_key   text default null
)
returns jsonb
language sql
stable
security definer
set search_path = public
as $fn$
-- >>> BODY — extracted verbatim by apps/web/scripts/probe-sources.mjs, the same
-- way probe-access-context.mjs extracts 0113's. The probe runs THIS text, so a
-- probe that passes is a statement about the migration and not about a copy. >>>
with by_open_id as (
  select e.id, e.full_name, e.email, e.role_key, e.is_super_admin
    from public.employees e
   where coalesce(p_lark_open_id, '') <> ''
     and e.lark_open_id = p_lark_open_id
     and e.active
   limit 1
),
by_email as (
  select e.id, e.full_name, e.email, e.role_key, e.is_super_admin
    from public.employees e
   where not exists (select 1 from by_open_id)
     and coalesce(p_email, '') <> ''
     and e.id = (select public.employee_by_email(p_email))
     and e.active
   limit 1
),
who as (
  select * from by_open_id
  union all
  select * from by_email
),
caps as (
  select distinct c.capability_key
    from who w
    cross join lateral public.employee_capabilities(w.id, p_channel_key) as c
),
tools as (
  -- 16.B.12. The agent's tools ∩ the agent's sources, then ∩ this person's
  -- capabilities. One definition of the source rule, shared with the fallback
  -- path in allowedToolNames — see assistant_permitted_tools above.
  select distinct t.tool_name
    from public.assistant_permitted_tools(p_assistant_key) t
   where t.capability_key in (select capability_key from caps)
)
select jsonb_build_object(
  'employee', (select to_jsonb(w) from who w),
  'capabilities', coalesce(
    (select jsonb_agg(c.capability_key order by c.capability_key) from caps c), '[]'::jsonb),
  'reaches_assistant', case
    when coalesce(p_assistant_key, '') = '' then null
    else (select public.employee_reaches_assistant(w.id, p_assistant_key) from who w)
  end,
  'tool_names', coalesce(
    (select jsonb_agg(t.tool_name order by t.tool_name) from tools t), '[]'::jsonb)
)
-- <<< BODY <<<
$fn$;

revoke all on function public.resolve_access_context(text, text, text, text) from public;
revoke all on function public.resolve_access_context(text, text, text, text) from anon;
revoke all on function public.resolve_access_context(text, text, text, text) from authenticated;
grant execute on function public.resolve_access_context(text, text, text, text) to service_role;

comment on function public.resolve_access_context(text, text, text, text) is
  '16.B.16.4, bounded by sources in 16.B.12. Everything the request path needs to decide whether somebody may be answered, in ONE round trip: who they are (lark_open_id first, then email alias), their effective capabilities, whether their role reaches the named agent, and which of that agent''s tools they may be offered — now the agent''s tools ∩ the agent''s connections ∩ this person''s capabilities, with the source half delegated to assistant_permitted_tools() so the fallback path in allowedToolNames applies the same rule rather than a second copy of it. It REPORTS; lib/brain/access.ts DECIDES, because the refusal ORDER — resolver error, then agent_not_permitted, then suspended — is load-bearing. reaches_assistant is NULL when no agent was named. service_role only, with anon and authenticated revoked by name.';
