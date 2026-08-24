-- 0136 — ROADMAP 16.C.1. The shadow runner: replay real, already-answered
-- questions through a CANDIDATE reasoner/model config and diff the new answer
-- against the one already on record, without ever serving the new one.
--
-- ── WHY THIS IS NOT corpus_runs/corpus_results (16.A.1, migration 0105) ─────
--
-- 16.C.2's own header draws the line this table has to respect: "does an
-- implementation honour the interface" (conformance) is a different question
-- from "if we swapped it, would real answers change, and is that change good
-- or bad" (this). The golden corpus asks a THIRD, related but distinct
-- question — a CURATED set with graded ground truth, run before and after a
-- swap. A shadow run has no ground truth at all: the only thing it knows is
-- what MIRA already told someone, which 0105's own header already warns is
-- "what the system said, not what was true" (the CareCorner conversation,
-- 71bfc46c). So a shadow result is never scored pass/fail — it is scored
-- CHANGED/UNCHANGED against history, which is a weaker and more honest claim.
-- Reusing corpus_runs.verdict's PASS/FAIL vocabulary here would imply a
-- correctness judgement this table does not and cannot make.
--
-- ── WHAT "CANDIDATE" MEANS TODAY, AND WHY TWO AXES ARE RECORDED ─────────────
--
-- There is one real Reasoner (`direct`, lib/brain/reasoner-interface.ts) and
-- one provider (Moonshot) in production, so "a candidate reasoner or model"
-- cannot mean swapping either of those wholesale yet. Two axes inside the
-- existing system ARE genuinely swappable per-request today, both already
-- wired through `/api/brain/ask` for exactly this kind of benchmarking:
--
--   tier            forces cheap/medium/strong — a real different `modelId`
--                   per lib/brain/llm/registry.ts, service-caller only
--   prompt_version  forces a saved assistant_prompt_versions row instead of
--                   the live prompt, per 15.0.4/16.0.2.8
--
-- `candidate_axis` names which one a given run varied; `candidate_value` is
-- the tier name or the prompt_version_id. Both columns exist, rather than one
-- optimistically-named `model`, because the day a second Reasoner or provider
-- is registered, a third axis value is a new allowed string here, not a new
-- table.
--
-- ── THE CAVEAT THIS SCHEMA MAKES IMPOSSIBLE TO FORGET ───────────────────────
--
-- Forcing `tier` requires calling `/api/brain/ask` as a bare service caller
-- (no employeeEmail) — `identity.isServiceCaller` is what the route's tier
-- override checks, and it goes false the moment an email is also supplied
-- (lib/brain/access.ts). A bare service caller gets `capabilities: undefined`,
-- i.e. FULL, unredacted access — which the ORIGINAL asker may not have had.
-- So a tier-forced shadow run can differ from history for a reason that has
-- nothing to do with the tier: it saw more than the first asker did.
-- `identity_preserved` records, per row, whether the historical asker's
-- capability regime was actually reproduced on the shadow call, so a reader
-- can tell which rows carry this confound rather than trusting the runner's
-- own claim about it. `axis_applied` is the companion check: whether the
-- ledger row the shadow call itself produced actually confirms the requested
-- axis took effect (`routing_label` starting `forced:`, or `prompt_version_id`
-- matching) — the same discipline as 16.C.2's guarantee 5, "the guarantee is
-- that the VALUE lands, not that the column exists."
--
-- ── NO GROUND TRUTH, SO NO PASS/FAIL — outcome IS THE VERDICT VOCABULARY ────
--
--   unchanged   the structural diff (see evals/shadow-run.mjs) found no
--               difference worth a human's attention
--   changed     it did: a hedge/no-record status flip, a figure that no
--               longer matches, or a different set of tools called
--   error       the candidate call itself failed (network, 5xx, refusal)
--   skipped     selected but not asked (e.g. a dry run)
--
-- ── WHAT THIS MIGRATION DELIBERATELY DOES NOT DO ────────────────────────────
--
-- * It does not touch `ai_conversations` or `tool_calls`. Exercising the
--   candidate necessarily creates a normal, `source='eval'`-tagged row there —
--   every reasoner-exercising eval in this repo does the same, for the same
--   reason (reasoner-conformance.mjs's header: raw Node cannot resolve the
--   `@/lib` aliases inside the reasoner, and identity/capability resolution
--   has to be exercised for real, not mocked). What this table owns is the
--   COMPARISON, which does not exist anywhere else. The one table a shadow
--   call structurally cannot reach is `answer_cache` — `source='eval'` alone
--   makes `cacheEligibility()` refuse it (lib/brain/answer-cache.ts), before
--   `isServiceCaller` is even considered — so a shadow answer can never be
--   served back to a future real asker. That is the guarantee this migration
--   relies on rather than re-implements.
-- * It stores no question catalogue. Unlike corpus_questions, a shadow
--   sample is drawn fresh from `ai_conversations` on every run
--   (scripts/shadow-sample.mjs) — there is nothing to curate, because the
--   whole point is REAL history, not a maintained list.
-- * It computes no p-value. corpus-compare.mjs's McNemar test needs graded
--   PASS/FAIL outcomes on both sides of a paired comparison; a shadow result
--   has no ground truth to grade against, only a structural diff against a
--   single historical answer. What this table borrows from that file is the
--   DISCIPLINE, not the formula: `noise_floor_repeats`/`noise_floor_flips` on
--   `shadow_runs` measure how often the SAME candidate config disagrees with
--   itself on a repeat ask, the same question corpus-compare.mjs's `--churn`
--   asks of the golden corpus, so a raw "N changed" count is never reported
--   without the self-noise it should be read against.
-- * RLS is on from the first line, per 0080 — shadow_results.answer holds
--   real client answers, same posture as corpus_results.

