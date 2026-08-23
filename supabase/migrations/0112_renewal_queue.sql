-- 0112 — ROADMAP 16.A.10. The renewal queue: one row per renewal CYCLE, with
-- the outcome recorded as an observed fact rather than inferred from an expiry
-- that moved.
--
-- ── THE ITEM'S PREMISE WAS WRONG, AND THE CORRECTION IS THE DESIGN ──────────
--
-- 16.A.10 opened with *"the morning digest says what expires; nothing records
-- whether anyone acted"* and *"70 lines lapsed in the last 90 days with no
-- renewal note"*. Measured against live v2 on 2026-08-24 with
-- `node scripts/renewal-measure.mjs`:
--
--     6,219 service lines — 4,636 live, 1,583 carrying source_deleted_at
--       113 live lines lapsed in the 90-day window
--         1 of those 113 has no renew_note          <- the "70" was 70x wrong
--     2,707 rows carry a renew_note, over 18 distinct values
--
--     renewed             1607   reply no renew  260   let expire      224
--     to renew             211   no reply        158   migrating out   110
--     downgraded            30   moved out ...    28   upgraded         19
--     closed down           16   not under us     10   suspended svc    10
--     migrate out done       9   cancelled         6   pending renew     4
--     in discussion          2   terminated        2   issue pending     1
--
-- **Verz DOES record renewal outcomes.** They are in plain text, in a column
-- the Lark Base owns, in a vocabulary staff already type. So this table does
-- not invent a state machine; it FOLLOWS that vocabulary. A state nobody will
-- ever set is worse than a missing one, and eighteen hand-typed values is a
-- vocabulary, not a schema.
--
-- The second figure the item quoted — 143 rows saying `no reply` — reproduces
-- exactly. Two figures from one review, one exact and one off by seventy.
--
-- ── WHAT IS ACTUALLY MISSING, MEASURED ──────────────────────────────────────
--
-- Three gaps, and each one is a column here.
--
-- 1. **THE NOTE HAS NO CYCLE.** `renew_note = 'renewed'` sits on 1,607 lines,
--    and 1,587 of them have an expiry in the FUTURE. The note is therefore
--    about the cycle that already closed — the renewal is what pushed the
--    expiry out — and it stays there, unchanged, while the line becomes due
--    again. **50 lines expiring inside the next 30 days are marked `renewed`.**
--    Nothing on the row says which cycle the word refers to, so "is this one
--    handled?" cannot be answered from `service_lines` at all.
--
--    Hence `(service_line_id, due_on)`: a queue row is a CYCLE, not a line.
--    `due_on` is the `expires_at` the row was opened for, captured at open, so
--    a later renewal moving `expires_at` cannot retro-edit history.
--
-- 2. **THE OUTCOME HAS NO DATE.** `service_lines.last_purchased_at` is
--    populated on **0 of 6,219 rows**, and `renew_note` is a bare word. So
--    there is no date anywhere on a renewal, and the only date-shaped evidence
--    is `expires_at` — the value that MOVED because of the thing you are
--    trying to date. 16.E.10 needs to know whether a renewal succeeded and
--    when; inferring it from a moved expiry is circular.
--
--    Hence `outcome_at` (when it happened, NULL when genuinely unknown) kept
--    separate from `outcome_recorded_at` (when we wrote it down, never NULL).
--    Backfilled rows get the second and not the first, because stamping today
--    onto five hundred historical outcomes would make them all look like they
--    happened this morning. **An honest NULL beats a plausible date.**
--
-- 3. **THE NOTE HAS NO OWNER AND NO PROVENANCE.** Nothing says whether a value
--    was typed by a person who watched it happen or copied forward. Hence
--    `outcome_source` and `owner_employee_id`.
--
-- ── WHICH DISTINCTIONS ARE REAL, AND WHICH ARE SPELLING ─────────────────────
--
-- Eighteen values, eight outcomes. The test applied to each merge was: would
-- two people do something different, or would a count be misread?
--
-- KEPT APART, because they are three different facts about a client:
--
--   declined   `reply no renew` (260). The client was asked and SAID NO. A
--              decision, communicated. Somebody can be told why.
--   lapsed     `let expire` (224). The date passed and nobody decided. Nothing
--              was communicated in either direction. This is the one that is a
--              process failure rather than a commercial result.
--   left       `migrating out` (110) + `moved out from verz` (28) +
--              `not under us` (10) + `migrate out done` (9). The service went
--              somewhere else. A win-back target, which the other two are not.
--
--   Collapsing those three into "not renewed" would put a client who told us
--   why, a client we forgot to chase, and a client who moved to a competitor
--   in one bucket — and the only action each of them supports is different.
--
-- COLLAPSED, with the argument:
--
--   `migrating out` / `migrate out done` / `moved out from verz` /
--   `not under us` -> **left**. The distinction between these four is about
--   how far the MIGRATION has got, which is a different workstream with a
--   different owner. From the renewal's point of view the answer is settled
--   the moment they are migrating: this cycle is not being renewed here. The
--   four spellings survive verbatim in `source_note`, so nothing is lost; they
--   simply do not each need a bucket in an outcome count.
--
--   `cancelled` (6) + `terminated` (2) -> **cancelled**. Two words, one act:
--   the service was ended rather than allowed to run out. Distinct from
--   `lapsed` (nobody acted) and from `declined` (declined AT renewal).
--
--   `closed down` (16) -> **ceased**, kept separate from `left` and `declined`
--   on purpose: the client stopped existing. Nobody could have saved it and
--   there is nothing to win back, so folding it into either would make both
--   "we lost this" numbers slightly wrong in a way nobody would notice.
--
--   `upgraded` (19) / `downgraded` (30) -> **renewed_upgraded** /
--   **renewed_downgraded**, NOT folded into `renewed`. All three are renewals
--   and `kept` says so for all three; the direction is one word of commercial
--   signal that costs one enum value to keep. Measured: downgraded lines
--   average 2.4 years purchased against renewed's 5.8.
--
-- NOT OUTCOMES AT ALL — these six say where the WORK stands, not how it ended,
-- and mapping them to an outcome is the mistake that makes a queue lie:
--
--   `to renew` (211)      -> status open.  208 of the 211 have a FUTURE expiry
--                            and status Active. This is the real forward queue
--                            and it is already being kept by hand.
--   `pending renew` (4)   -> status open
--   `no reply` (143)      -> status awaiting_client. We asked; silence is not
--                            a decision, and 0 of the 158 are future-dated.
--   `in discussion` (2)   -> status awaiting_client
--   `issue pending` (1)   -> status blocked
--   `suspended service`   -> status blocked. 2 of the 10 are Active with a
--                            future expiry, so this is a live operational
--                            state, not a way a renewal ended.
--
-- ── STATUS AND OUTCOME ARE TWO COLUMNS ON PURPOSE ───────────────────────────
--
-- `status` is where the work stands: mutable, sweepable, corrigible.
-- `outcome` is what was observed: NULL until something is, and the thing
-- 16.E.10 learns from. One column doing both jobs is how "we marked it lost
-- because the row disappeared" becomes indistinguishable from "the client told
-- us they were leaving".
--
-- `kept` is GENERATED, for 0105's reason — a distinction enforced by the schema
-- cannot be forgotten by a reader. It is NULL while the outcome is, so
-- `where kept` returns successes, `where not kept` returns observed failures,
-- and neither silently counts a row nobody has looked at yet.
--
-- ── THE TOMBSTONE DECISION (rules S6/S7) ────────────────────────────────────
--
-- `service_lines` is synced from Lark and MUST NOT be written to: a one-off fix
-- the sync undoes is not a fix, and since 0067 the sync marks
-- `source_deleted_at` on records that have gone from the Base. **1,583 lines
-- already carry it.** So what happens to an open queue row whose line is
-- tombstoned?
--
-- The choice made here is `renewal_queue.source_removed_at` — the same column
-- shape as the thing it tracks — and NOT a terminal status.
--
--   * An open row whose line is tombstoned gets `source_removed_at` set. Its
--     `status` is left exactly as it was and **no outcome is written**. Nobody
--     observed anything; a record vanished from a Base. Writing
--     `outcome = 'lapsed'` there would be precisely the inference this table
--     exists to stop, and 0067's own warning is that a false tombstone hides a
--     live renewal.
--   * It is REVERSIBLE by construction. 0067 clears `source_deleted_at` if the
--     record reappears, and the sweep clears `source_removed_at` the same way.
--     Because `status` was never overwritten, an `awaiting_client` row comes
--     back as `awaiting_client` and nobody restarts the chase. A terminal
--     status would have had to be undone from a memory nothing stored.
--   * A CLOSED row is left alone. The outcome was observed; the source record
--     disappearing afterwards does not un-observe it. 168 already-tombstoned
--     lines carry an outcome-bearing note.
--   * Nothing is ever deleted, for the same reason 0067 deletes nothing.
--
-- One derived column, `v_renewal_queue.queue_state`, folds the two into the
-- single bucket every caller reads — the 0062/0067 lesson that the READ PATHS
-- are the dangerous half of a soft delete, so the fold lives in the view and
-- not separately in the screen, the script and the digest.
--
-- ── §13: THE TABLE SHIPS WITH ITS READER ────────────────────────────────────
--
--   scripts/renewal-seed.mjs        opens cycles from live expiring lines and
--                                   classifies renew_note. Re-runnable; refuses
--                                   a project that is not v2; DRY RUN default.
--   scripts/renewal-report.mjs      the queue, per state, from the CLI
--   app/admin/renewals/page.tsx     the queue, per state, on screen
--   lib/brain/renewal-vocabulary.ts ONE implementation of the mapping, shared
--                                   by all three rather than three copies that
--                                   drift — the `readFixtureDates()` reason.
--
-- ── WHAT THIS MIGRATION DELIBERATELY DOES NOT DO ────────────────────────────
--
-- * **It does not touch `service_lines`.** Not a column, not a trigger, not a
--   backfill. Rules S6 and S7. The queue reads it and owns none of it.
-- * **It seeds nothing.** The window moves every night; a migration that
--   inserted 616 cycles would be a second writer of the seeder's rows and
--   would be stale by the next morning.
-- * **It adds no reminder or notification columns.** 0019 deleted ten of those
--   from `service_lines` because nobody used them. The digest already exists
--   and reads `v_service_expiry`; this table is about what happened after.
-- * **RLS is on from the first line**, per 0080 — read for `authenticated`,
--   writes service-role only.

