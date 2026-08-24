-- 0124 — ROADMAP 16.E.6. The selection layer for ticket knowledge synthesis.
--
-- WHAT THIS MIGRATION IS, AND WHAT IT DELIBERATELY IS NOT.
--
-- 16.E.6 reads "17,950 resolved HUMAN tickets against 16 knowledge documents",
-- and the obvious reading of that is: run a model over 17,950 tickets and write
-- knowledge out the other side. **Measured, that reading is wrong twice over**,
-- and the numbers are `scripts/synthesis-measure.mjs`, re-derivable on demand:
--
--   17,972   v_ticket_corpus today (the item says 17,950 — three days old)
--    6,329   are not knowledge at all: no-reply mail the 16.0.7 phrase list
--            never looked for, invoices, OTPs, out-of-office, passdowns
--   11,643   remain
--    4,584   of the resulting shapes occur EXACTLY ONCE. A thing that happened
--            once is a story, not a procedure
--      144   shapes recur at least five times across at least three parties.
--            **That is the corpus.** 1,760 tickets, not 17,950
--
-- So this migration stores a SELECTION and a human's decision on it. It does
-- not store synthesised documents, and there is no `synthesis_documents` table
-- here: nothing writes one yet, and §13's rule is that a column ships in the
-- same change as the code that reads it. `client.money` gated nothing for two
-- days, `model_providers.status` changed nothing, three `channels.config` keys
-- were read by nobody. A table for output that no writer produces would be the
-- fifth, and it would be the most convincing of them, because it would look
-- like the feature.
--
-- WHY A HUMAN DECIDES, WHICH IS THE HONEST ANSWER RATHER THAN THE SHORT ONE.
--
-- Subject-shape clustering is a coarse instrument on a median subject of 48
-- characters. It groups "WordPress Version + Plugin Updates" (141 tickets, 65
-- clients) correctly, and it also produces a 300-ticket cluster whose entire
-- surviving shape is the word "website". `minTokens` excludes 272 such buckets
-- and that threshold is a judgement, not a fact. Beyond it, whether "Site
-- Lockout Notification" is worth an SOP is a question about how Verz works, and
-- nothing in this database answers it. The screen at /admin/synthesis asks.
--
-- AND THE ORDER MATTERS FOR COST. Approval gates the Freshdesk fetch, not the
-- other way round. `tickets` carries no body text by design, so every body is
-- an API call, and the tenant's own rate-limit header says **40 requests per
-- minute**. 17,972 fetches is 7.5 hours of pure throttling; the 144 approved
-- candidates at 12 sampled bodies each is 1,120 calls, about half an hour.
-- Approving first is what makes the difference.

-- ---------------------------------------------------------------------------
-- The run. Every figure the selection produced, so it is re-read rather than
-- re-argued.
-- ---------------------------------------------------------------------------
--
-- FIVE QUOTED FIGURES FAILED RE-MEASUREMENT IN THIS REPO IN ONE WEEK, and
-- 16.E.6's own headline number is one of them (30,107 -> 17,950 -> 17,972).
-- The counts live on the row that produced them, with the parameters and the
-- selector version beside them, so a later disagreement is a diff between two
-- runs instead of an argument between two documents.
create table if not exists synthesis_runs (
  id uuid primary key default gen_random_uuid(),
  measured_at timestamptz not null default now(),

  /* Straight from v_ticket_corpus and knowledge_documents at run time. Both are
     the numbers the roadmap item quotes, so both are stored rather than
     recomputed by whoever reads this next. */
  corpus_rows int not null,
  knowledge_documents int not null,

  /* { "automated-sender": 1721, "internal-handover": 1814, ... } — keyed by the
     rule in lib/brain/synthesis-select.ts that made the call. FIRST MATCH WINS
     there, so these partition the corpus and sum to excluded_total. A count with
     no rule name attached is un-auditable, the same argument 0088 makes for
     tickets.source_class_rule. */
  excluded jsonb not null default '{}'::jsonb,
  excluded_total int not null,
  kept_rows int not null,

  /* Tickets whose subject left no token above the document-frequency cutoff.
     Reported rather than folded into "excluded": they were not rejected, they
     simply have no shape to cluster on, and treating the two as one is how a
     population disappears. */
  unshaped int not null default 0,

  clusters int not null,
  singletons int not null,
  candidates int not null,
  candidate_tickets int not null,

  /* What a full pass over the approved candidates would cost in Freshdesk
     calls, at sample_cap bodies per cluster. The whole reason the unit of
     synthesis is a cluster and not a ticket. */
  sampled_fetches int not null,

  /* minDocFrequency, minSize, minParties, minTokens, sampleCap. Stored because
     every count above is a function of them, and a threshold that lives only in
     a script is one the next run silently changes. */
  params jsonb not null default '{}'::jsonb,

  /* SELECTOR_VERSION. Two runs with different rules are not comparable, and
     nothing else on the row would say so. */
  selector_version text not null,

  notes text
);

