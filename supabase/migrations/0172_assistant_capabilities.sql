-- Verz Company Brain — 0172: assistant_capabilities — 16.G.1, the agent
-- capability matrix.
--
-- ── WHY THIS EXISTS NOW, STATED PLAINLY ─────────────────────────────────────
--
-- Phase G is "on trigger only, never ahead". This item's trigger — "three or
-- more agents can plausibly handle the same task" — is the ONE of fifteen that
-- has fired: measured 2026-08-29, six tools are held by three or more of the
-- eight agents. It was then deliberately held anyway, on the argument that
-- span detection and fan-out already arbitrate and no case had been observed
-- where that routing picks wrong.
--
-- Rupash overruled that, explicitly and knowing the reasoning. Recorded here
-- because a future reader should be able to tell an item built on a fired
-- trigger from one built on a whim, and because the argument for holding it is
-- still the honest assessment of its value.
--
-- ── WHAT ACTUALLY HAPPENS TODAY WHEN AGENTS COMPETE ─────────────────────────
--
-- `decideAgentFromRules` (agent-router.ts) returns EXACTLY ONE agent or
-- nothing:
--
--     return hit.length === 1 ? hit[0] : null;
--
-- So when two or more specialists' markers fire, the router gives up and the
-- department generalist answers — which holds every specialist's tools, so the
-- answer is produced but without the narrower framing the specialist exists
-- for. That fall-through is deliberate and SAFE, and its comment is right:
-- picking either of two agents for a genuinely two-part question answers half
-- of it out of a tool set built for the other half.
--
-- This table does not change that. It adds one thing: when several agents
-- match, a DECLARED precedence can resolve the tie — but only where the
-- overlap is a specificity ordering rather than a genuine span.
--
-- ── IT CAN ONLY NARROW. THAT IS THE SAFETY PROPERTY ─────────────────────────
--
-- Three constraints, each closing a way this could make routing worse:
--
--   1. It is consulted ONLY when the rules already produced MORE THAN ONE
--      match. A single unambiguous match is never revisited, so the matrix
--      cannot redirect a question the rules already answered.
--   2. It can only choose from among the agents that ALREADY matched. It
--      cannot introduce an agent the question did not point at.
--   3. If the tie does not resolve to exactly one strictly-highest precedence,
--      it falls through to today's behaviour unchanged. Ambiguity stays
--      ambiguous rather than being resolved by list order — which is the
--      failure this table would otherwise become.
--
-- So the worst case is that it never fires and behaviour is what it is today.
--
-- ── PRECEDENCE IS SPECIFICITY, NOT IMPORTANCE ───────────────────────────────
--
-- A higher number means "this agent is the more specific owner of that
-- subject", never "this agent matters more". `ssl` outranks `hosting` on a
-- certificate question because a certificate is its whole remit, not because
-- certificates are more important than servers. Seeds below carry that
-- reasoning per row so a future edit does not quietly turn it into a
-- popularity order.

create table assistant_capabilities (
  assistant_key text not null references assistants(key) on delete cascade,
  capability    text not null,

  -- Higher wins, and only among agents that already matched. Deliberately
  -- sparse: an agent with no row for a capability simply does not compete for
  -- it, rather than competing at zero.
  precedence integer not null default 0 check (precedence between 0 and 100),

  -- Why this agent owns this subject, in words. Not decoration: the whole risk
  -- of a precedence table is that somebody later reorders it by intuition, and
  -- a row that has to justify itself is harder to reorder carelessly.
  rationale text not null,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (assistant_key, capability)
);

comment on table assistant_capabilities is
  '16.G.1 — which agent is the more SPECIFIC owner of a subject, used ONLY to break a tie when agent rules already matched more than one agent. Never introduces an agent the question did not point at, and never revisits an unambiguous match. Precedence is specificity, not importance.';
comment on column assistant_capabilities.precedence is
  'Higher wins among agents that ALREADY matched. Sparse by design: no row means the agent does not compete for that capability, which is different from competing at zero.';

-- Seeded only where the overlap is a real specificity ordering. Deliberately
-- NOT seeded for every pair of agents that share a tool: most of those overlaps
-- are genuine spans, where falling through to the generalist or fanning out is
-- the correct answer and a tie-break would be actively wrong.
insert into assistant_capabilities (assistant_key, capability, precedence, rationale) values
  ('ssl', 'certificate', 90,
   'A certificate is ssl''s entire remit. hosting and domains both mention certificates in passing because a cert lives on a host and covers a domain, but neither owns the subject.'),
  ('domains', 'registration', 90,
   'Registrar, nameservers and expiry of the NAME itself. hosting matches domain words because a site is served under one, but the registration is not its subject.'),
  ('hosting', 'server', 90,
   'The plan, the box and the panel. domains and ssl both reference the server because that is where they land, without owning it.'),
  ('tickets', 'support_history', 90,
   'What was raised and how it was resolved. records also surfaces tickets inside a client 360, which is why both match a question about past problems — but tickets is where that question belongs.'),
  ('renewals', 'contract_expiry', 90,
   'Maintenance-plan contract dates. domains and ssl also carry expiry dates, so an expiry question matches three agents; only renewals owns the CONTRACT.'),
  ('records', 'client_record', 80,
   'The client 360 itself. Lower than the others on purpose: records is the broad view, so when a narrower agent also matches, the narrower one should win.');

alter table assistant_capabilities enable row level security;

create policy "assistant_capabilities readable by authenticated"
  on assistant_capabilities for select
  to authenticated
  using (true);

do $$
declare
  v_rows int;
  v_dupes int;
begin
  select count(*) into v_rows from assistant_capabilities;
  if v_rows < 6 then
    raise exception '0172: expected the six seeded capability rows, found %.', v_rows;
  end if;

  -- EVERY SEEDED AGENT MUST EXIST. The FK enforces it, but a failure here
  -- names the agent rather than printing a constraint violation.
  if exists (
    select 1 from assistant_capabilities ac
     where not exists (select 1 from assistants a where a.key = ac.assistant_key)
  ) then
    raise exception '0172: a capability row names an agent that does not exist.';
  end if;

  -- THE PROPERTY THAT MAKES A TIE-BREAK POSSIBLE. Two agents at the same
  -- precedence for one capability cannot resolve anything — the resolver
  -- requires a STRICT maximum and would fall through, so such a row is a row
  -- that looks like configuration and does nothing.
  select count(*) into v_dupes
    from (
      select capability, precedence
        from assistant_capabilities
       group by capability, precedence
      having count(*) > 1
    ) d;
  if v_dupes > 0 then
    raise exception '0172: % capability/precedence pair(s) are tied — a tie cannot break a tie.', v_dupes;
  end if;
end
$$;
