-- 0135 — §16.B.3. Action risk tiers made architectural, not conventional.
--
-- ── WHAT WAS TRUE BEFORE THIS ───────────────────────────────────────────────
--
-- docs/PERMISSIONS.md states one concrete rule (0133's own header already
-- established this by reading the whole document): `ai_actions.risk_tier`
-- ('low' | 'medium' | 'high'), `requires_approval` (defaults true), and
-- "medium/high risk actions check requires_approval and block on a human
-- setting status = 'approved' ... before executing." `ai_actions` (0003) has
-- carried risk_tier and requires_approval since the Phase-1 scaffold — this
-- item does not create that storage, it makes the RULE enforceable rather
-- than merely documented next to an unconstrained column.
--
-- MEASURED LIVE, 2026-08-24, before writing this: ai_actions has 0 rows,
-- ai_decisions has 0 rows (unchanged since 0133 measured the same pair).
-- risk_tier carries NO check constraint today — pg_constraint on ai_actions
-- shows only four FKs and a primary key; any string could be inserted as a
-- "risk tier" and nothing would notice. policies carries exactly one active
-- row, scoped tool_call, per 0133 — confirmed live, not assumed from that
-- migration's own comment.
--
-- ── THE NAMING DISCREPANCY, RECONCILED ──────────────────────────────────────
--
-- This item's own roadmap text reads "READ -> RECOMMEND -> ACT -> HIGH-RISK,
-- approval required from ACT upward" — four names that appear NOWHERE else in
-- this codebase: not in docs/PERMISSIONS.md, not in ai_actions' own column
-- comment, not in policy.ts before this migration. docs/PERMISSIONS.md and
-- ai_actions.risk_tier (real schema since 0003, i.e. written before this
-- roadmap item's own prose) both use a THREE-way low/medium/high vocabulary,
-- with concrete worked examples per tier (clear cache = low, DNS change =
-- medium, production deploy = high). Schema wins: this migration keeps
-- risk_tier three-valued and CHECK-constrains it to exactly that vocabulary,
-- rather than widening the column to a fourth value nothing else names or
-- would know how to populate.
--
-- The roadmap's four-name arrow is not WRONG, it is a narrative gloss on the
-- same contract at different grain, and the mapping is worth writing down
-- once rather than re-deriving per reader:
--
--   READ       an ordinary tool call — never reaches ai_actions at all.
--              Already governed by 0133's tool_call-scope policy; this item
--              adds nothing at this tier.
--   RECOMMEND  risk_tier = 'low'. PERMISSIONS.md: "Default requires_approval
--              = false once the system has a track record" — logged, not
--              gated, matching a recommendation that does not itself act.
--   ACT        risk_tier = 'medium'. PERMISSIONS.md: "Default
--              requires_approval = true until there's enough history to
--              reconsider case by case."
--   HIGH-RISK  risk_tier = 'high'. PERMISSIONS.md: "Always requires_approval
--              = true, no exceptions, regardless of AI confidence."
--
-- "Approval required from ACT upward" and "medium/high risk actions ...
-- block on a human setting status = 'approved'" are the same sentence in two
-- vocabularies. See lib/brain/policy.ts's own §16.B.3 header for this same
-- table kept beside the code that enforces it, so a reader who arrives via
-- either document lands on the same mapping.
--
-- ── THE SHAPE: ONE MORE SCOPE, ONE MORE CONDITION_TYPE, EXACTLY AS RESERVED ─
--
-- 0133's own header: "A second scope (16.B.3: ai_action; 16.E.8:
-- learned_strategy) is an ADD CONSTRAINT away, not a schema redesign." This is
-- that ADD CONSTRAINT, for the scope it already named.
--
-- `ai_action` policies are evaluated against ONE proposed action's risk_tier
-- at a time — never a set the way tool_call evaluates a whole offered tool
-- list, because an ai_actions row is proposed and executed individually, not
-- in a batch. `risk_tier_requires_approval` is checked the SAME way
-- tool_not_in_allowed_set is: the condition names the SAFE side
-- (`tiers_not_requiring_approval`), and anything not on it — medium, high, or
-- a tier nobody has named yet — requires approval. An allowlist, not a
-- denylist, for the identical reason 0133 gives: a maintained-by-hand list of
-- "these tiers are dangerous" fails OPEN the moment a new tier is added and
-- nobody updates it (isExternalDomain()'s own lesson, restated); naming the
-- safe tier fails CLOSED on anything else by construction. See
-- lib/brain/policy.ts's evaluateActionRiskPolicies for the reader.
--
-- ── THE SECOND, SMALLER GAP THIS ALSO CLOSES ────────────────────────────────
--
-- ai_actions.risk_tier being unconstrained is itself the "conventional, not
-- architectural" failure this item's own title names, one level down from the
-- policy question: even a perfect policy reader is only as good as the values
-- it can see, and today a typo ('High', 'medium ', 'critical') would simply
-- never match the allowlist and silently fail closed in a way indistinguishable
-- from a deliberate high-risk action — correct behaviour by accident, not by
-- design. ai_actions_risk_tier_check makes the vocabulary itself a schema
-- fact. Safe to add today: 0 rows exist to violate it, measured live above.
--
-- ── BEHAVIOUR-PRESERVING ON THE DAY THIS LANDS, MEASURABLY SO ───────────────
--
-- The system is read-only by design (CLAUDE.md's own section, verified in
-- code) — no tool call ever inserts an ai_actions row, so
-- checkActionRiskPolicies has no live caller and this rule fires on nothing
-- today. Unlike 0133's seed (which could at least be measured against 9 real
-- tools already in production use), this seed is inert by construction: there
-- is no ACT-tier or HIGH-RISK-tier action anywhere in this codebase to be
-- behaviour-preserving ABOUT. scripts/action-risk-tiers-probe.mjs constructs
-- one instead, inside a transaction that is rolled back, because that is the
-- only kind of proof available before Phase 8 exists. Said plainly rather
-- than skipped, or oversold as something live traffic already exercised.
--
-- ── WHAT THIS DELIBERATELY DOES NOT DO ──────────────────────────────────────
--
-- 1. No route.ts call site. checkToolCallPolicies answers "which tools may
--    this conversation be OFFERED" — a question that exists on every request
--    today. checkActionRiskPolicies answers "may THIS PROPOSED ACTION execute
--    now" — a question with no subject anywhere in this codebase, because
--    nothing ever proposes an action yet. Forcing a call site into route.ts
--    would check a fabricated subject against a real gate, which proves
--    nothing and reads as more finished than it is. The real call site is
--    Phase 8's action-execution dispatcher, which does not exist yet — see
--    lib/brain/policy.ts's §16.B.3 header for exactly where it would sit once
--    it does.
-- 2. No change to ai_actions.status or its vocabulary (pending, approved,
--    rejected, executed, failed, verified) — untouched, still unconstrained,
--    because this item is about risk_tier and the approval GATE, not a
--    general schema hardening pass over a table nothing writes to yet.
-- 3. No admin UI for approving a pending action — docs/PERMISSIONS.md's own
--    words: "A dedicated approval UI/inbox only becomes necessary once
--    Phase 8's medium/high-risk actions need a faster human review loop than
--    'read a private note.'" Still true; still not this item's job.
-- 4. Does not widen policies_action_check — the seeded rule uses
--    require_approval, already a valid member since 0133.