-- ---------------------------------------------------------------------------
-- 1. THE QUEUE — one row per renewal cycle
-- ---------------------------------------------------------------------------

create table if not exists renewal_queue (
  id uuid primary key default gen_random_uuid(),

  /* The line this cycle belongs to. Cascade is safe rather than lossy here
     BECAUSE of S7: the Lark sync tombstones, it never deletes, so this has no
     path to fire in normal operation. It exists so a queue row can never
     outlive its subject and become an unjoinable orphan. */
  service_line_id uuid not null references service_lines(id) on delete cascade,

  /* THE CYCLE. `service_lines.expires_at` as it stood when this row was opened.
     Captured, never recomputed: a renewal moves `expires_at`, and a key that
     followed it would rename history every time somebody did their job. */
  due_on date not null,

  /* Snapshot, so a closed row is still readable in a year without three joins
     and without depending on a client rename. Not a substitute for the join —
     the view still resolves the current name for open work. */
  client_id uuid references clients(id) on delete set null,
  client_name_at_open text,
  domain_at_open text,
  line_type text not null,

  -- WHERE THE WORK STANDS
  /*  open             somebody has to do something
      awaiting_client  we asked and they have not answered. `no reply` (143)
                       and `in discussion` (2) land here. Silence is not a
                       decision and must not be counted as one.
      blocked          something else has to happen first — `issue pending`,
                       `suspended service`
      closed           an outcome was observed and is recorded below */
  status text not null default 'open'
    check (status in ('open', 'awaiting_client', 'blocked', 'closed')),

  -- WHAT WAS OBSERVED
  /*  renewed / renewed_upgraded / renewed_downgraded   we kept it
      declined   the client was asked and said no
      lapsed     the date passed and nobody decided
      left       moved to another provider, or no longer under us
      ceased     the client closed down
      cancelled  ended deliberately rather than allowed to run out */
  outcome text
    check (outcome in ('renewed', 'renewed_upgraded', 'renewed_downgraded',
                       'declined', 'lapsed', 'left', 'ceased', 'cancelled')),

  /* WHEN IT HAPPENED. Nullable, and the NULLs are the honest part: nothing in
     the source carries a renewal date — `last_purchased_at` is empty on all
     6,219 rows — so a cycle closed from a Lark note has no date and says so. */
  outcome_at date,

  /* WHEN WE WROTE IT DOWN. Always present on a closed row. Kept apart from
     `outcome_at` so a backfill cannot masquerade as five hundred renewals that
     all happened this morning. */
  outcome_recorded_at timestamptz,

  /*  lark_note  read off `service_lines.renew_note` by the seeder
      console    a person recorded it in the admin console
      sweep      set by an automated rule that can name itself

     A console observation OUTRANKS a note: the seeder never overwrites one.
     That rule lives in the seeder rather than in a trigger because it is about
     which WRITER wins, and a trigger that silently discarded a person's entry
     would be the harder failure to notice. */
  outcome_source text
    check (outcome_source in ('lark_note', 'console', 'sweep')),

  /* GENERATED, not set by the writer — 0105's `counts_as_correctness` trick.
     This is the 16.E.10 ground-truth column and no query can get it wrong by
     forgetting a bucket. NULL while `outcome` is NULL, so a cycle nobody has
     looked at yet is never counted as a loss. */
  kept boolean
    generated always as (
      outcome in ('renewed', 'renewed_upgraded', 'renewed_downgraded')
    ) stored,

  -- PROVENANCE OF THE TEXT
  /* The `renew_note` verbatim, and its normalised fold. Kept because the
     collapse above is a JUDGEMENT — four spellings became `left` — and a
     judgement whose input was thrown away cannot be revisited. */
  source_note text,
  source_note_key text,

  owner_employee_id uuid references employees(id) on delete set null,
  note text,

  -- THE TOMBSTONE. See the header.
  /* Set when the line was found absent from the Lark Base (its
     `source_deleted_at` is non-null), cleared when it comes back. Deliberately
     NOT a status: status survives untouched so a reopened row resumes where it
     was, and no outcome is invented for a record that merely vanished. */
  source_removed_at timestamptz,

  opened_at  timestamptz not null default now(),
  closed_at  timestamptz,
  /* The last seeder pass that saw this cycle. Makes "is this row still being
     maintained?" an exact question rather than a date-eyeballing exercise —
     the `synced_at` lesson from the Lark sync. */
  last_seen_at timestamptz not null default now(),

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  /* ONE ROW PER CYCLE. The whole point of the table: a line renews every year,
     so the line is not the unit of work. */
  constraint renewal_queue_one_row_per_cycle unique (service_line_id, due_on),

  /* A closed row must say what happened and when it was recorded. Without this
     `closed` degrades into "somebody cleared it off the list", which is the
     state the free-text column is already in. */
  constraint renewal_queue_closed_has_outcome
    check (status <> 'closed'
           or (outcome is not null
               and outcome_recorded_at is not null
               and closed_at is not null)),

  /* And a row that is not closed must not carry one. This is the constraint
     that enforces the tombstone decision: `source_removed_at` never closes
     anything, so a removed row cannot acquire an outcome by that route. */
  constraint renewal_queue_open_has_no_outcome
    check (status = 'closed' or outcome is null),

  /* An outcome with no provenance is somebody's guess wearing a lab coat —
     0105's phrasing, and the same failure. */
  constraint renewal_queue_outcome_is_attributed
    check (outcome is null or outcome_source is not null),

  /* An outcome cannot predate the cycle it belongs to by more than a year;
     mostly this catches a `due_on`/`outcome_at` transposition. */
  constraint renewal_queue_outcome_not_absurdly_early
    check (outcome_at is null or outcome_at >= due_on - 400)
);

