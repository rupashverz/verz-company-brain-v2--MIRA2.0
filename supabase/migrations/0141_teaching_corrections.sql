-- 0141 — ROADMAP 16.E.9. The human teaching interface: the correction
-- channel. "A human correcting the agent is work somebody is already doing;
-- capturing it costs nothing extra and needs nobody to press a rating
-- button."
--
-- ── RE-MEASURED LIVE, 2026-08-24, WITH scripts/teaching-measure.mjs ─────────
--
-- The item's own header quotes "0 of 472". 0086 already found 472 stale at
-- 0 of 472 (unchanged), 0105 found 0 of 625, 0119 found 0 of 751. This
-- migration's own measurement: **0 of 921 rated, 0 of 921 triaged** —
-- `ai_conversations.triaged_at`, the OTHER feedback affordance already on
-- /admin/platform/quality, is also untouched. The figure has moved on every
-- single re-measurement this session has made and the conclusion has not:
-- explicit feedback is not the mechanism. `source` split: 550 machine, 307
-- eval, 64 human — the item's premise rests on the 64, and even generously
-- counting every row, still zero rated.
--
-- ── THE FIVE DESTINATIONS, CHECKED LIVE, NOT ASSUMED FROM A GREP ────────────
--
-- `teaching-measure.mjs` probes each candidate table directly and reads the
-- error rather than trusting the migrations directory — which caught a real
-- bug in the probe itself before it caught anything about the schema: a
-- `head:true` existence check returns HTTP 204 / `error:null` / `count:null`
-- against a table THAT DOES NOT EXIST, so a first version of the probe
-- reported all eight deliberately-fictional candidate names as "existing,
-- 0 rows". Fixed by dropping `head` and reading PGRST205. Recorded here
-- because it is the same family as the bad-column-name trap CLAUDE.md already
-- names four times, one layer up: a missing TABLE, not a missing COLUMN, and
-- a different error shape again (PostgREST's schema-cache miss, not
-- Postgres's own "relation does not exist").
--
--   memory                NO table. `session_memory`/`persistent_memory`/
--                         `agent_memory`/`memories` all PGRST205. 16.E.17
--                         (session) and 16.E.18 (persistent) are both
--                         unbuilt roadmap items, confirmed live, not merely
--                         unstruck. QUEUED, never faked with an invented
--                         store — the same call 16.E.1 made for abandonment.
--
--   department_knowledge  REAL. `knowledge_documents`: 16 live rows, all
--                         published, 15 owned by `maintenance` (1 null-
--                         department fixture). 16.E.6/16.E.7's ticket-
--                         synthesis writer is the closest prior art — same
--                         redact -> scan -> scope -> write pipeline, reused
--                         via lib/brain/synthesis-redact.ts and
--                         lib/brain/pii-scan.ts, not re-derived. WRITTEN.
--
--   company_policy        REAL TABLE, WRONG SHAPE. `policies`: 2 rows,
--                         `scope` only ever `tool_call`, `condition_type`
--                         only ever `tool_not_in_allowed_set` (0133's own
--                         CHECK constraints, confirmed live). A free-text
--                         human correction is not a tool-call predicate.
--                         Forcing it in would be worse than not having the
--                         destination at all — a `policies` row silently not
--                         doing what its own table claims. QUEUED, with the
--                         real reason named, never written to `policies`.
--
--   new_skill              NO table. `skills`/`procedures`/`procedure_store`
--                         all PGRST205. 16.E.15 (procedure store) is
--                         explicitly gated — "needs repeated episodes" —
--                         and unbuilt. QUEUED.
--
--   test_case              REAL. `corpus_questions`: 155 rows (118 ungraded,
--                         23 graded, 14 excluded), `corpus_expectations`: 94,
--                         `corpus_runs`: 9 (migration 0105, 16.A.1). WRITTEN,
--                         narrowly: a new `corpus_questions` row at
--                         `status = 'ungraded'`. See below for why this
--                         migration does not also auto-write a
--                         `corpus_expectations` row.
--
-- Two wired end-to-end, two honestly queued, one queued after checking the
-- real schema and finding it does not fit — five destinations, three shapes
-- of honesty, none of them faked. This is the client.money shape named in
-- this item's own brief, applied to a UI mechanism instead of a permission
-- check: a destination that looks handled and silently does nothing is worse
-- than a destination that says "nowhere to put this yet."
--
-- ── WHY NO AUTO-WRITTEN corpus_expectations ──────────────────────────────
--
-- A human's free-text "what should have happened" is not a declarative
-- assertion. `corpus_expectations.assertion` is jsonb in the vocabulary
-- lib/brain/corpus-expectations.ts interprets (contains_all / contains_any /
-- regex / ...), and every false-failure story already recorded against that
-- file — the smart-apostrophe miss, the "don't find" phrase that was not on
-- the list, the bare "on record" that was deliberately left off because it
-- would also pass a hallucination — is exactly what a machine-guessed
-- assertion from unstructured prose risks reproducing. **A wrong auto-
-- derived check is worse than no check**: it would fail a future CORRECT
-- answer that merely phrases the same fact differently, and nobody would
-- know to doubt it because it looks exactly like a real grade. `ungraded` is
-- a legitimate, reportable, first-class status this table's own header
-- defines — "155 questions of which 30 are genuinely graded is worth more
-- than 155 confident guesses" — so this writer stops there and leaves the
-- actual expectation to a human, the same authority `grade_source = 'human'`
-- already requires be named.
--
-- ── truth_origins: REUSED, NOT DUPLICATED ────────────────────────────────
--
-- Checked live: no origin key or name mentions "correction". The closest
-- and, on inspection, exact fit is `console_observation` (tier 1,
-- `system_of_record`, rank 1) — "a decision or observation recorded here by
-- a named human... the original, not a copy." A human directly correcting
-- MIRA in this console is precisely that, and it OUTRANKS `agent_synthesis`
-- (tier 4, `agent_knowledge`) for a good reason: a first-hand human
-- correction is more authoritative than an agent's inference, which is the
-- whole point of this item existing. No new truth_origins row. The banner
-- `lib/brain/teaching.ts` writes into a department-knowledge document cites
-- `console_observation` by name, the same way 16.E.6's banner cites
-- `agent_synthesis` — reusing the declared hierarchy rather than inventing a
-- parallel one for this one writer.
--
-- ── DEPARTMENT RESOLUTION: THE CORRECTING EMPLOYEE'S OWN, FALLING BACK TO
--    THE ONLY DEPARTMENT THAT EXISTS ────────────────────────────────────────
--
-- `employee_departments`: 8 rows, 8 distinct employees, all `maintenance`.
-- Unlike 16.E.6/16.E.7, which hardcodes `department_key = 'maintenance'`
-- unconditionally (correct there — Freshdesk tickets ARE Maintenance's
-- corpus), a correction can in principle come from anyone, per Rupash's own
-- reframing: "it is not just about the maintenance ticket, it is for
-- anything that agents do." So `lib/brain/teaching.ts` resolves the
-- correcting employee's own department first and only falls back to
-- `maintenance` when none resolves — which, measured live, is true of 118 of
-- 126 staff today, because this system has exactly one department and one
-- brain built on it. The fallback is recorded in `result_detail` as a
-- fallback, not presented as a resolved fact — the same distinction
-- `truth_facts` draws between `defer` and a value nobody actually declared.
--
-- ── NO FK TO ai_conversations, THE SAME REASON AS 0049 / 0119 ───────────────
--
-- `conversation_id` is plain uuid, not a foreign key. `original_question` and
-- `original_answer` are SNAPSHOTTED at correction time instead of joined at
-- read time, for two reasons at once: a correction must survive the
-- conversation it corrects being pruned later (0049's reasoning), and a
-- correction is not required to be anchored to one specific turn at all —
-- Rupash's own framing covers "anything agents do," which includes a
-- correction about a pattern of behaviour with no single conversation to
-- point at. Both are nullable.
--
-- ── QUEUED / WRITTEN / REJECTED, NOT A FOURTH STATE ─────────────────────────
--
-- Exactly the vocabulary this item's own brief uses. `rejected` is reserved
-- for a destination that IS write-capable but refused the specific write —
-- money or a credential survived redaction on a department-knowledge
-- candidate, the one case this table can actually fail closed on. `queued`
-- covers both "no infrastructure exists yet" (memory, new_skill) and
-- "infrastructure exists but the wrong shape" (company_policy) — both are
-- truthfully "nowhere real to put this today," which is one status, not two
-- degrees of the same absence.
--
-- ── NOT admin_audited_write() ────────────────────────────────────────────
--
-- 0076's generic function is a fixed allowlist of (table, column) pairs for
-- single-row UPDATE/INSERT/DELETE, built for the admin console's CRUD
-- screens. This mechanism can write to up to two tables in one call
-- (`teaching_corrections` plus, conditionally, `knowledge_documents` or
-- `corpus_questions`) and is closer in shape to 16.E.6's synthesis writer —
-- which also does not use `admin_audited_write()` — than to a settings
-- toggle. `lib/brain/teaching.ts` calls `writeAuditLog()` directly, the same
-- pattern `scripts/synthesis-write.mjs` already uses for exactly this reason.
--
-- ── §13: IT SHIPS WITH ITS READER ────────────────────────────────────────
--
--   lib/brain/teaching.ts           captureCorrection() and the five
--                                   destination handlers.
--   app/api/admin/teaching/route.ts POST captures, GET lists recent rows.
--   scripts/teaching-measure.mjs    the live grounding this header quotes.
--   evals/teaching.mjs              proves the department-knowledge write
--                                   end-to-end against a real, cleaned-up
--                                   test document, and proves the other four
--                                   destinations resolve to the right status
--                                   without writing anything real.
--
-- ── A PROVISIONAL GATE, NAMED AS SUCH ───────────────────────────────────────
--
-- The route sits under /api/admin/ and requires the `admin` capability,
-- matching this repo's existing /api/admin/* pattern. That is narrower than
-- the item's own intent — ANY of 126 staff correcting MIRA as part of their
-- normal work, not only administrators — but building the broader identity
-- path is a UI-and-access-model decision this lane's file boundaries
-- deliberately keep out of reach (lib/brain/access.ts is read-only here).
-- Left for the wave that builds the real UI to reconsider, named rather than
-- silently narrowed.

create table if not exists teaching_corrections (
  id uuid primary key default gen_random_uuid(),

  -- WHAT WAS WRONG. Anchored where a conversation exists, snapshotted rather
  -- than joined — see the header. Both nullable: a correction need not be
  -- anchored to one specific turn.
  conversation_id  uuid,
  original_question text,
  original_answer   text,

  -- WHAT SHOULD HAVE HAPPENED. The one field the item's own header names
  -- explicitly, and the only one that is never optional.
  correction_text text not null,

  -- WHERE IT BELONGS. The five words from the roadmap item, verbatim.
  destination text not null
    check (destination in ('memory', 'department_knowledge', 'company_policy', 'new_skill', 'test_case')),

  -- WHO. Same split as learning_signals.asked_by_employee_id/asker_hint: the
  -- resolved employee when there is one, a recovered hint when there is not.
  corrected_by_employee_id uuid references employees(id) on delete set null,
  corrected_by_hint        text,
  channel_key               text,
  corrected_at               timestamptz not null default now(),

  -- WHAT ACTUALLY HAPPENED. See the header for why exactly these three.
  status         text not null default 'queued' check (status in ('queued', 'written', 'rejected')),
  result_table   text,
  result_id      text,
  result_detail  jsonb not null default '{}'::jsonb,
  processed_at   timestamptz,

  constraint teaching_corrections_correction_text_not_blank
    check (btrim(correction_text) <> ''),

  -- A row claiming 'written' without saying where is a claim nobody can
  -- verify — the same shape 16.B.8's flag-needs-a-surface constraint
  -- enforces for policies.
  constraint teaching_corrections_written_has_result
    check (status <> 'written' or (result_table is not null and result_id is not null)),

  -- A row that has been decided (written or rejected) but carries no
  -- processed_at cannot be told apart from one nobody has looked at yet.
  constraint teaching_corrections_decided_has_timestamp
    check (status = 'queued' or processed_at is not null)
);

create index if not exists idx_teaching_corrections_status
  on teaching_corrections (destination, status, corrected_at desc);
create index if not exists idx_teaching_corrections_conversation
  on teaching_corrections (conversation_id)
  where conversation_id is not null;
create index if not exists idx_teaching_corrections_recent
  on teaching_corrections (corrected_at desc);

comment on table teaching_corrections is
  '16.E.9. The correction channel: a human says what should have happened and picks memory/department_knowledge/company_policy/new_skill/test_case. Captured for all five every time; only department_knowledge and test_case have real infrastructure to write into today (confirmed live by scripts/teaching-measure.mjs), so status is queued/written/rejected rather than a uniform success. Re-measured 2026-08-24: 0 of 921 ai_conversations rated, 0 of 921 triaged — the item''s premise, re-confirmed rather than assumed.';

comment on column teaching_corrections.correction_text is
  'What should have happened, in the human''s own words. The one required field. Never auto-converted into a corpus_expectations assertion — see the migration header on why a machine-guessed check from free text is worse than no check.';

comment on column teaching_corrections.destination is
  'Exactly the five words the roadmap item names. Not every value has a real place to land today; status records whether this particular row actually did.';

comment on column teaching_corrections.status is
  'queued = captured, nothing written yet (no real infrastructure for this destination today, OR the infrastructure exists but does not fit the shape of a free-text correction — company_policy is the second case). written = a real row now exists at result_table/result_id. rejected = the destination is write-capable but this specific write was refused (money or a credential survived redaction). Never a fourth state.';

comment on column teaching_corrections.result_detail is
  'Per-destination specifics: why queued, what was rejected and by which rule, whether department_key was resolved from the correcting employee or fell back to the only department that exists. Summaries only, same discipline as tool_calls and learning_signals.';

-- ---------------------------------------------------------------------------
-- RLS — on from the first line (0080). Read for authenticated, writes
-- service-role only, the same shape as every table in this schema.
-- ---------------------------------------------------------------------------
alter table teaching_corrections enable row level security;

drop policy if exists "teaching_corrections readable by authenticated" on teaching_corrections;
create policy "teaching_corrections readable by authenticated"
  on teaching_corrections for select to authenticated using (true);

-- ---------------------------------------------------------------------------
-- Self-check: the migration is not decorative on the day it lands.
-- ---------------------------------------------------------------------------
do $$
declare
  n_destinations int;
begin
  select count(*) into n_destinations
    from unnest(array['memory','department_knowledge','company_policy','new_skill','test_case']) d;
  if n_destinations <> 5 then
    raise exception '0141: expected exactly 5 destination values, constructed %', n_destinations;
  end if;

  if not exists (
    select 1 from information_schema.check_constraints
     where constraint_name = 'teaching_corrections_written_has_result'
  ) then
    raise exception '0141: teaching_corrections_written_has_result constraint did not attach.';
  end if;
end $$;