-- ---------------------------------------------------------------------------
-- 1. Widen policies.scope and policies.condition_type — the two ADD
--    CONSTRAINTs 0133 reserved. Idiom per 0134 (drop-if-exists, re-add,
--    self-check below that the OLD member survives, not just the new one).
-- ---------------------------------------------------------------------------
alter table policies drop constraint if exists policies_scope_check;
alter table policies add constraint policies_scope_check
  check (scope in ('tool_call', 'ai_action'));

alter table policies drop constraint if exists policies_condition_type_check;
alter table policies add constraint policies_condition_type_check
  check (condition_type in ('tool_not_in_allowed_set', 'risk_tier_requires_approval'));

comment on column policies.scope is
  'WHERE this rule is evaluated. tool_call (apps/web/app/api/brain/ask/route.ts, immediately after the tool set is resolved) | ai_action (16.B.3 — evaluated against one proposed ai_actions row''s risk_tier, wherever Phase 8''s action-execution code eventually calls checkActionRiskPolicies; no such caller exists today, see lib/brain/policy.ts). A third scope (16.E.8: learned_strategy) is still an ADD CONSTRAINT away.';

comment on column policies.condition_type is
  'HOW the subject is tested. tool_not_in_allowed_set: condition holds {"allowed_tool_names": [...]}, any offered tool outside it violates. risk_tier_requires_approval (16.B.3): condition holds {"tiers_not_requiring_approval": [...]}, any proposed action whose risk_tier is not on that list — and whose status is not already ''approved'' — violates. Both are allowlists: an unrecognised condition_type on an active row must be read as unresolved and FAILS CLOSED, never as satisfied — see policy.ts''s evaluateToolCallPolicies and evaluateActionRiskPolicies for the identical discipline applied to two different subjects.';

-- ---------------------------------------------------------------------------
-- 2. ai_actions.risk_tier: make the vocabulary a schema fact, not a comment
--    beside an unconstrained column. Safe today — measured live above, 0 rows
--    exist to violate it.
-- ---------------------------------------------------------------------------
alter table ai_actions drop constraint if exists ai_actions_risk_tier_check;
alter table ai_actions add constraint ai_actions_risk_tier_check
  check (risk_tier in ('low', 'medium', 'high'));

