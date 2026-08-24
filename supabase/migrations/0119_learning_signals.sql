-- 0119 — ROADMAP 16.E.1. The signals that need nobody to press anything.
--
-- ── THE THREE FIGURES THE ITEM QUOTES, RE-MEASURED AGAINST LIVE v2 ──────────
--
-- 16.E.1 reads: *"0 of 472 conversations have ever been rated, so explicit
-- feedback cannot be the mechanism; 14 re-asks and 8 dead ends already sit in
-- the data unused."* `scripts/signal-measure.mjs` re-derives all three rather
-- than trusting them, because this repo has overturned five quoted numbers in
-- three days. Measured 2026-08-24:
--
--   472 conversations   ->  **751**. Stale, as expected.
--
--   0 ever rated        ->  **HELD. 0 of 751.** `rating` is null on every row.
--                           So is `triaged_at`, and the triage control has been
--                           on /admin/platform/quality for a week. The item's
--                           premise is not merely still true, it is true of a
--                           second feedback affordance nobody has pressed
--                           either.
--
--   8 dead ends         ->  **44 zero-row tool calls over 38 conversations**,
--                           and the interesting half is that MOST OF THEM ARE
--                           CORRECT. Re-checked every distinct zero-row
--                           argument against the corpus it searched: 35 calls
--                           named something genuinely absent, 2 were not
--                           lookups at all, and **7 are real search failures**.
--
--   14 re-asks          ->  **NOT REPRODUCIBLE, and the naive count is noise.**
--                           Same asker, same normalised question, inside 15
--                           minutes: **6** — one `gate test`, and five repeats
--                           of a single EVAL question. **None of the six had a
--                           failing first answer.** And neither of the two
--                           genuine re-asks in the data shares a normalised key
--                           with what it repeats, so exact-key matching scores
--                           **0 of 2** on the real ones and 6 of 6 on fixtures.
--
--                           A first pass reported 16 here, by bucketing every
--                           unidentified conversation under one pseudo-asker —
--                           eleven `ping`s from several colleagues read as one
--                           person retrying. That is why the detector refuses
--                           to pair rows with no resolved asker at all.
--
-- ── WHY THIS TABLE IS NARROW WHERE THE ITEM LISTED FIVE SIGNALS ─────────────
--
-- Three types ship. Two are dropped, with the argument, because a named gap
-- beats a column that is always null (§13, and 15.0.8.1's `no_channel_access`).
--
--   ABANDONMENT — DROPPED, not observable. All 751 conversations carry a
--   non-empty answer; there are 0 traces without a conversation row; the failed
--   and stuck `lark_events` rows are transport errors against synthetic message
--   ids from evals — the system failing, not a person giving up. **Someone who
--   got a perfect answer and someone who gave up in disgust leave byte-
--   identical records**: one row, no rating, nothing after it. There is no
--   session to abandon until 16.E.17 builds one. Inventing a proxy — "no
--   follow-up within an hour" — would mark every satisfied asker as abandoned.
--
--   MANUAL OVERRIDE — DROPPED, nothing produces one. Three places would if
--   anyone used them, all measured 2026-08-24: `ai_conversations.triaged_at`
--   **0 of 751**; `renewal_queue.outcome_source = 'console'` **0 of 500** (79
--   lark_note, 421 unset); and of 1,000 `audit_logs` rows **not one** touches
--   `ai_conversations`, `ai_actions` or `assistant_prompt_versions` — every
--   `employee`-actor row is console administration: roles, watchlists,
--   knowledge documents, settings.
--
-- ── ONE ROW PER OBSERVATION, AND THE OBSERVATION IS THE SMALL THING ─────────
--
-- A dead end is a CALL, not a conversation: MIRA searched five ways for Sree
-- Narayana Mission and the fact that it was five is the diagnostic part. A
-- re-ask is a REPEAT, not a pair, so a third attempt adds a second row.
--
-- ── A REFUSAL IS A POINTER, NEVER A COPY ────────────────────────────────────
--
-- `access_refusals` (0097) already holds the channel, the reason, the identity
-- and the question, and /admin/activity/refusals already reads it. Copying
-- those fields here would put one fact in two tables that can disagree, which
-- is the failure this repo keeps finding. So the row carries `source_table` +
-- `source_ref` and the reader joins.
--
-- **And the honest note about volume: history holds exactly ONE such refusal,
-- and it is itself a test fixture** — identity `ou_definitely_not_a_real_
-- person_15_1_6`, written when 15.1.6 was verified. So the writer is exercised
-- and the signal is not. That is reported rather than padded: filtering
-- synthetic identities out by pattern would be the same guesswork that turned
-- "Released Live app in App Store" into a domain called `released`.
--
-- And only the reasons that turn a PERSON away — `unknown_person`,
-- `suspended`. `privileged_parameter` is the gate working correctly on someone
-- who is allowed in; `rate_limited` and `spend_capped` are throttles;
-- `channel_unknown` is a configuration error and is not about a person at all.
-- **Recording correct behaviour as a learning signal is the same mistake as
-- recording a correct empty result as a dead end** — one rule, applied twice.
--
-- ── A BACKFILL MUST NOT PASS FOR LIVE CAPTURE ───────────────────────────────
--
-- 16.A.10 split `outcome_at` from `outcome_recorded_at` so five hundred
-- historical renewals could not look like they all happened this morning. Same
-- split here: `occurred_at` is taken from the source row and is when the thing
-- happened; `detected_at` is when we wrote it down and defaults to now(); and
-- `origin` says which pass produced it. A row from the first sweep over ten
-- days of history is `backfill` and says so forever.
--
-- ── NO FK TO ai_conversations, THE SAME REASON AS 0049 ──────────────────────
--
-- The conversation row is written after the answer completes, so a question
-- that dies mid-loop would have its signal REJECTED — and that is the signal
-- most worth keeping. `detail.orphan_trace` records when it happened.
--
-- Likewise no FK on `source_ref`: it is `access_refusals.id` for one type and
-- `tool_calls.id` for another, and a polymorphic FK is not a thing. Kept as
-- text so a future source keyed on something other than a uuid — `lark_events`
-- is keyed on `event_id` — needs no column change.
--
-- ── COLUMNS THIS TABLE DELIBERATELY DOES NOT HAVE ───────────────────────────
--
-- `assistant_key`. There is one agent, `ai_conversations.assistant_key` (0092)
-- already records it, and `conversation_id` is one lookup away. §13: a column
-- enters in the change that adds its reader, and the reader for per-agent
-- signal is 16.F, not this one. A second copy of an agent id is a second copy
-- that can drift.
--
-- `verdict` on a dead end — whether the needle was a corpus gap or a search
-- gap. It is computed by the READER against today's corpus instead, because it
-- CHANGES: `CareCorner` was unfindable when it was asked and 0057 made it
-- findable. A stored verdict would be a wrong answer that arrives looking
-- exactly like a right one, which is the trap this file's neighbours are full
-- of. The reader's answer is never stale because it is never stored.

create table if not exists learning_signals (
  id uuid primary key default gen_random_uuid(),

  signal_type text not null
    check (signal_type in ('reask', 'dead_end', 'refusal')),

  /* WHEN IT HAPPENED — copied from the source row, never now(). */
  occurred_at timestamptz not null,

  /* WHEN WE WROTE IT DOWN. Never null. See the header for why these are two
     columns and not one. */
  detected_at timestamptz not null default now(),

  /* Which pass produced this row. `backfill` is the first sweep over history;
     `sweep` is every run after it. A reader that wants only signal the system
     saw as it happened filters on this, and a reader that wants everything
     does not have to guess. */
  origin text not null default 'sweep'
    check (origin in ('backfill', 'sweep')),

  /* THE IDEMPOTENCE KEY, and the reason the sweep can be re-run on a cron, from
     a laptop, or twice by mistake without duplicating anything. Derived from
     the id of the thing observed — `reask:<conversation_id>`,
     `dead_end:<tool_call_id>`, `refusal:<access_refusal_id>` — so it is stable
     across runs by construction rather than by a hash of mutable content. */
  dedupe_key text not null unique,

  /* Deliberately NOT a foreign key. See the header. Null on a refusal, which
     never became a conversation. */
  conversation_id uuid,

  /* The pointer, for signals that are a view onto a row somewhere else. */
  source_table text,
  source_ref   text,

  /* WHO. `asked_by_employee_id` is the real answer and is present on 34 of the
     64 human conversations. `asker_hint` is the recovered fallback — a Lark
     `sender_id` matched back from `lark_events` — kept in its own column
     precisely BECAUSE it is an inference, so nobody has to guess which rows
     rest on one. Two anonymous rows are never treated as one person asking
     twice. */
  asked_by_employee_id uuid references employees(id) on delete set null,
  asker_hint text,

  /* human | eval | machine, from `ai_conversations.source` (0098). Recorded
     rather than filtered on, because 19% of the ledger is eval traffic and
     72% is machine traffic: silently including it would make the counts a lie,
     and silently dropping it would hide that a detector fires at all. Null on
     a refusal — `access_refusals` has no such column, which is a real gap and
     not an omission here. */
  asked_by_source text,

  channel_key text,

  /* Per-type specifics, small. SUMMARIES, NEVER PAYLOADS — 0049's rule. The
     question text is not copied: it is on the conversation this row points at,
     and the reader joins the way /admin/platform/quality already does.
       reask     first_conversation_id, gap_minutes, similarity, evidence,
                 exact_key_match
       dead_end  tool, needle, orphan_trace
       refusal   reason  */
  detail jsonb not null default '{}'::jsonb
);

-- The reader's two queries: newest first, and newest first within one type.
create index if not exists idx_learning_signals_recent
  on learning_signals (occurred_at desc);
create index if not exists idx_learning_signals_type
  on learning_signals (signal_type, occurred_at desc);
-- "What happened on this question", from the question's side.
create index if not exists idx_learning_signals_conversation
  on learning_signals (conversation_id)
  where conversation_id is not null;

comment on table learning_signals is
  '16.E.1. Learning signal that needs nobody to press anything: re-asks, dead-end lookups, and access refusals. Three types ship; abandonment and manual override were dropped rather than faked - abandonment is not observable without a session (16.E.17), and nothing in this system produces a manual override (triaged_at 0 of 751, renewal outcome_source=console 0 of 500, no audit_logs row touches an ai_ table). Ratings are still 0 of 751, which is why this table exists at all.';

comment on column learning_signals.occurred_at is
  'When the thing happened, copied from the source row. Never now(). Split from detected_at so a backfill over ten days of history cannot look like it all happened this morning - the same split 0112 made between outcome_at and outcome_recorded_at.';

comment on column learning_signals.origin is
  'backfill = the first sweep over existing history; sweep = every run after it. Backfilled rows stay distinguishable forever, which is what stops a report over this table quietly counting ten days of archaeology as ten days of live capture.';

comment on column learning_signals.dedupe_key is
  'Unique. Derived from the id of the thing observed (reask:<conversation_id>, dead_end:<tool_call_id>, refusal:<access_refusal_id>), so re-running the sweep inserts nothing new. Stable by construction rather than by hashing mutable content.';

comment on column learning_signals.conversation_id is
  'Deliberately not a foreign key, the same reason as tool_calls (0049): the conversation row is written after the answer completes, so a question that died mid-loop would have its signal rejected - and that is the signal most worth keeping. detail.orphan_trace records when that happened.';

comment on column learning_signals.asker_hint is
  'A recovered identity, not a resolved one - the Lark sender_id matched back from lark_events for the 26 human Lark conversations the ask route never resolved to an employee. In its own column BECAUSE it is an inference: a reader is entitled to know which rows rest on one.';

comment on column learning_signals.asked_by_source is
  'human | eval | machine (0098). 19% of the ledger is eval traffic and 72% is machine traffic. Recorded rather than filtered, so the counts can be read honestly instead of being either inflated or silently pruned.';

comment on column learning_signals.detail is
  'Per-type specifics, summaries only - 0049s rule. The question text is not copied here; it is on the conversation this row points at.';

-- RLS: THE SAME SHAPE AS EVERY OTHER TABLE IN THIS SCHEMA (0004 / 0029 / 0080
-- / 0097). On, one select policy for `authenticated`, no insert/update/delete
-- policy; writes stay with the service role.
--
-- NOT OPTIONAL AND EASY TO FORGET: 0080 exists because seven tables shipped
-- without it and sat readable through the anon key. The failure is silent in
-- the direction that hides it - RLS on with NO policy returns `[]` with
-- `error: null`, which reads as an empty table rather than a refusal.
alter table learning_signals enable row level security;

create policy "learning_signals readable by authenticated"
  on learning_signals for select to authenticated using (true);

-- ── ONE VIEW, SO THE READER AND THE EVAL COUNT THE SAME THING ───────────────
--
-- The split that matters on every screen over this table is human versus
-- everything else, and a page that builds it inline is a page that will
-- eventually disagree with the next page. Same reason `v_service_expiry` and
-- `v_refusals` exist.
create or replace view v_learning_signal_summary as
  select
    signal_type,
    origin,
    coalesce(asked_by_source, 'unknown') as asked_by_source,
    count(*)                             as signals,
    count(distinct conversation_id)      as conversations,
    min(occurred_at)                     as first_seen,
    max(occurred_at)                     as last_seen
  from learning_signals
  group by 1, 2, 3;

-- A VIEW DOES NOT INHERIT THE BASE TABLE'S RLS, AND SUPABASE GRANTS SELECT ON
-- IT BY NAME.
--
-- The policy above stops `anon` reading `learning_signals`. It does NOT stop
-- `anon` reading a view over it: the view runs as its owner, so RLS on the base
-- table never applies, and Supabase's default privileges on `public` hand anon
-- the SELECT. 0116 records exactly this shape for functions — *"Supabase grants
-- EXECUTE to anon, authenticated and service_role BY NAME, so 0108's revoke
-- from PUBLIC left all three standing"* — and the same holds for relations.
--
-- This particular view exposes only counts, so the exposure would be small.
-- Revoked anyway, because "small" is a judgement that has to be remade every
-- time the view gains a column, and 0080 exists because seven tables shipped
-- readable through the anon key while nothing said so.
revoke all on table public.v_learning_signal_summary from anon;

comment on view v_learning_signal_summary is
  '16.E.1. Signal counts split by type, origin and who asked. asked_by_source is in the group key rather than filtered out: eval and machine traffic is most of the ledger, and a summary that hid it would be reporting fixture runs as staff behaviour. Revoked from anon: a view does not inherit the base tables RLS and Supabase grants SELECT on it by name.';
