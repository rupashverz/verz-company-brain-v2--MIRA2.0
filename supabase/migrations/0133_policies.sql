-- 0133 — §16.B.8. Policy as enforceable data, not prose.
--
-- ── WHAT WAS TRUE BEFORE THIS ───────────────────────────────────────────────
--
-- No `policies` table existed. Rules lived in three prose homes — CLAUDE.md,
-- docs/PERMISSIONS.md, the system prompt — and 16.B.3 (action risk tiers) has
-- "nowhere to store its rules" and 16.E.8 (policy outranks learned strategy)
-- "no policy to outrank learning with" until one exists. An "AI constitution"
-- document would have made it a FOURTH prose home, which is the opposite of
-- one source of truth.
--
-- ── docs/PERMISSIONS.md READ IN FULL, AND IT NAMES EXACTLY ONE RULE ─────────
--
-- The whole document is the `ai_actions` risk-tier contract: `risk_tier`
-- ('low' | 'medium' | 'high'), `requires_approval` (defaults TRUE), and
-- "medium/high risk actions check requires_approval and block on a human
-- setting status = 'approved' ... before executing — Phase 1-5 do not
-- implement any actions yet, so this is a contract for Phase 8 code to
-- follow, not something already wired up." Nothing else in the document is a
-- separate rule — this migration does not pick this rule over some other
-- candidate; it is the only one PERMISSIONS.md states.
--
-- MEASURED LIVE, 2026-08-24, before writing this: `ai_actions` has 0 rows.
-- `ai_decisions` has 0 rows. `assistant_tools` has exactly 9 rows, all
-- `enabled = true`, all `mira`, and they are exactly the 9 tools
-- `lib/brain/tools.ts` defines (search_clients, find_client, client_360,
-- website_360, knowledge_search, expiring_services, expiring_maintenance,
-- portfolio_summary, live_site_check) — every one of them read-only, the last
-- one saying so in its own description ("Read-only: it loads the page and
-- reads the certificate, and changes nothing"). CLAUDE.md's own "Read-only by
-- design" section makes the same claim for the whole system, verified in code
-- on 2026-08-15. So PERMISSIONS.md's rule is true today only because there is
-- nothing for it to refuse yet — the same shape 16.B.13's `assistant_links`
-- shipped empty, and 16.B.11/16.B.12's seeds landed changing nobody's access.
--
-- ── THE SHAPE: A CHECKED PREDICATE, NOT A RULE ENGINE ───────────────────────
--
-- `scope` says WHERE a rule is evaluated (one live value, tool_call — the
-- gateway's tool-offering step). `condition_type` says HOW the subject is
-- tested (one live value, tool_not_in_allowed_set) and `condition` carries
-- its parameters as jsonb. `action` is what happens when it fires: refuse,
-- require_approval or flag — the exact vocabulary 16.B.8's own text names.
-- Both enums are CHECK constraints with one live member each, mirroring
-- 0132's match_type in (full_name_ci): a second strategy (16.B.3's risk-tier
-- threshold, 16.E.8's learned-strategy scope) is an ADD CONSTRAINT away, not
-- a schema redesign, and a typo is refused at migration time.
--
-- Deliberately not a general-purpose expression language. `condition` is a
-- flat jsonb parameter bag for a named, closed strategy the reader already
-- knows how to evaluate — the same restraint capability_row_scopes shows by
-- keeping match_type a name rather than a stored SQL fragment.
--
-- ── THE ONE SEEDED RULE, AND WHY IT IS AN ALLOWLIST, NOT A DENYLIST ─────────
--
-- unvetted_tool_requires_approval: any tool call whose name is not on a
-- short, named, read-only list requires approval before it may be offered.
-- The list is the 9 real tools measured above.
--
-- It is an allowlist on purpose, not a list of "these specific tool names are
-- dangerous" (which would start empty and have to be maintained by hand every
-- time a new tool is added, and a maintained-by-hand denylist FAILS OPEN the
-- moment somebody forgets the update — isExternalDomain()'s own lesson: a
-- denylist of known vendors fails open the moment another agency joins the
-- tenant, so an unrecognised entrant gets nothing until a human looks at it,
-- which is the direction every other decision in this system fails). A tool
-- nobody has vetted yet, which given the system is read-only by design means
-- any future tool with a side effect, is refused by construction, not by
-- remembering to list it as risky.
--
-- ── WIRED, IN THE SAME COMMIT AS THE TABLE ───────────────────────────────────
--
-- apps/web/lib/brain/policy.ts reads this table and decides; the one call
-- site is apps/web/app/api/brain/ask/route.ts, immediately after `tools` is
-- resolved (allowedToolNames) — the earliest point in the route where this
-- rule's subject (which tools this request could reach) exists at all. See
-- policy.ts's own header for the exact reasoning on placement, on why an
-- undefined tool set (the service-caller path) is not evaluated, and on the
-- migrate-before-deploy handling for this table not existing yet.
--
-- ── BEHAVIOUR-PRESERVING ON THE DAY THIS LANDS, MEASURABLY SO ───────────────
--
-- 0 of the 9 real tools are outside the seeded allowlist, so this refuses
-- nobody today — the self-check below asserts the seeded list has exactly 9
-- entries, matching the measured count. It stays dormant until either a tool
-- is added to the registry without a matching allowlist entry (correctly
-- requires approval, since nobody has vetted it) or 16.B.3 gives this a
-- second, real rule to enforce.
--
-- ── WHAT THIS DOES NOT DO, SAID PLAINLY ─────────────────────────────────────
--
-- 1. No risk-tier taxonomy (READ/RECOMMEND/ACT/HIGH-RISK). That is 16.B.3's
--    own architecture to build; this table only knows vetted vs not, which is
--    the coarsest cut PERMISSIONS.md's rule survives being reduced to without
--    a tier system that does not exist in data anywhere yet.
-- 2. No learned_strategy scope for 16.E.8. The CHECK constraint on `scope`
--    has one member because nothing evaluates a second one today; adding it
--    is the ADD CONSTRAINT this migration's own design anticipates, not a
--    redesign.
-- 3. No admin UI, no per-role or per-agent policy scoping, no priority column
--    for resolving several fired policies against each other — the reader
--    picks the single most severe action (refuse over require_approval over
--    flag) among whatever fires, which needs no ordering column while exactly
--    one rule exists to fire.
-- 4. No FK from `condition`'s tool names to any catalog — Postgres has none,
--    the same admission 0132 makes for table_name/match_column. Named by
--    convention, checked live by `npm run eval:policy` against the real tool
--    registry rather than by a constraint the catalog cannot express.
-- 5. Does not reach the dify branch or the identity-question fast path in
--    route.ts — neither computes a tool set at all, so there is nothing for
--    this rule's subject to be. Named as a gap, not silently left uncovered;
--    see policy.ts's header.

-- ---------------------------------------------------------------------------
-- 1. The table
-- ---------------------------------------------------------------------------
create table if not exists policies (
  id             uuid primary key default gen_random_uuid(),
  policy_key     text not null unique,
  scope          text not null check (scope in ('tool_call')),
  condition_type text not null check (condition_type in ('tool_not_in_allowed_set')),
  condition      jsonb not null,
  action         text not null check (action in ('refuse', 'require_approval', 'flag')),
  reason         text not null,
  active         boolean not null default true,
  created_at     timestamptz not null default now()
);

comment on table policies is
  '16.B.8. Rules as data, read and refused against by the gateway (apps/web/lib/brain/policy.ts), shipped with that reader in the same commit. A row with active=false is kept for history but never evaluated. Three prose homes still exist (CLAUDE.md, docs/PERMISSIONS.md, the system prompt) and this table does not replace them -- it is where a rule becomes checkable once somebody decides it should be, not a mirror of everything either document says.';

comment on column policies.scope is
  'WHERE this rule is evaluated. One live value: tool_call (apps/web/app/api/brain/ask/route.ts, immediately after the tool set is resolved). A second scope (16.B.3: ai_action; 16.E.8: learned_strategy) is an ADD CONSTRAINT away.';

comment on column policies.condition_type is
  'HOW the subject is tested, a checked enum matching capability_row_scopes.match_type''s own discipline. One live value: tool_not_in_allowed_set -- condition holds {"allowed_tool_names": [...]}, and any offered tool name outside that list violates the rule. An unrecognised condition_type on an active row must be read as unresolved, never as satisfied -- see policy.ts''s evaluateToolCallPolicies for the fail-closed default this enum makes necessary.';

comment on column policies.action is
  'What happens when the condition is violated: refuse (403, no exceptions) | require_approval (403 today -- no approval mechanism exists yet, so this is refuse in practice until 16.B.3 builds one; kept distinct in the verdict so that wiring is additive, not a reinterpretation) | flag (logged, request proceeds). Several fired policies resolve to the single most severe action; there is no priority column while one rule exists to need one.';

-- ---------------------------------------------------------------------------
-- 2. The one seeded rule -- PERMISSIONS.md's only stated rule, as data
-- ---------------------------------------------------------------------------
insert into policies (policy_key, scope, condition_type, condition, action, reason, active)
values (
  'unvetted_tool_requires_approval',
  'tool_call',
  'tool_not_in_allowed_set',
  jsonb_build_object(
    'allowed_tool_names', jsonb_build_array(
      'search_clients', 'find_client', 'client_360', 'website_360', 'knowledge_search',
      'expiring_services', 'expiring_maintenance', 'portfolio_summary', 'live_site_check'
    )
  ),
  'require_approval',
  'docs/PERMISSIONS.md: actions above the lowest risk tier require a named human approval before executing, and requires_approval defaults to true for anything not already established as safe. This is the read-only allowlist that default applies to today -- measured 2026-08-24 against assistant_tools (9 rows, all enabled) and lib/brain/tools.ts (the same 9, all read-only by their own description). A tool call outside this list has not been vetted and is refused until 16.B.3''s approval workflow exists to actually clear one.',
  true
)
on conflict (policy_key) do nothing;

-- ---------------------------------------------------------------------------
-- 3. RLS -- a new table ships with it off unless stated (verz-supabase-rls-gap)
-- ---------------------------------------------------------------------------
alter table policies enable row level security;

drop policy if exists "policies_read_authenticated" on policies;
create policy "policies_read_authenticated"
  on policies for select to authenticated using (true);

-- No insert/update/delete policy for any role: a policy row changes what the
-- gateway refuses, so it is written by migration or service_role only, the
-- same posture capability_row_scopes and role_capabilities already have.

-- ---------------------------------------------------------------------------
-- 4. Assert what this migration is actually FOR
-- ---------------------------------------------------------------------------
do $$
declare
  n_active  int;
  seeded    record;
  n_names   int;
begin
  select count(*) into n_active from policies where active;
  if n_active < 1 then
    raise exception '0133: policies has no active rows -- the mechanism would ship with nothing to prove it is not decorative.';
  end if;

  select * into seeded from policies where policy_key = 'unvetted_tool_requires_approval';
  if seeded.id is null then
    raise exception '0133: the unvetted_tool_requires_approval seed row is missing.';
  end if;
  if seeded.scope <> 'tool_call' or seeded.condition_type <> 'tool_not_in_allowed_set' or not seeded.active then
    raise exception '0133: the seeded row does not have the shape lib/brain/policy.ts assumes (scope=%, condition_type=%, active=%).',
      seeded.scope, seeded.condition_type, seeded.active;
  end if;
  if seeded.action <> 'require_approval' then
    raise exception '0133: the seeded row''s action is %, expected require_approval.', seeded.action;
  end if;

  select jsonb_array_length(seeded.condition -> 'allowed_tool_names') into n_names;
  -- 9, matching assistant_tools measured live above -- not asserted as "at
  -- least 9", because a silent drift from the real registry (fewer or more)
  -- is exactly the state this migration's own header warns is now checked by
  -- `npm run eval:policy` rather than assumed correct forever.
  if n_names <> 9 then
    raise exception '0133: seeded allowed_tool_names has % entries, expected 9 (measured live 2026-08-24 against assistant_tools).', n_names;
  end if;
end $$;