comment on column ai_actions.risk_tier is
  'docs/PERMISSIONS.md''s three tiers, now schema-enforced (16.B.3, ai_actions_risk_tier_check) rather than only a comment next to an unconstrained column. Maps onto this item''s own roadmap prose (READ -> RECOMMEND -> ACT -> HIGH-RISK) as: READ is a tool call, never a row here; RECOMMEND = low; ACT = medium; HIGH-RISK = high. See migration 0135''s own header for the full reconciliation, and lib/brain/policy.ts''s evaluateActionRiskPolicies for what reads this value before an action may execute.';

-- ---------------------------------------------------------------------------
-- 3. The one seeded rule — PERMISSIONS.md's medium/high approval contract,
--    as data, the same way 0133 seeded its one tool_call rule.
-- ---------------------------------------------------------------------------
insert into policies (policy_key, scope, condition_type, condition, action, reason, active)
values (
  'medium_high_risk_actions_require_approval',
  'ai_action',
  'risk_tier_requires_approval',
  jsonb_build_object('tiers_not_requiring_approval', jsonb_build_array('low')),
  'require_approval',
  'docs/PERMISSIONS.md: "Medium ... Default requires_approval = true until there''s enough history to reconsider case by case" and "High ... Always requires_approval = true, no exceptions, regardless of AI confidence." Low-risk actions ("Default requires_approval = false once the system has a track record") are the one tier this rule clears without a human. Inert today: measured live 2026-08-24, ai_actions has 0 rows — there is no ACT-tier or HIGH-RISK-tier action anywhere in this codebase for this rule to have fired on yet. scripts/action-risk-tiers-probe.mjs constructs one to prove the mechanism works.',
  true
)
on conflict (policy_key) do nothing;

-- ---------------------------------------------------------------------------
-- 4. Assert what this migration is actually FOR
-- ---------------------------------------------------------------------------
do $$
declare
  scope_def      text;
  cond_def       text;
  tier_def       text;
  seeded         record;
  n_safe_tiers   int;
  n_active_total int;
begin
  select pg_get_constraintdef(oid) into scope_def
    from pg_constraint where conname = 'policies_scope_check' and conrelid = 'policies'::regclass;
  if scope_def is null or scope_def not like '%tool_call%' or scope_def not like '%ai_action%' then
    raise exception '0135: policies_scope_check does not carry both tool_call and ai_action — found: %', coalesce(scope_def, '(missing)');
  end if;

  select pg_get_constraintdef(oid) into cond_def
    from pg_constraint where conname = 'policies_condition_type_check' and conrelid = 'policies'::regclass;
  if cond_def is null or cond_def not like '%tool_not_in_allowed_set%' or cond_def not like '%risk_tier_requires_approval%' then
    raise exception '0135: policies_condition_type_check does not carry both tool_not_in_allowed_set and risk_tier_requires_approval — found: %', coalesce(cond_def, '(missing)');
  end if;

  select pg_get_constraintdef(oid) into tier_def
    from pg_constraint where conname = 'ai_actions_risk_tier_check' and conrelid = 'ai_actions'::regclass;
  if tier_def is null or tier_def not like '%low%' or tier_def not like '%medium%' or tier_def not like '%high%' then
    raise exception '0135: ai_actions_risk_tier_check is missing or incomplete — found: %', coalesce(tier_def, '(missing)');
  end if;

  select * into seeded from policies where policy_key = 'medium_high_risk_actions_require_approval';
  if seeded.id is null then
    raise exception '0135: the medium_high_risk_actions_require_approval seed row is missing.';
  end if;
  if seeded.scope <> 'ai_action' or seeded.condition_type <> 'risk_tier_requires_approval' or not seeded.active then
    raise exception '0135: the seeded row does not have the shape lib/brain/policy.ts assumes (scope=%, condition_type=%, active=%).',
      seeded.scope, seeded.condition_type, seeded.active;
  end if;
  if seeded.action <> 'require_approval' then
    raise exception '0135: the seeded row''s action is %, expected require_approval.', seeded.action;
  end if;

  select jsonb_array_length(seeded.condition -> 'tiers_not_requiring_approval') into n_safe_tiers;
  if n_safe_tiers <> 1 or not (seeded.condition -> 'tiers_not_requiring_approval' ? 'low') then
    raise exception '0135: seeded tiers_not_requiring_approval is not exactly ["low"] — found: %', seeded.condition -> 'tiers_not_requiring_approval';
  end if;

  -- 0133's original tool_call row must still be exactly as it was — this
  -- migration widens, it must never narrow or duplicate.
  select count(*) into n_active_total from policies where active;
  if n_active_total <> 2 then
    raise exception '0135: expected exactly 2 active policy rows after this migration (0133''s original plus this one), found %.', n_active_total;
  end if;
end $$;
