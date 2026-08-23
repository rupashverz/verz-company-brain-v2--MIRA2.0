-- 0105 — ROADMAP 16.A.1. The golden corpus: real questions, and what is
-- actually known about the right answer to each.
--
-- ── THE NUMBER IN THE ROADMAP ITEM IS WRONG, AND THE SHAPE OF THE ERROR
--    IS THE REASON THIS TABLE NEEDS THREE GRADE SOURCES ────────────────────
--
-- 16.A.1 says *"the 141 distinct real questions in `ai_conversations`"*.
-- Measured against the live v2 database on 2026-08-23 with
-- `node scripts/corpus-measure.mjs`:
--
--     625 conversations
--     160 distinct by exact text, 155 after normalising case/whitespace
--      64 rows with source = 'human'        (10.2%)
--     533 rows with source = 'machine'      (85.3%)
--      28 rows with source = 'eval'         ( 4.5%)
--      40 distinct questions with ANY human ask
--       0 rows rated, of 625
--
-- So "141 distinct real questions" conflates two different populations. There
-- are ~155 distinct question TEXTS, but only 40 of them were ever typed by a
-- person, and fifteen of those are `ping`, `hi`, `gate test`, `test`, `hello
-- MIRA` and four spellings of "who are you". The remaining 115 are developer
-- verification questions fired through the API during two weeks of building —
-- real question shapes about real clients, but nobody was waiting for the
-- answer, and 530 of them carry a `source` value that 0098 BACKFILLED from the
-- old `channel = 'api'` proxy rather than recovered.
--
-- ── AND THE FEEDBACK COLUMN IS EMPTY ────────────────────────────────────────
--
-- `ai_conversations.rating` is 0 of 625. 0051's header already predicted this
-- — *"most answers will never be rated; people do not rate things"* — and
-- 0086 recorded it at 0 of 472 while deciding not to drop the column. So the
-- one signal that would let a past answer be promoted to an expected answer
-- for free does not exist. **Nothing in this migration pretends otherwise.**
--
-- ── WHAT A "GOLDEN CORPUS" IS FOR, AND THE FAILURE IT MUST NOT HAVE ─────────
--
-- 16.A.3 swaps the hand-written tool loop for the AI SDK. 16.C.1 swaps models.
-- The corpus exists to answer one question about each such swap: **did answers
-- get worse?** The nine-question suite in `lib/brain/eval-suite.ts` cannot
-- answer it, because all nine are about `ABC Pte Ltd` — a seed.sql fixture with
-- two tickets and one of each service line. Nothing in it exercises 2,900
-- service lines, a client filed under a contact's personal name, or a question
-- whose right answer is *"we have no record of that"*.
--
-- The failure mode to design against is specific and it has a name in this
-- repo. An answer from 2026-08-15 is **what the system said**, not what was
-- true. `71bfc46c-7910-4cdf-b93d-0d03e49d49d5` is MIRA answering *"No client
-- named CareCorner came up in our records"* — and CLAUDE.md §"SPACING AND CASE
-- MUST NOT DECIDE WHETHER A CLIENT EXISTS (0057)" records that the client is
-- there, filed under the contact **Gabriel Yue**, matched only by the spelling
-- with a space. Two turns later the same person asks *"okay then why you were
-- unable to answer when I first asked…"*. Promote that answer as the expected
-- answer and the corpus certifies the bug. **A suite that freezes yesterday's
-- output as ground truth turns every regression into a pass.**
--
-- That is why `grade_source` exists and why it is NOT NULL with no default.
--
-- ── THREE WAYS A QUESTION EARNS AN EXPECTATION ──────────────────────────────
--
--   human       A PERSON said what must be true, and the statement is cited.
--               Either a rating with a note (there are none today), or a
--               finding already written down and attributable — CLAUDE.md
--               §0057 for CareCorner, §"Paid vs free service credits" for the
--               rule that a credit balance must never be quoted without saying
--               which kind it is. `graded_by` or `graded_by_citation` is
--               REQUIRED; an unattributed human grade is somebody's guess
--               wearing a lab coat.
--
--   derived     The expected value is READ FROM THE DATABASE AT RUN TIME and
--               never stored as an answer. "Who is our contact at Tan Wei
--               Auto?" is graded against whatever `contacts` says today. This
--               is correct by construction for exactly one reason: reporting
--               the database faithfully is the assistant's whole job, so if
--               the row says X and the answer says Y, the answer is wrong.
--
--   prior_run   A specific past answer, kept as a BASELINE. It detects change.
--               **It never produces a pass.** `counts_as_correctness` is a
--               generated column precisely so that no reader can accidentally
--               sum a prior_run into a score — the distinction is enforced by
--               the schema rather than remembered by each query.
--
-- A question with none of the three is `ungraded`, and that is a legitimate,
-- reportable state. 155 questions of which 30 are genuinely graded is worth
-- more than 155 confident guesses, and the runner prints both numbers on every
-- run so the second can never be mistaken for the first.
--
-- ── THE DATE PROBLEM IS ALREADY SOLVED AND IS NOT RE-SOLVED HERE ────────────
--
-- CLAUDE.md §"ONE IMPLEMENTATION OF WHAT DATE IS CORRECT, TWO CALLERS":
-- `readFixtureDates()` lives in `lib/brain/eval-suite.ts` because the same
-- prompt once scored 9/9 from the CLI and 8/9 on screen, with nothing to say
-- which was lying. **No expiry date is stored in these tables.** A date
-- expectation stores a RESOLVER SPEC — which client, which line type — and the
-- date is read at run time, the same discipline, so a Lark Base sync that moves
-- an expiry cannot turn a correct answer into a failure. `resolved_at_seed` is
-- written for audit only and is never compared against.
--
-- The corresponding honesty: an expiry that resolves to two different dates
-- (momentum.asia has two hosting lines, 2024-09-03 and 2025-09-03) resolves to
-- NOTHING, and the item reports `unresolved`. It does not average them, pick
-- the newest, or quietly pass.
--
-- ── WHAT THIS MIGRATION DELIBERATELY DOES NOT DO ────────────────────────────
--
-- * **It does not touch `ai_conversations`, `tool_calls` or any business
--   table.** The corpus reads them; it owns none of them. In particular
--   `rating` keeps meaning what 0051 says it means — a person's verdict on one
--   answer — and a corpus grade is never written back into it. Two tables that
--   both mean "this answer was good" is the second-source-of-truth failure this
--   repo keeps re-learning.
--
-- * **It stores no seed rows.** `scripts/corpus-seed.mjs` populates it, and
--   must stay re-runnable: the population grows every day and a corpus frozen
--   at 155 questions stops representing what people ask. A migration that
--   inserted the questions would make the seeder a second writer of the same
--   rows.
--
-- * **It adds no `confidence` or `score` column.** 0092 dropped
--   `ai_conversations.confidence` because it was a number nobody computed, and
--   §16 owns defining what confidence means before anything re-adds it. A
--   corpus item is graded or it is not; there is no partial credit, because
--   nobody has said what 0.7 would mean.
--
-- * **It does not judge with a model.** `eval-suite.ts` gives the reason:
--   *"an LLM-judge would make the gate itself a thing that can regress, and a
--   flaky gate gets disabled."* Assertions here are declarative substring,
--   regex and set tests stored as jsonb, evaluated by
--   `lib/brain/corpus-expectations.ts`. Data, not closures, because a closure
--   cannot live in a table and this vocabulary has to be readable by the
--   console later.
--
-- * **RLS is on from the first line, not swept up later.** 0080 exists because
--   seven tables shipped without it and the public anon key could read
--   `assistant_prompt_versions` — MIRA's actual system prompts — through
--   PostgREST. `corpus_results.answer` holds real client answers including
--   money, so the same posture applies here on day one: read for
--   `authenticated`, writes service-role only.
--
-- ── §13: THE SCHEMA SHIPS WITH ITS READER ───────────────────────────────────
--
-- Both arrive in this change. `scripts/corpus-seed.mjs` writes, and
-- `evals/corpus-run.mjs` (npm run eval:corpus) executes the corpus against the
-- deployed API and reports pass/fail with coverage. A corpus table nothing
-- queries is `client.money` in a fifth table.

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. THE QUESTIONS
-- ─────────────────────────────────────────────────────────────────────────────

