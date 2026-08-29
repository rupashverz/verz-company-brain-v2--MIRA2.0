-- Verz Company Brain — 0175: `learning_candidates`, and the invariant that
-- bounds it. 16.E.2 and 16.E.8 together, deliberately.
--
-- ── WHY THESE TWO IN ONE MIGRATION ──────────────────────────────────────────
--
-- 16.E.2 is the table a learning system writes proposals into. 16.E.8 is the
-- rule that a learned change may never rewrite a binding policy — *"a learning
-- system that can rewrite its own constraints has none."*
--
-- Landing the table first and the rule later would leave a window in which
-- proposals can be recorded against anything, and the rule would then arrive as
-- a migration that has to reckon with rows written under the old freedom.
-- Shipping the constraint WITH the table means there is no such window, and it
-- makes 16.E.8 a CHECK rather than a convention — which matters because this
-- repo's own record is that *"a rule written down is not a rule enforced"*,
-- having broken rule S5 twice inside the file documenting it.
--
-- ── NOTHING WRITES TO THIS YET, AND THAT IS DELIBERATE ──────────────────────
--
-- Phase E's gate — 50+ clusters or 1,000 questions — has NOT fired: there are
-- 198 real human questions. So this is the substrate, built ahead of its
-- trigger on Rupash's instruction, and **no clustering job exists to fill it.**
--
-- That is a real hazard and it is named here rather than left to be found: an
-- empty table with a vector column sat in this schema for fifteen days
-- (`knowledge_chunks`, migration 0002) and read as a working capability. This
-- one carries exactly the same risk. `docs/ROADMAP.md` 16.E.2 says it is
-- unpopulated, and `npm run triggers` reports the gate it is waiting on.
--
-- ── THE COLUMNS ARE THE AUDIT TRAIL, NOT THE PROPOSAL ───────────────────────
--
-- 16.E.2's own wording is *"signal, cluster, proposed change, surface, eval
-- result, decision, decider — learning that cannot be audited cannot be trusted
-- with this data."* Every one of those is a column, because the failure mode of
-- a learning system is not a bad proposal; it is a good-looking proposal nobody
-- can trace back to what suggested it. A row here must answer, on its own: what
-- did we observe, what did we want to change, did it test better, who said yes.

create table learning_candidates (
  id uuid primary key default gen_random_uuid(),

  -- WHAT WAS OBSERVED. `signal_kind` names the family, `signal_refs` points at
  -- the actual rows — conversation ids, tool_call ids — so a proposal can be
  -- re-derived from evidence rather than believed.
  signal_kind text not null
    check (signal_kind in (
      'dead_end',          -- search returned nothing (the /admin/platform/quality signal)
      'negative_feedback', -- a thumbs-down, or a bare "wrong" in Lark
      'low_confidence',    -- 0174's derived score, below threshold
      'repeated_question', -- the same thing asked many ways
      'escalation'         -- a human had to take it over
    )),
  signal_refs uuid[] not null default '{}',

  -- WHAT THEY HAVE IN COMMON. Null until clustering runs; a candidate can exist
  -- from a single strong signal without belonging to a cluster.
  cluster_key text,
  cluster_size int check (cluster_size is null or cluster_size > 0),

  -- WHAT IS PROPOSED, and against what.
  --
  -- `target_kind` is where 16.E.8 lives. Deliberately NOT an open text column:
  -- the point of the invariant is that the set of things a learned change may
  -- touch is CLOSED, and 'policy' is not in it. An open column would quietly
  -- make the rule a convention again.
  target_kind text not null
    check (target_kind in ('prompt', 'tool_description', 'routing_rule', 'knowledge_document', 'threshold')),
  target_ref text,
  proposed_change jsonb not null,
  rationale text not null,

  -- WHERE IT SHOWED. A proposal never surfaced to a person and a proposal a
  -- person declined are different outcomes, and folding them together is the
  -- "unrated is never neutral" failure in a new table.
  surfaced_at timestamptz,

  -- DID IT TEST BETTER. Null means not evaluated, which must never read as
  -- passed.
  eval_result text check (eval_result is null or eval_result in ('better', 'same', 'worse', 'errored')),
  eval_ref text,

  -- WHO SAID YES. A decision with no decider is the thing this table exists to
  -- prevent.
  decision text not null default 'proposed'
    check (decision in ('proposed', 'accepted', 'rejected', 'superseded', 'applied', 'rolled_back')),
  decided_by uuid references employees(id),
  decided_at timestamptz,
  decision_note text,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- A DECISION REQUIRES A DECIDER AND A TIME. Enforced rather than trusted:
  -- 'accepted' with a null `decided_by` is exactly the row that would later be
  -- read as "the system approved it", and no such row may exist.
  constraint learning_candidates_decided_has_decider check (
    decision in ('proposed', 'superseded')
    or (decided_by is not null and decided_at is not null)
  ),

  -- APPLYING SOMETHING NEVER EVALUATED IS THE FAILURE THIS TABLE GUARDS
  -- AGAINST. A candidate may be accepted on human judgement, but it may not
  -- reach the system without a recorded verdict.
  constraint learning_candidates_applied_was_evaluated check (
    decision <> 'applied' or eval_result is not null
  )
);