create table if not exists shadow_runs (
  id uuid primary key default gen_random_uuid(),

  label text not null,
  candidate_axis text not null check (candidate_axis in ('tier', 'prompt_version')),
  candidate_value text not null,
  target_url text not null,

  started_at  timestamptz not null default now(),
  finished_at timestamptz,

  sample_size int not null default 0,
  executed    int not null default 0,
  changed     int not null default 0,
  unchanged   int not null default 0,
  errored     int not null default 0,

  noise_floor_repeats int not null default 0,
  noise_floor_flips   int not null default 0,

  /* No PASS/FAIL — see header. NOT_EXERCISED is still first-class: CP8, an
     empty or all-errored run proves nothing and must never read as clean. */
  verdict text not null check (verdict in (
    'IDENTICAL', 'DISTINGUISHABLE', 'DISTINGUISHABLE_UNCALIBRATED',
    'INDISTINGUISHABLE_FROM_VARIANCE', 'NOT_EXERCISED'
  )),

  total_cost_usd numeric,
  note text
);

create index if not exists idx_shadow_runs_started on shadow_runs (started_at desc);

comment on table shadow_runs is
  '16.C.1. One row per shadow-runner execution: a candidate tier or prompt version replayed against a bounded sample of real historical questions. Never PASS/FAIL — see column comments. Distinct from corpus_runs (16.A.1): that table grades against curated ground truth, this one diffs against whatever MIRA already told someone.';
comment on column shadow_runs.verdict is
  'IDENTICAL = every sampled answer matched history exactly on the structural diff. DISTINGUISHABLE = the candidate changed more answers than the measured self-noise floor accounts for. DISTINGUISHABLE_UNCALIBRATED = something changed but noise_floor_repeats was 0, so there is no self-noise to compare against. INDISTINGUISHABLE_FROM_VARIANCE = changes occurred but at or below the self-noise floor. NOT_EXERCISED = nothing executed (CP8).';
comment on column shadow_runs.noise_floor_flips is
  'Of noise_floor_repeats pairs (the SAME candidate config asked twice on the same question), how many disagreed with themselves on the structural diff — corpus-compare.mjs --churn''s question, asked of this harness''s own metric rather than of graded pass/fail, which a shadow run has none of.';

create table if not exists shadow_results (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references shadow_runs(id) on delete cascade,

  /* Not foreign keys, same reasoning as tool_calls.conversation_id (0049) and
     corpus_results.conversation_id: a conversation can be pruned and this row
     must survive the disappearance of the turn it describes. */
  historical_conversation_id uuid not null,
  shadow_conversation_id     uuid,

  question text not null,

  historical_asker_email    text,
  historical_asker_role_key text,
  historical_tier         text,
  historical_model        text,
  historical_reasoner_key text,
  historical_answer text,
  historical_tools  text[] not null default '{}',

  candidate_tier         text,
  candidate_model        text,
  candidate_reasoner_key text,
  candidate_answer text,
  candidate_tools  text[] not null default '{}',

  /* Whether the historical asker's employeeEmail was carried onto the replay
     (capability-regime fidelity) and whether the ledger the replay itself
     produced confirms the requested axis actually took effect. See header:
     these two are in tension for the tier axis specifically. */
  identity_preserved boolean not null default false,
  axis_applied        boolean,

  absence_flip    boolean,
  figures_match   boolean,
  domains_match   boolean,
  tools_match     boolean,
  lexical_similarity numeric,

  outcome text not null check (outcome in ('unchanged', 'changed', 'error', 'skipped')),
  detail  text,

  latency_ms int,
  cost_usd   numeric,

  created_at timestamptz not null default now()
);

create index if not exists idx_shadow_results_run on shadow_results (run_id, outcome);
create index if not exists idx_shadow_results_historical on shadow_results (historical_conversation_id);

comment on table shadow_results is
  '16.C.1. One row per sampled question per shadow run. Keeps both answers in full, same reasoning as corpus_results: a divergence should be readable, not reproduced at further cost.';
comment on column shadow_results.identity_preserved is
  'True when the historical asker''s employeeEmail was carried onto the shadow call, so redaction/capability scope matched history. Forcing the tier axis requires this to be FALSE (see migration header) — a tier-forced row with identity_preserved=false saw AT LEAST as much as history did, possibly more, and a "changed" outcome on such a row may reflect that rather than the tier.';
comment on column shadow_results.axis_applied is
  'Whether the NEW conversation row this shadow call produced actually confirms the requested axis took effect (routing_label starting "forced:" for tier; prompt_version_id matching for prompt_version) — not merely that the request carried it. Null means not checked. The same discipline as 16.C.2 guarantee 5: a value landing, not a column existing.';
comment on column shadow_results.outcome is
  'unchanged/changed from the structural diff in evals/shadow-run.mjs — never pass/fail, this table has no ground truth. error = the candidate call itself failed. skipped = selected but not asked.';

do $$
declare t text;
begin
  foreach t in array array['shadow_runs', 'shadow_results']
  loop
    execute format('alter table %I enable row level security;', t);
    execute format(
      'create policy "%s readable by authenticated" on %I for select to authenticated using (true);',
      t, t);
  end loop;
end $$;
