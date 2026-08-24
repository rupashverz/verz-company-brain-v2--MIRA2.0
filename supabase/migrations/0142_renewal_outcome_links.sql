-- 0142 — ROADMAP 16.E.10. A place to persist a real correlation between a
-- `renewal_queue` OUTCOME and the specific MIRA activity, if any, that
-- touched it — so the comparison lib/brain/outcome-learning.ts computes does
-- not have to re-scan every tool call on every read.
--
-- ── THE GAP THIS CLOSES, CONFIRMED LIVE BEFORE WRITING ANY MATCHING LOGIC ──
--
-- `renewal_queue` (0112) already answers "did the client renew" for 615 real
-- cycles. Nothing connected that to a specific `ai_conversations` row, tool
-- call, or escalation. Checked three ways, not assumed:
--
--   * `escalation_routes` (0054) is read by `lib/brain/escalation.ts` and
--     rendered into the SYSTEM PROMPT as text on every answer — no column
--     anywhere records WHICH route an answer actually named. 16.E.11's own
--     roadmap entry already says as much for `confidence`; the same gap
--     exists for escalation and is wider, because there was never a column
--     to leave empty.
--   * `ai_conversations.client_id` is populated on 125 of 921 rows — only
--     when the HTTP caller already knew the client id (a service caller).
--     The reasoner resolving a client mid-answer never writes it back.
--   * `tool_calls.arguments` DOES carry an exact identifier on the two tools
--     built for a single record — `client_360` takes `clientId`, `website_360`
--     takes `websiteId` or a raw `domain` — which is the real, already-present
--     link point this migration exists to store.
--
-- ── WHAT WAS MEASURED, AND WHY THE TABLE STARTS EMPTY ───────────────────────
--
-- Measured live 2026-08-24, matching every tier `outcome-learning.ts`
-- implements (exact clientId via client_360, exact websiteId via website_360,
-- canonical-domain match via website_360/search_clients/find_client, and
-- floor-guarded fuzzy name match) against ALL 877 tool_calls ever recorded,
-- every source, no population filter at all:
--
--   0 of the 94 CLOSED renewal_queue cycles have ANY matching tool call.
--
-- That is not the matcher failing to fire — the same code finds 3 real
-- domain-tier hits and 7 client-level hits once the comparison is widened to
-- the 521 cycles that are still OPEN, so the machinery works. It is an honest
-- fact about how young real usage is: only 64 of 921 conversations are
-- source='human' (the rest are eval runs and machine/cron traffic —
-- `corpus-measure.mjs`'s own distinction), spanning ten days
-- (2026-08-14 to 2026-08-24), while the 94 closed outcomes were all
-- backfilled from Lark's pre-existing `renew_note` text in ONE run on
-- 2026-08-23 — renewals that mostly happened long before there was a MIRA to
-- ask about them. See `scripts/outcome-learning-measure.mjs` for the
-- reproducible figures and `lib/brain/outcome-learning.ts`'s header for why
-- the matching window has no lower bound today.
--
-- The table is built anyway, on the same reasoning `renewal_queue` itself
-- used for `outcome_at`: a mechanism that only gets built once real data
-- exists to populate it never gets built, because the day it would first be
-- useful is indistinguishable from every day before it. This is the row
-- shape ready for the day `outcome_recorded_at` stops being one batch date.
--
-- ── WHAT THIS MIGRATION DELIBERATELY DOES NOT DO ────────────────────────────
--
-- * **It inserts nothing.** `scripts/outcome-learning-measure.mjs --write`
--   populates it, re-runnably, on the same "seeds nothing itself" principle
--   0112 states for `renewal_queue` — a migration that inserted today's
--   (empty) result set would be a second writer of the script's own rows.
-- * **It does not restrict `renewal_queue_id` to closed cycles.** A link to a
--   still-OPEN cycle is a legitimate, different fact ("MIRA is already being
--   asked about this pending renewal") from the outcome comparison, which
--   needs `kept` and therefore needs `status = 'closed'` — that filter
--   belongs to the query that reads this table for the comparison, not to
--   the table itself.
-- * **It keeps only the WINNING tier per (cycle, conversation) pair, not
--   every tier that fired.** Same reasoning as `kept` being one generated
--   column rather than three checkable outcomes: one fact per row beats
--   several that can disagree about which one is authoritative.

create table if not exists renewal_outcome_links (
  id uuid primary key default gen_random_uuid(),

  renewal_queue_id uuid not null references renewal_queue(id) on delete cascade,
  conversation_id  uuid not null references ai_conversations(id) on delete cascade,
  /* The specific call that produced the match — deliberately a hard FK,
     unlike `tool_calls.conversation_id` itself (0049: that one must survive
     an answer that never completes). This table only ever records a call
     that was already read back successfully, so there is no matching
     "orphan is the interesting row" case here. */
  tool_call_id uuid not null references tool_calls(id) on delete cascade,

  /* The BEST tier only. Matches outcome-learning.ts's MatchTier exactly. */
  match_tier text not null
    check (match_tier in ('website_id_exact', 'client_id_exact', 'domain_match', 'name_match')),
  /* Human-readable evidence ("clientId=...", "domain=abc.com",
     "name~\"Beauty Language\"") — never re-parsed by anything, kept only so
     a person reading the table does not have to re-run the matcher to see
     why a row exists. */
  matched_on text not null,

  /* Snapshot of the conversation's source ('human' | 'eval' | 'machine') and
     timestamp at compute time, so a report can be read without a join back
     to `ai_conversations` — and so a re-classification of a conversation's
     source later cannot silently move a row between the graded and
     ungraded population without the change being visible here too. */
  conversation_source     text,
  conversation_created_at timestamptz not null,

  /* When the matcher produced this row, not when the conversation or the
     outcome happened — the `synced_at` / `last_seen_at` lesson (0067,
     0112): "is this link still current" must be an exact question. */
  computed_at timestamptz not null default now(),

  /* ONE winning link per cycle per conversation. A conversation that made
     both a client_360 and a website_360 call matching the same cycle keeps
     only the higher tier, per outcome-learning.ts's own ranking. */
  constraint renewal_outcome_links_one_per_pair unique (renewal_queue_id, conversation_id)
);

create index if not exists idx_renewal_outcome_links_cycle
  on renewal_outcome_links (renewal_queue_id);
create index if not exists idx_renewal_outcome_links_conversation
  on renewal_outcome_links (conversation_id);
create index if not exists idx_renewal_outcome_links_tier
  on renewal_outcome_links (match_tier);

comment on table renewal_outcome_links is
  '16.E.10. A confirmed correlation between a renewal_queue cycle and a real MIRA conversation that named the same client/site, so outcome comparisons do not re-scan tool_calls on every read. Populated by scripts/outcome-learning-measure.mjs --write, never seeded by this migration — measured live 2026-08-24, it starts at 0 rows, honestly: only 64 of 921 conversations are source=human, spanning 10 days, against 94 closed cycles whose outcomes were all backfilled from pre-existing Lark text on one date. Not a bug in the matcher (it does find real hits against the wider open-cycle population) — a fact about how young real usage is.';
comment on column renewal_outcome_links.match_tier is
  'website_id_exact (website_360 called with this exact site''s uuid) > client_id_exact (client_360 called with this exact client''s uuid — proves the client record was loaded, not that THIS line was read) > domain_match (a domain argument/query canonicalises to this cycle''s domain, via the same function websites.domain is generated by) > name_match (fuzzy, floor-guarded at 5 characters per 0057''s searchable_name() precedent). Ranked by what the argument actually proves, not by which fired first.';
comment on column renewal_outcome_links.renewal_queue_id is
  'Not restricted to closed cycles. A link to a still-open cycle is a real, different fact (ongoing engagement) from the outcome comparison, which needs status = closed and kept non-null — that filter belongs to the reader, not to this table.';

-- RLS on from the first line, per 0080: seven tables once shipped without it
-- and were live-exposed via the anon key. This table holds client names,
-- domains and the same commercial-adjacent renewal facts renewal_queue does.
alter table renewal_outcome_links enable row level security;

drop policy if exists "renewal_outcome_links readable by authenticated" on renewal_outcome_links;
create policy "renewal_outcome_links readable by authenticated"
  on renewal_outcome_links for select to authenticated using (true);