create table if not exists corpus_questions (
  id uuid primary key default gen_random_uuid(),

  /* The normalised fold — NFKC, whitespace collapsed, lowercased, trailing
     terminal punctuation dropped. Unique, so the same question asked with and
     without a question mark is one corpus item and not two. Internal
     punctuation is preserved: "abc.com" must not become "abccom". */
  question_key text not null unique,

  /* The canonical spelling, kept verbatim — this is what gets ASKED. The
     longest observed variant wins, because it is the one most likely to carry
     the original punctuation and capitalisation. */
  question text not null,

  /* WHERE THE TEXT CAME FROM. This is NOT a grade and must never be read as
     one: a developer's verification question can be better corpus material
     than a real user typing "ping".

       human_ask    at least one conversation with source = 'human'
       machine_ask  only ever asked by our own infrastructure
       eval_ask     only ever asked by a test suite
       authored     written for the corpus, never asked in anger */
  provenance text not null
    check (provenance in ('human_ask', 'machine_ask', 'eval_ask', 'authored')),

  /* Observed volume, as of the last seed. Repeat count is what makes a
     question worth carrying: 16.A.11.1 measures a 4.03x repeat factor, so the
     top of this list is most of the real traffic. */
  ask_count       int not null default 0,
  human_ask_count int not null default 0,
  first_asked_at  timestamptz,
  last_asked_at   timestamptz,

  /* One conversation to go and look at. Deliberately not a foreign key, for
     0049's reason: conversations can be pruned and a corpus item must survive
     the disappearance of the turn that suggested it. */
  example_conversation_id uuid,

  /*  graded    at least one expectation with counts_as_correctness = true
      ungraded  carried, asked, reported — but proves nothing on its own
      excluded  deliberately not asked. Greetings, smoke tests, and follow-ups
                that only make sense after the previous turn. */
  status text not null check (status in ('graded', 'ungraded', 'excluded')),
  excluded_reason text,

  tags text[] not null default '{}',
  note text,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  /* An exclusion with no reason is indistinguishable from a question somebody
     quietly dropped because it kept failing. */
  constraint corpus_questions_excluded_needs_reason
    check (status <> 'excluded' or excluded_reason is not null)
);