comment on table learning_candidates is
  '16.E.2 — the audit trail for anything the system proposes to change about itself: what was observed, what it would change, whether it tested better, and who decided. Learning that cannot be audited cannot be trusted with this data. UNPOPULATED as of 0175 — Phase E''s gate (50+ clusters or 1,000 questions) has not fired at 198 real human questions, and no clustering job exists yet.';

comment on column learning_candidates.target_kind is
  '16.E.8 IS THIS COLUMN. The closed set of things a learned change may touch, and ''policy'' is deliberately absent: a learning system that can rewrite its own constraints has none. A CHECK rather than a convention, because this repo''s record is that a rule written down is not a rule enforced.';
comment on column learning_candidates.eval_result is
  'NULL means not evaluated, which must never read as passed — the rule 0051 applies to unrated feedback. The applied_was_evaluated constraint makes it structural rather than remembered.';
comment on column learning_candidates.signal_refs is
  'The actual rows that produced this candidate, so a proposal can be re-derived from evidence rather than believed. A candidate whose signals cannot be inspected is an assertion.';

create index learning_candidates_decision_idx on learning_candidates (decision, created_at desc);
create index learning_candidates_cluster_idx on learning_candidates (cluster_key) where cluster_key is not null;

drop trigger if exists trg_set_updated_at on learning_candidates;
create trigger trg_set_updated_at before update on learning_candidates
  for each row execute function set_updated_at();

alter table learning_candidates enable row level security;
-- Service role only. This table decides what the system does to itself; a
-- browser session has no reason to reach it directly, and the console will read
-- it through a route that applies its own checks.
create policy "learning_candidates service only"
  on learning_candidates for all
  to service_role
  using (true) with check (true);

do $$
begin
  -- 16.E.8, PROVEN BY TRYING TO BREAK IT rather than asserted.
  --
  -- Inserting a probe row is safe HERE in a way it was not in 0174: that table
  -- is the live conversation log feeding the spend cap and the dashboards; this
  -- one is empty, brand new, and read by nothing. The emptiness is asserted at
  -- the end rather than assumed from the rollback.
  begin
    insert into learning_candidates (signal_kind, target_kind, proposed_change, rationale)
    values ('dead_end', 'policy', '{}'::jsonb, '0175 invariant probe');
    raise exception '0175: a candidate targeting POLICY was accepted — 16.E.8 is not enforced.';
  exception
    when check_violation then
      null;  -- correct: refused
  end;

  begin
    insert into learning_candidates (signal_kind, target_kind, proposed_change, rationale, decision)
    values ('dead_end', 'prompt', '{}'::jsonb, '0175 decider probe', 'accepted');
    raise exception '0175: an accepted candidate with no decider was allowed.';
  exception
    when check_violation then
      null;  -- correct: refused
  end;

  begin
    insert into learning_candidates (signal_kind, target_kind, proposed_change, rationale, decision, decided_at)
    values ('dead_end', 'prompt', '{}'::jsonb, '0175 eval probe', 'applied', now());
    raise exception '0175: an unevaluated candidate was allowed to be applied.';
  exception
    when check_violation then
      null;  -- correct: refused
  end;

  if (select count(*) from learning_candidates) <> 0 then
    raise exception '0175: a probe row survived — the table must be left empty.';
  end if;
end
$$;