create index if not exists idx_renewal_queue_working
  on renewal_queue (status, due_on)
  where status <> 'closed';
create index if not exists idx_renewal_queue_outcomes
  on renewal_queue (outcome, outcome_recorded_at desc)
  where outcome is not null;
create index if not exists idx_renewal_queue_line
  on renewal_queue (service_line_id, due_on desc);
create index if not exists idx_renewal_queue_removed
  on renewal_queue (source_removed_at)
  where source_removed_at is not null;

drop trigger if exists trg_renewal_queue_updated_at on renewal_queue;
create trigger trg_renewal_queue_updated_at
  before update on renewal_queue
  for each row execute function set_updated_at();

comment on table renewal_queue is
  '16.A.10. One row per renewal CYCLE - (service_line_id, due_on) - recording where the work stands and what was observed. It exists because renew_note already carries the outcome in plain text but carries no cycle, no date and no owner: 1,587 of the 1,607 lines marked "renewed" have a FUTURE expiry, so the word describes the cycle that already closed while the line is due again. Never writes to service_lines (rules S6/S7).';
comment on column renewal_queue.due_on is
  'The service line''s expires_at AS IT STOOD when this cycle was opened. Captured, never recomputed - a renewal moves expires_at, and a key that followed it would rewrite history every time somebody did their job.';