create index if not exists idx_corpus_questions_status
  on corpus_questions (status, ask_count desc);

comment on table corpus_questions is
  '16.A.1. One row per distinct real question, normalised. The gate for every component swap in Phases A and C. provenance says where the TEXT came from and is not a grade; status says whether anything is known about the right answer.';
comment on column corpus_questions.provenance is
  'Where the question text came from, NOT a quality signal. 40 of 155 distinct questions have a human ask; the other 115 are developer verification traffic against real clients, which is often better corpus material. 530 of 625 rows carry a source that 0098 backfilled from the channel proxy rather than recovered, so machine_ask on a pre-0098 row is a guess about who asked, not a fact.';
comment on column corpus_questions.status is
  'graded = has at least one human or derived expectation. ungraded = carried and asked, but nothing is known about the right answer. excluded = deliberately never asked. A run reports graded and ungraded separately, always; a corpus that hides its ungraded share reads as coverage it does not have.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. THE EXPECTATIONS — where human and prior-run are kept apart
-- ─────────────────────────────────────────────────────────────────────────────

create table if not exists corpus_expectations (
  id uuid primary key default gen_random_uuid(),
  question_id uuid not null references corpus_questions(id) on delete cascade,

  /* THE LOAD-BEARING COLUMN. See the header. NOT NULL, no default — a default
     of any value fails open in the one direction that matters: an expectation
     that forgot to say where it came from would silently join the score. */
  grade_source text not null
    check (grade_source in ('human', 'derived', 'prior_run')),

  /* Generated, not set by the writer, so no query can accidentally sum a
     baseline into a pass rate. This is the schema enforcing a distinction
     rather than every reader being trusted to remember it. */
  counts_as_correctness boolean
    generated always as (grade_source in ('human', 'derived')) stored,

  /* The declarative check. See lib/brain/corpus-expectations.ts for the
     vocabulary — contains_all / contains_any / contains_at_least /
     not_contains / regex / all_of, plus resolver specs whose needles are read
     from the database at run time. jsonb rather than a closure because a
     closure cannot live in a table, and because the console has to be able to
     render this. */
  assertion jsonb not null,

  /* What the check is looking for, in words, printed on failure. Same role as
     `why` on EvalQuestion — a failing assertion nobody can read is a failing
     assertion somebody deletes. */
  why text not null,

  -- ── human ────────────────────────────────────────────────────────────────
  graded_by uuid references employees(id) on delete set null,
  /* Where the person said it, when it was not said through the console: a
     CLAUDE.md section, a conversation id, a dated message. */
  graded_by_citation text,
  graded_at timestamptz,

  -- ── prior_run ────────────────────────────────────────────────────────────
  /* Which turn this baseline came from. Not an FK — same reasoning as
     corpus_questions.example_conversation_id. */
  baseline_conversation_id uuid,
  baseline_answer text,
  baseline_model  text,
  baseline_at     timestamptz,

  -- ── derived ──────────────────────────────────────────────────────────────
  /* What the resolver returned WHEN SEEDED. Audit only. The runner re-resolves
     and compares against the fresh value, never against this one — freezing it
     would rebuild the exact drift bug readFixtureDates() exists to prevent. */
  resolved_at_seed jsonb,

  created_at timestamptz not null default now(),

  /* One expectation per question per grade source. A question can carry a
     derived check AND a prior-run baseline; it cannot carry two competing
     derived checks, because then "which one decided the verdict" becomes a
     question the runner has to answer and a reader has to guess. */
  constraint corpus_expectations_one_per_source unique (question_id, grade_source),

  /* An unattributed human grade is the failure this whole table exists to
     prevent, wearing the label of the thing it is impersonating. */
  constraint corpus_expectations_human_is_attributed
    check (grade_source <> 'human' or (graded_by is not null or graded_by_citation is not null)),

  /* A baseline that does not name the turn it came from cannot be checked by
     anyone, which makes it indistinguishable from an invented answer. */
  constraint corpus_expectations_prior_run_points_at_a_row
    check (grade_source <> 'prior_run' or baseline_conversation_id is not null),

  /* Belt and braces on the one confusion that matters: a prior run cannot be
     attributed to a person. If somebody read that answer and vouched for it,
     that is a human grade and should say so. */
  constraint corpus_expectations_prior_run_is_not_vouched
    check (grade_source <> 'prior_run' or (graded_by is null and graded_at is null))
);