create index if not exists idx_synthesis_runs_recent on synthesis_runs (measured_at desc);

comment on table synthesis_runs is
  '16.E.6. One measurement of the ticket corpus and what it yields as synthesis candidates. Stores the parameters and the selector version beside the counts, because every count is a function of them - and because 16.E.6 own headline figure has already been wrong twice (30,107 -> 17,950 -> 17,972 measured 2026-08-24).';

comment on column synthesis_runs.excluded is
  'Per-rule counts from lib/brain/synthesis-select.ts, first-match-wins, so they partition the corpus. Keyed by rule name for the same reason tickets.source_class_rule exists: a classification with no reason attached cannot be audited, and a wrong rule is one query from its blast radius.';

comment on column synthesis_runs.unshaped is
  'Tickets whose subject left no token above the document-frequency cutoff. NOT an exclusion - they were never rejected, they have no shape to cluster on. Counted separately so the population does not quietly vanish between two totals.';

comment on column synthesis_runs.sampled_fetches is
  'Freshdesk calls a full pass over the candidates would make, at params.sampleCap bodies per cluster. The tenant reports a 40-per-minute rate limit, so this is the difference between half an hour and seven hours.';

-- ---------------------------------------------------------------------------
-- The candidates, and the decision on each.
-- ---------------------------------------------------------------------------
--
-- `status` DEFAULTS TO 'pending' AND THAT IS THE DESIGN. Nothing may be
-- synthesised because a script decided it was frequent enough. The failure
-- direction is the same one `isExternalDomain` chose as an allowlist and 0088
-- chose by defaulting to 'human': an unreviewed thing waits for a person.
create table if not exists synthesis_candidates (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references synthesis_runs(id) on delete cascade,

  /* The document-frequency-filtered token signature. Human-readable on purpose
     ("plugin updates version wordpress") — a hash would be stable and
     unreviewable, and this column's whole job is to be reviewed. */
  shape_key text not null,

  /* The SHORTEST subject in the cluster: least client-specific decoration, so
     it reads closest to the shape itself. */
  label text not null,

  ticket_count int not null,

  /* BOTH breadth numbers, never one derived figure. client_id is null on 45% of
     the corpus - Freshdesk company is empty and the domain never matched a
     website - so a shape genuinely spanning twenty organisations can show
     distinct_clients = 0 and distinct_sender_domains = 20. The reviewer is
     entitled to see which of the two is carrying the claim. */
  distinct_clients int not null default 0,
  distinct_sender_domains int not null default 0,

  first_seen timestamptz,
  last_seen timestamptz,

  /* The Freshdesk ids a synthesis pass would actually fetch, spread evenly
     across the cluster's date range rather than the first N. Stored so the
     fetch is reproducible and so its cost is countable before it is paid. */
  sample_freshdesk_ids text[] not null default '{}',
  sample_subjects text[] not null default '{}',

  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected')),
  decided_by uuid references employees(id) on delete set null,
  decided_at timestamptz,
  decision_note text,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  /* One row per shape per run. Re-seeding a run updates rather than duplicates,
     the same reason 0052 put a unique index on (source, source_url): a table
     with nothing to upsert against is not idempotent just because the script
     looks it. */
  unique (run_id, shape_key)
);