comment on column renewal_queue.status is
  'Where the WORK stands, not how it ended. open | awaiting_client | blocked | closed. awaiting_client exists because 143 live lines say "no reply" and silence is not a decision.';
comment on column renewal_queue.outcome is
  'What was OBSERVED. NULL until something is. Eight values folded from eighteen renew_note spellings: declined (client said no), lapsed (nobody decided), left (moved elsewhere - collapses migrating out / migrate out done / moved out from verz / not under us) and ceased (client closed down) are kept apart because each supports a different action. The verbatim note survives in source_note so the collapse can be revisited.';
comment on column renewal_queue.outcome_at is
  'When the renewal outcome actually happened. NULLABLE ON PURPOSE: nothing in the source carries a renewal date - service_lines.last_purchased_at is populated on 0 of 6,219 rows and renew_note is a bare word - so a cycle closed from a Lark note has no date and must say so rather than borrow one from expires_at, which is the value that moved.';
comment on column renewal_queue.outcome_recorded_at is
  'When we wrote the outcome down. Always present on a closed row, and kept apart from outcome_at so a backfill of historical outcomes cannot read as five hundred renewals that all happened this morning.';
comment on column renewal_queue.kept is
  'Generated from outcome. The 16.E.10 ground-truth column: true for the three renewed variants, false for the five loss outcomes, NULL while nothing has been observed. Generated rather than written so no reader can miscount by forgetting a bucket - the same reason corpus_expectations.counts_as_correctness is.';