create index if not exists idx_corpus_expectations_question
  on corpus_expectations (question_id);
create index if not exists idx_corpus_expectations_ground_truth
  on corpus_expectations (counts_as_correctness)
  where counts_as_correctness;

comment on table corpus_expectations is
  '16.A.1. What is known about the right answer, and WHO SAID SO. The human/derived/prior_run split is the point of the table: conflating a past answer with a verified one is how a suite certifies a regression as correct. Conversation 71bfc46c is the worked example - MIRA said no client named CareCorner exists, the client exists, and CLAUDE.md 0057 records the finding.';
comment on column corpus_expectations.grade_source is
  'human = a person said what must be true, cited. derived = read from the database at run time, correct by construction because reporting the database is the job. prior_run = a recorded past answer, a BASELINE that detects change and never produces a pass.';
comment on column corpus_expectations.counts_as_correctness is
  'Generated. True for human and derived only. Exists so that no query can sum a prior_run baseline into a pass rate by forgetting to filter - the distinction is enforced here rather than remembered in every reader.';
comment on column corpus_expectations.resolved_at_seed is
  'Audit only. NEVER compared against. Derived expectations re-read the database on every run, per CLAUDE.md ONE IMPLEMENTATION OF WHAT DATE IS CORRECT - a frozen expected date drifts from the row the day after it is written, which is the bug that had Q2 reporting a false failure for days.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. THE RUNS — one row per execution of the corpus
-- ─────────────────────────────────────────────────────────────────────────────

create table if not exists corpus_runs (
  id uuid primary key default gen_random_uuid(),

  /* What was being tested, in the operator's words: 'baseline',
     'ai-sdk-16.A.3', 'kimi-k3'. A swap is proven by two labelled runs, so this
     is the only field that makes the table useful a month later. */
  label      text not null,
  target_url text not null,

  started_at  timestamptz not null default now(),
  finished_at timestamptz,

  prompt_version_id uuid references assistant_prompt_versions(id) on delete set null,
  tier         text,
  reasoner_key text,

  /* COVERAGE TRAVELS WITH THE SCORE — 16.A.9's rule, applied to the suite that
     is supposed to enforce it. "passed 24" means nothing without "of 31
     gradeable, out of 155 carried". */
  questions_total    int not null default 0,
  questions_selected int not null default 0,
  gradeable          int not null default 0,
  exercised          int not null default 0,
  passed             int not null default 0,
  failed             int not null default 0,
  unresolved         int not null default 0,
  baseline_compared  int not null default 0,
  baseline_changed   int not null default 0,

  /* CP8 — an empty row cannot corroborate. NOT_EXERCISED is a first-class
     verdict, not an error: a run where nothing was gradeable, or where nothing
     was actually asked, proves nothing and must never be recorded as green.
     `eval:providers` check 6 reports itself this way for the same reason. */
  verdict text check (verdict in ('PASS', 'FAIL', 'NOT_EXERCISED')),
  note text
);

