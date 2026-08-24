-- 0131 — §16.B.13. Level 4 — agent -> agent, and it must be evaluated with
-- the USER's rights, never the calling agent's.
--
-- ── THE MISTAKE THIS ITEM NAMES, AND WHY IT RECURS AT THIS LEVEL ────────────
--
-- `serviceCallerExemption` (lib/brain/access.ts) used to exempt any caller
-- holding a service token, unconditionally. The Lark webhook is trusted
-- infrastructure, so it authenticates with the service token; it also passes
-- the asker's open_id. Exempting on the token alone meant every question from
-- Lark skipped the whitelist entirely — flipping BRAIN_ACCESS_MODE to
-- whitelist would have changed nothing while looking like it had. The fix:
-- a service token attests WHERE a request came from, not that it is on
-- nobody's behalf. When a trusted caller names a person, it is asking ON
-- BEHALF of that person, and that person is who the check is about.
--
-- Agent A calling agent B is the same shape one layer up: A is trusted
-- infrastructure asking for a person, and that person — never A — is who
-- reach into B is checked against. Today there is exactly one agent (mira),
-- so there is no real edge to grant and no real call to observe. That is a
-- reason to build the mechanism correctly now, not a reason to defer it —
-- 16.B.11's own precedent (a department gate over one department, proven with
-- a constructed case) is the shape this migration and its probe repeat.
--
-- ── TWO SEPARATE FACTS, COMPOSED, NEITHER ALONE IS THE ANSWER ───────────────
--
-- "May A call B at all" (a fact about two agents) and "does the ORIGINAL USER
-- reach B" (a fact about a person and one agent) are different questions, and
-- 16.B.13 requires BOTH:
--
--   1. assistant_links   — an explicit allow-listed edge, caller -> target.
--                          Structural. Says nothing about any one person.
--   2. resolve_access_context(), called with the ORIGINAL USER's identity and
--      the TARGET agent — the EXACT function a direct human request to B
--      would call. Not restated: lib/brain/agent-links.ts's decideAgentCall()
--      consumes the same BrainIdentity resolveIdentity() already produces,
--      composing 16.B.11's department gate and 16.B.12's agent/source gate
--      for free rather than reimplementing either — the readFixtureDates()
--      failure this repo keeps re-learning, aimed at a permission check this
--      time rather than a date.
--
-- Neither table below stores a capability or a role. That is deliberate:
-- level 4 is "is this edge open, and does this person reach the far end", not
-- a THIRD copy of who-may-do-what. The capability system (0029) and the
-- agent-reach system (0108/0117/0129) are not duplicated here, they are
-- CALLED — see lib/brain/agent-links.ts.
--
-- ── WHAT "THE CALL LOOKS LIKE" IS DELIBERATELY NOT HERE ─────────────────────
--
-- 16.B.15 — "agent to agent is a CAPABILITY CALL, never a conversation",
-- e.g. request_renewal_status(client_id) rather than free text — settles the
-- SHAPE of a delegated request. 16.B.13 settles WHOSE RIGHTS apply. Neither
-- table below carries a column for which capability was requested inside the
-- target agent, because that shape does not exist yet and a column nothing
-- can populate is exactly the `client.money`-gates-nothing failure this repo
-- has already shipped more than once. When 16.B.15 lands, its request name is
-- additive to assistant_calls, not a reason to have guessed one now.
--
-- ── THE NEW HISTORICAL-BUG SHAPE THIS ITEM ADDS, BEYOND WHAT 16.B.11 NEEDED ─
--
-- serviceCallerExemption's fix required a NAMED PERSON for the exemption to
-- be WITHHELD. Level 4 has no exemption to withhold in the first place — an
-- agent-to-agent call that names no user must be refused outright, and NOT by
-- falling through to resolveIdentity()'s "unknown person" branch, which reads
-- BRAIN_ACCESS_MODE's allow_all default (the LIVE default, per access.ts) as
-- permission. An unnamed agent-to-agent caller is not "an unrecognised
-- person", which allow_all exists to let through — it is a caller that never
-- named anyone, and the two must not be read the same way. decideAgentCall()
-- in lib/brain/agent-links.ts refuses this case (`no_user_identity`) BEFORE
-- any round trip that could reach that branch. Proven in
-- scripts/agent-links-probe.mjs and evals/agent-links.mjs.
--
-- ── WHY A TABLE, NOT A COLUMN ────────────────────────────────────────────────
--
-- docs/ROADMAP.md 16.F.3.1, written before this migration: "allowed_agents is
-- 16.B.13's edge list... a join table beats a column here: an agent's
-- permitted roles is many-to-many and an array column would be the
-- hand-maintained list this repo has already been bitten by." Same reasoning
-- applied one level up — an agent's permitted CALLERS is many-to-many too.
--
-- ── NOTHING IS SEEDED, AND THAT IS THE HONEST STATE, NOT A GAP ──────────────
--
-- assistants holds exactly one row (mira) as of this migration. There is no
-- second agent to grant an edge to, so inventing one — even a self-referential
-- "mira may call mira" row — would be exactly the fake-edge shape this item's
-- own text warns against ("say so plainly rather than inventing a fake one").
-- assistant_links ships empty. The self-check below asserts that as a fact
-- about today, not a permanent invariant: the day 16.F.9 registers a second
-- agent, a real edge becomes a data change here, never a schema change — the
-- entire point of building this as a table now.
--
-- ── LOGGED, PER CALL — THE tool_calls DISCIPLINE, A SEPARATE TABLE ──────────
--
-- assistant_calls is NOT a repurposed tool_calls row. tool_calls records a
-- TOOL invocation inside one agent's own reasoning loop (search_clients,
-- client_360, ...); assistant_calls records a GATEWAY DECISION — did this
-- delegation cross the gateway at all — the same kind of event resolveIdentity
-- itself represents rather than a step inside one agent's tool use. Same
-- discipline as tool_calls (0049) all the same: a short verdict and reason,
-- NEVER a result payload. There is no payload to log yet — this table records
-- whether the call was PERMITTED, not what it returned.
--
-- ── RLS: THE SAME SHAPE AS EVERY SIBLING TABLE, IN THIS MIGRATION, NOT LATER
-- ────────────────────────────────────────────────────────────────────────────
--
-- 0080 exists because seven tables shipped RLS-less and were live-readable and
-- (for one of them) live-writable through the anon key shipped in every
-- browser page load, for however long it took Supabase's advisor to notice.
-- Both tables below enable RLS and grant `authenticated` read-only in THIS
-- migration, matching 0117's tool_sources exactly, rather than trusting a
-- future sweep to find them.