comment on column renewal_queue.outcome_source is
  'lark_note (read off service_lines.renew_note by the seeder) | console (a person recorded it) | sweep (an automated rule). A console observation outranks a lark_note one and the seeder never overwrites it.';
comment on column renewal_queue.source_removed_at is
  'The line was found absent from the Lark Base (0067 tombstoned it). Set by the sweep, cleared when the record reappears, and DELIBERATELY NOT A STATUS: status is left untouched so a reopened row resumes as awaiting_client rather than restarting, and no outcome is invented for a record that merely vanished. Nothing is ever deleted.';

-- ---------------------------------------------------------------------------
-- 2. THE READ PATH — one definition of "which bucket is this row in"
-- ---------------------------------------------------------------------------
--
-- The screen, the CLI report and anything added later read THIS, not the table.
-- 0067's finding was that the read paths are the dangerous half of a soft
-- delete: two callers each remembering to exclude removed rows are two callers
-- who will eventually disagree about a renewal.

create or replace view v_renewal_queue with (security_invoker = true) as
select
  q.id,
  q.service_line_id,
  q.due_on,
  /* Singapore's calendar day, exactly as v_service_expiry pins it (0025). Not
     current_date, which is the session's. */
  (q.due_on - (now() at time zone 'Asia/Singapore')::date) as days_until_due,
  q.client_id,
  coalesce(c.name, q.client_name_at_open)                  as client_name,
  coalesce(w.domain, sl.domain_linked, sl.domain_from_description, q.domain_at_open) as domain,
  q.line_type,
  sl.description,
  sl.plan_name,
  sl.provider,
  sl.price,
  sl.currency,
  /* The line's CURRENT expiry, beside the cycle this row was opened for. When
     they differ, the line has been renewed since — which is evidence a person
     can act on, and is exactly the inference that must never be written into
     `outcome` on its own. Shown; never harvested automatically. */
  sl.expires_at        as line_expires_at,
  sl.renew_note        as line_renew_note,
  sl.source_deleted_at as line_source_deleted_at,

  q.status,
  q.outcome,
  q.outcome_at,
  q.outcome_recorded_at,
  q.outcome_source,
  q.kept,
  q.source_note,
  q.source_removed_at,
  q.owner_employee_id,
  e.full_name          as owner_name,
  q.note,
  q.opened_at,
  q.closed_at,
  q.last_seen_at,

  /* THE ONE FOLD. Removal wins over status because a row whose line is gone
     from the Base is not work anybody can do, whatever the status says — and
     because it is reversible, so the status underneath must survive. */
  case
    when q.source_removed_at is not null then 'source_removed'
    else q.status
  end as queue_state