create index if not exists idx_corpus_runs_started on corpus_runs (started_at desc);

comment on table corpus_runs is
  '16.A.1. One row per corpus execution. Two labelled runs either side of a component swap are what 16.A.3 and 16.C.1 are gated on.';
comment on column corpus_runs.verdict is
  'PASS | FAIL | NOT_EXERCISED. CP8: a run over zero gradeable questions, or one where nothing was actually asked, is NOT_EXERCISED. Never PASS. An empty row cannot corroborate.';
comment on column corpus_runs.gradeable is
  'How many selected questions had a human or derived expectation that RESOLVED on this run. Always reported next to passed - a pass rate without this denominator is the defect 16.A.9 is about.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. THE RESULTS — one row per question per run
-- ─────────────────────────────────────────────────────────────────────────────

create table if not exists corpus_results (
  id uuid primary key default gen_random_uuid(),
  run_id      uuid not null references corpus_runs(id) on delete cascade,
  question_id uuid not null references corpus_questions(id) on delete cascade,
  expectation_id uuid references corpus_expectations(id) on delete set null,

  /* Denormalised from the expectation on purpose: an expectation can be
     re-graded later, and a historical result must keep saying what KIND of
     grade decided it at the time. Same reasoning as ai_conversations.
     assistant_key carrying the value it had at the time rather than an FK. */
  grade_source text,

  /*  pass / fail           decided by a human or derived expectation
      unresolved            the resolver could not produce an unambiguous
                            expected value — reported, never scored
      baseline_match /
      baseline_drift        prior_run only. Information. Never a verdict.
      error                 the request failed
      skipped               excluded, or not selected by the filter */
  outcome text not null
    check (outcome in ('pass', 'fail', 'unresolved', 'baseline_match',
                       'baseline_drift', 'error', 'skipped')),
  detail text,

  answer     text,
  latency_ms int,
  /* The turn this run created, so a failure can be traced through tool_calls
     rather than reproduced. Not an FK, for 0049's reason. */
  conversation_id uuid,

  created_at timestamptz not null default now()
);

create index if not exists idx_corpus_results_run on corpus_results (run_id, outcome);
create index if not exists idx_corpus_results_question on corpus_results (question_id, created_at desc);

comment on table corpus_results is
  '16.A.1. One row per question per run. Keeps the answer, so a regression can be read rather than reproduced - 16.A.2 exists because tool_calls stores summaries and no past question can be re-run against a candidate.';
comment on column corpus_results.outcome is
  'unresolved is NOT a fail and NOT a pass: the expected value could not be established (an ambiguous expiry, a client that now resolves to two rows). baseline_match/baseline_drift come from prior_run expectations and never move the verdict.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. RLS — on from the first line, per 0080
-- ─────────────────────────────────────────────────────────────────────────────
--
-- 0080's finding, verified with the real anon key rather than inferred from the
-- advisor: tables created after the 0004/0029 sweeps had RLS off, and Supabase
-- grants anon/authenticated broad table privileges by default. corpus_results
-- holds real answers about real clients, including money. Same shape as every
-- other table in this schema: read for anyone who has cleared Supabase Auth,
-- writes service-role only (RLS never applied to the service role, which is
-- what the seeder and the runner both use).
do $$
declare t text;
begin
  foreach t in array array[
    'corpus_questions', 'corpus_expectations', 'corpus_runs', 'corpus_results'
  ]
  loop
    execute format('alter table %I enable row level security;', t);
    execute format(
      'create policy "%s readable by authenticated" on %I for select to authenticated using (true);',
      t, t);
  end loop;
end $$;