create index if not exists idx_synthesis_candidates_run
  on synthesis_candidates (run_id, ticket_count desc);
create index if not exists idx_synthesis_candidates_pending
  on synthesis_candidates (run_id)
  where status = 'pending';

comment on table synthesis_candidates is
  '16.E.6. One recurring ticket shape that COULD become a knowledge document, and the human decision on whether it should. The unit is a cluster, not a ticket: 17,972 tickets hold 144 shapes that recur 5+ times across 3+ parties, and 4,584 shapes that occur exactly once. Approval gates the Freshdesk body fetch, which is the expensive half.';

comment on column synthesis_candidates.shape_key is
  'Tokens surviving the document-frequency cutoff, sorted. The client name is removed by the property that distinguishes it - it is rare - because there is no list to remove it with: Laravel client_name is often a person, the same company is spelled four ways, and client_id is null on 45% of the corpus.';

comment on column synthesis_candidates.status is
  'pending | approved | rejected. Defaults to pending and must: nothing is synthesised because a script found it frequent. Subject-shape clustering is coarse - one cluster of 300 tickets reduces to the single word website - so whether a shape is worth an SOP is a question about how Verz works, which this database does not answer.';

comment on column synthesis_candidates.sample_freshdesk_ids is
  'The bodies a synthesis pass would fetch for this cluster, capped by params.sampleCap and spread across its date range. tickets carries no body text by design (0049s rule: summaries, never payloads), so each one is a live Freshdesk call against a 40-per-minute limit.';

-- `updated_at` maintained by the same trigger as every other table here (0001).
drop trigger if exists trg_set_updated_at on synthesis_candidates;
create trigger trg_set_updated_at before update on synthesis_candidates
  for each row execute function set_updated_at();

-- ---------------------------------------------------------------------------
-- RLS. On, with one select policy for `authenticated`; writes stay with the
-- service role.
-- ---------------------------------------------------------------------------
--
-- NOT OPTIONAL AND EASY TO FORGET: 0080 exists because seven tables shipped
-- without it and sat readable through the anon key. The failure is silent in
-- the direction that hides it — RLS on with NO policy returns `[]` with
-- `error: null`, which reads as an empty table rather than as a refusal.
alter table synthesis_runs enable row level security;
alter table synthesis_candidates enable row level security;

create policy "synthesis_runs readable by authenticated"
  on synthesis_runs for select to authenticated using (true);

create policy "synthesis_candidates readable by authenticated"
  on synthesis_candidates for select to authenticated using (true);

-- ---------------------------------------------------------------------------
-- One view, so the screen and the seeder count the same thing.
-- ---------------------------------------------------------------------------
--
-- Same reason `v_service_expiry` and `v_learning_signal_summary` exist: a page
-- that builds this split inline is a page that will eventually disagree with
-- the next one.
create or replace view v_synthesis_progress with (security_invoker = true) as
  select
    c.run_id,
    c.status,
    count(*)                      as candidates,
    sum(c.ticket_count)           as tickets,
    sum(cardinality(c.sample_freshdesk_ids)) as sampled_fetches,
    min(c.first_seen)             as first_seen,
    max(c.last_seen)              as last_seen
  from synthesis_candidates c
  group by c.run_id, c.status;

-- A VIEW DOES NOT INHERIT THE BASE TABLE'S RLS AND SUPABASE GRANTS SELECT ON IT
-- BY NAME — 0119's note, and 0116's for functions. `security_invoker` closes
-- the first half; the revoke closes the second.
revoke all on table public.v_synthesis_progress from anon;

comment on view v_synthesis_progress is
  '16.E.6. Candidates, tickets and would-be Freshdesk calls per run per status. security_invoker plus a revoke from anon: a view does not inherit the base tables RLS, and Supabase grants SELECT on it by name.';