from renewal_queue q
left join service_lines sl on sl.id = q.service_line_id
left join clients   c on c.id = q.client_id
left join websites  w on w.id = sl.website_id
left join employees e on e.id = q.owner_employee_id;

comment on view v_renewal_queue is
  '16.A.10. The queue with its client, domain and owner resolved, and ONE definition of queue_state - open | awaiting_client | blocked | closed | source_removed - so the admin screen, the CLI report and anything added later cannot disagree about which renewals are outstanding. Same reasoning as v_service_expiry (0067): the read paths are the dangerous half of a soft delete. line_expires_at is shown beside due_on so a person can SEE that a line has been renewed since; that difference is never harvested into outcome, because an expiry that moved is the circular evidence 16.A.10 exists to replace.';

-- ---------------------------------------------------------------------------
-- 3. RLS — on from the first line, per 0080
-- ---------------------------------------------------------------------------
--
-- 0080 exists because seven tables shipped with RLS off and the public anon key
-- could read them through PostgREST. This table holds client names, domains and
-- commercial outcomes, so the same posture applies on day one: read for anyone
-- who has cleared Supabase Auth, writes service-role only (RLS is never applied
-- to the service role, which is what the seeder and the console both use).

alter table renewal_queue enable row level security;

drop policy if exists "renewal_queue readable by authenticated" on renewal_queue;
create policy "renewal_queue readable by authenticated"
  on renewal_queue for select to authenticated using (true);
