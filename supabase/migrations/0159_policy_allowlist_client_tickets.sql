-- 0159 — §16.F.20 follow-up. client_tickets is real and wired; the policy
-- allowlist did not know that, and would have silently refused it.
--
-- ── WHAT WAS MISSED IN 0158 ──────────────────────────────────────────────
--
-- 0158 added client_tickets end to end through the registry: permissions,
-- tool_sources, assistant_tools (mira and tickets), assistant_sources, and
-- the two agents' prompts. `npm run eval:sources` passed clean. `npm run
-- gate` did not — 0133's seeded `unvetted_tool_requires_approval` policy
-- row hardcodes an `allowed_tool_names` list of exactly the 9 tools that
-- existed on 2026-08-24, checked live by `checkToolCallPolicies` in
-- route.ts on every real request. That call site sits downstream of
-- everything 0158 wired: a specialist correctly granted client_tickets by
-- the registry would still have had every call to it evaluate to
-- require_approval, refused in practice (0133's own comment on `action`:
-- "require_approval (403 today -- no approval mechanism exists yet, so
-- this is refuse in practice"). Measured live before this migration,
-- via the same evaluator route.ts calls:
--   {verdict: "require_approval", detail: "not covered by policy
--   \"unvetted_tool_requires_approval\": client_tickets"}
--
-- This is exactly the failure mode 0133's own header names as the
-- mechanism's reason to exist ("a tool nobody has vetted yet ... is
-- refused by construction") — working as designed, just not yet told
-- about a tool that has, in fact, now been vetted (read-only, scoped to
-- one client's own tickets, same shape as the other 9).
--
-- ── WHY THIS IS AN UPDATE, NOT AN EDIT TO 0133 ───────────────────────────
--
-- 0133 is already applied and immutable, the same rule every migration in
-- this repo follows. The seeded row is mutable data, not schema — updating
-- it is the intended path (0133's own header: "it stays dormant until
-- either a tool is added to the registry without a matching allowlist
-- entry ... or 16.B.3 gives this a second, real rule"). This is the first
-- of those two triggers actually firing.
--
-- ── WHAT CHANGES ──────────────────────────────────────────────────────────
--
-- allowed_tool_names gains 'client_tickets', going 9 -> 10. `reason` is
-- rewritten rather than left to describe a stale count and a stale date —
-- the same discipline CLAUDE.md names for the ROADMAP/blueprint pair,
-- applied to a policy row instead of a document.

update policies
set
  condition = jsonb_build_object(
    'allowed_tool_names', jsonb_build_array(
      'search_clients', 'find_client', 'client_360', 'website_360', 'knowledge_search',
      'expiring_services', 'expiring_maintenance', 'portfolio_summary', 'live_site_check',
      'client_tickets'
    )
  ),
  reason = 'docs/PERMISSIONS.md: actions above the lowest risk tier require a named human approval before executing, and requires_approval defaults to true for anything not already established as safe. This is the read-only allowlist that default applies to today -- measured 2026-08-26 against assistant_tools (10 tools across mira and its specialists, all enabled, all read-only by their own description) and lib/brain/tools.ts (the same 10). client_tickets (16.F.20) is the one addition since 0133''s original 9 -- a per-client Freshdesk ticket lookup, same read-only shape as the rest. A tool call outside this list has not been vetted and is refused until 16.B.3''s approval workflow exists to actually clear one.'
where policy_key = 'unvetted_tool_requires_approval';

-- ---------------------------------------------------------------------------
-- Assert the update actually landed in the shape policy.ts assumes
-- ---------------------------------------------------------------------------
do $$
declare
  seeded record;
  n_names int;
  has_client_tickets boolean;
begin
  select * into seeded from policies where policy_key = 'unvetted_tool_requires_approval';
  if seeded.id is null then
    raise exception '0159: unvetted_tool_requires_approval row is missing -- 0133 should have seeded it.';
  end if;
  if seeded.scope <> 'tool_call' or seeded.condition_type <> 'tool_not_in_allowed_set' or not seeded.active then
    raise exception '0159: the row no longer has the shape policy.ts assumes (scope=%, condition_type=%, active=%).',
      seeded.scope, seeded.condition_type, seeded.active;
  end if;

  select jsonb_array_length(seeded.condition -> 'allowed_tool_names') into n_names;
  if n_names <> 10 then
    raise exception '0159: allowed_tool_names has % entries after the update, expected 10 (the original 9 plus client_tickets).', n_names;
  end if;

  select (seeded.condition -> 'allowed_tool_names') ? 'client_tickets' into has_client_tickets;
  if not has_client_tickets then
    raise exception '0159: client_tickets is not in allowed_tool_names -- the update did not take.';
  end if;
end $$;