-- ---------------------------------------------------------------------------
-- 1. THE EDGE LIST — structural, per pair of agents, not per person
-- ---------------------------------------------------------------------------
create table if not exists assistant_links (
  caller_key  text not null references assistants(key) on delete cascade,
  target_key  text not null references assistants(key) on delete cascade,
  status      text not null default 'active' check (status in ('active','paused')),
  -- Free text, matching employee_adjustments.reason (0029) — why this edge
  -- exists, for whoever reviews /admin once this is rendered there (16.F.3.1).
  reason      text,
  created_by  uuid references employees(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (caller_key, target_key),
  -- An agent does not need a grant to call itself — that is not delegation,
  -- it is the agent continuing its own reasoning loop. Refused structurally
  -- so a self-row can never be mistaken for a real edge later; decideAgentCall
  -- in lib/brain/agent-links.ts refuses the same shape one layer up, before
  -- this table is even queried, so the constraint is a backstop and not the
  -- only gate.
  constraint assistant_links_no_self_edge check (caller_key <> target_key)
);

do $$
begin
  if not exists (
    select 1 from pg_trigger where tgname = 'trg_set_updated_at' and tgrelid = 'assistant_links'::regclass
  ) then
    create trigger trg_set_updated_at before update on assistant_links
      for each row execute function set_updated_at();
  end if;
end $$;

alter table assistant_links enable row level security;
drop policy if exists "assistant_links readable by authenticated" on assistant_links;
create policy "assistant_links readable by authenticated"
  on assistant_links for select to authenticated using (true);

comment on table assistant_links is
  '16.B.13, level 4. The explicit allowed-edge list: which agent may call which other agent, checked BEFORE the target is ever reached. Structural only — grants nothing to any person and duplicates neither the capability system (0029) nor the agent-reach system (0108/0117/0129); resolving whether the ORIGINAL USER on whose behalf a call is made reaches the target agent is decideAgentCall() in lib/brain/agent-links.ts, which composes resolve_access_context() rather than re-deriving it. Ships EMPTY: assistants holds one row (mira) at the time of this migration, so there is no real second agent to grant an edge to. The day a second agent is registered (16.F.9), a real edge is a data change here, not a schema change.';

-- ---------------------------------------------------------------------------
-- 2. THE LOG — every evaluation, whatever the verdict, never a payload
-- ---------------------------------------------------------------------------
create table if not exists assistant_calls (
  id            uuid primary key default gen_random_uuid(),
  caller_key    text not null references assistants(key) on delete cascade,
  target_key    text not null references assistants(key) on delete cascade,
  -- The ORIGINAL user the call was made on behalf of — null only when the
  -- call was refused before anyone could be identified (no_user_identity).
  -- NOT a foreign key to a service-caller concept: level 4 has no machine
  -- exemption, so a null here is always a refusal, never a legitimate grant.
  employee_id   uuid references employees(id) on delete set null,
  channel_key   text references channels(key) on delete set null,
  -- No FK on purpose, matching tool_calls.conversation_id (0049): written by
  -- a call that may still be mid-flight, so a hard reference would reject the
  -- one row most worth keeping if the caller errors before the conversation
  -- row is written.
  conversation_id uuid,
  verdict       text not null check (verdict in (
                   'allowed', 'no_user_identity', 'self_call',
                   'edge_not_allowed', 'user_not_permitted'
                 )),
  -- The underlying BrainIdentity.reason when verdict = user_not_permitted
  -- (suspended / department_not_permitted / agent_not_permitted /
  -- unknown_person) — carried through, not re-derived, so this table never
  -- disagrees with what resolveIdentityFromContext actually decided.
  reason        text,
  created_at    timestamptz not null default now()
);

create index if not exists idx_assistant_calls_target_time
  on assistant_calls (target_key, created_at desc);
create index if not exists idx_assistant_calls_refused
  on assistant_calls (verdict, created_at desc) where verdict <> 'allowed';

alter table assistant_calls enable row level security;
drop policy if exists "assistant_calls readable by authenticated" on assistant_calls;
create policy "assistant_calls readable by authenticated"
  on assistant_calls for select to authenticated using (true);

comment on table assistant_calls is
  '16.B.13, level 4. One row per agent-to-agent call this mechanism evaluates — what was asked (caller_key -> target_key), on whose behalf (employee_id), and the verdict. Written by lib/brain/agent-links.ts''s resolveAgentCall(), fire-and-forget like touch_employee (0029) so a logging failure is never the reason a call is refused or delayed. Deliberately NOT a tool_calls row: tool_calls records a tool invocation inside one agent''s own reasoning loop, this records whether a delegation crossed the gateway at all. Never a result payload, matching tool_calls'' own discipline (0049) — this table records permission, not output. No column for which capability inside the target was requested: that shape is 16.B.15''s, and does not exist yet.';

-- ---------------------------------------------------------------------------
-- 3. Assert what this migration is actually FOR — the 0126/0129/0130 shape
-- ---------------------------------------------------------------------------
do $$
declare
  n_links            int;
  n_assistants       int;
  n_self_edge_conop  int;
  rls_links          boolean;
  rls_calls          boolean;
  n_verdicts         int;
begin
  -- Ships empty. Asserted as a fact about TODAY (assistants holds one row),
  -- not a permanent rule — the next migration to touch this table is a real
  -- edge, not this one re-run.
  select count(*) into n_links from assistant_links;
  if n_links <> 0 then
    raise exception '0131: assistant_links should ship with 0 rows (nothing to seed — only one real agent exists today), found %', n_links;
  end if;

  select count(*) into n_assistants from assistants;
  if n_assistants <> 1 then
    raise exception '0131: this migration''s own header claims exactly one assistants row exists today; found %. The empty seed above may no longer be the honest state — re-read before assuming it still is.', n_assistants;
  end if;

  -- The self-edge guard is a backstop for a real constraint, not a comment —
  -- confirmed present rather than assumed, the same discipline 0129 applied
  -- to assistants.department_key's NOT NULL.
  select count(*) into n_self_edge_conop
    from pg_constraint
   where conname = 'assistant_links_no_self_edge' and conrelid = 'assistant_links'::regclass;
  if n_self_edge_conop <> 1 then
    raise exception '0131: assistant_links_no_self_edge constraint is missing — a self-referencing edge would be insertable.';
  end if;

  select relrowsecurity into rls_links from pg_class where oid = 'assistant_links'::regclass;
  select relrowsecurity into rls_calls from pg_class where oid = 'assistant_calls'::regclass;
  if not (rls_links and rls_calls) then
    raise exception '0131: RLS is not enabled on both new tables (links=%, calls=%) — 0080''s gap, recreated.', rls_links, rls_calls;
  end if;

  select count(*) into n_verdicts
    from pg_constraint
   where conname = 'assistant_calls_verdict_check' and conrelid = 'assistant_calls'::regclass;
  if n_verdicts <> 1 then
    raise exception '0131: assistant_calls.verdict has no CHECK constraint — a typo''d verdict would insert silently and every count downstream would be wrong.';
  end if;
end $$;
