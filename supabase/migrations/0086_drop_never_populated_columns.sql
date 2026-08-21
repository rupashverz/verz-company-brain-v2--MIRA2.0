-- 0086 — drop five columns nothing has ever written and nothing reads.
--
-- WHY THESE FIVE AND NOT THE OTHER EMPTY ONES. Being 0% populated is not on
-- its own a reason to drop a column: `ai_conversations.rating` is 0 of 472 and
-- must stay, because the feedback path from 0051 works and simply nobody has
-- used it — that emptiness is a finding about adoption, not dead schema.
-- `service_lines.verified_at` is 0 of 6,219 and 16.0.6 fills it next week.
--
-- The test that separates them is THREE conditions, all required. The third
-- was added AFTER this migration ran, because this migration is what found it:
--   1. zero non-null values, re-checked immediately before this ran,
--   2. zero references anywhere under apps/ — no writer AND no reader, and
--   3. not named by an open item in docs/ROADMAP.md.
--
-- Condition 3 exists because of the fifth column below. ROADMAP §1.7.1 cited
-- requested_by_client_contact_id as the groundwork for client-facing identity.
-- It passed conditions 1 and 2 and was dropped, leaving that item pointing at
-- nothing. The drop still stands — an always-null column is a promise, not
-- groundwork — and §1.7.1 now says so, and re-adds the column with its reader.
-- A COLUMN CAN BE DEAD IN THE CODE AND ALIVE IN THE PLAN.
--
-- These five are the `laravel_client_id` shape exactly. That column was named
-- "the join key back to Laravel" in two documents, was 0% populated, was
-- structurally impossible to fill, and two code paths had come to depend on it
-- anyway. Migration 0010 dropped it for the reason this drops these: a column
-- that describes an intention is one a future reader will trust.
--
-- WHAT IS DELIBERATELY NOT HERE:
--   `assistants.model_profile`    — §15.0.6 says the render goes first and the
--                                   column drops in the same migration that
--                                   replaces it, in Phase 5. Dropping it early
--                                   breaks that pairing.
--   `ai_conversations.confidence` — §15.1.3 owns it, bundled with the ledger.
--                                   It also has a disagreement to settle first:
--                                   §16 wants confidence back and must define
--                                   what it MEANS before re-adding it (ADR
--                                   §15.1b).
--
-- REVERSAL. Nothing is lost, because there was nothing in them. Re-adding any
-- column restores the exact prior state: every value would be null either way.

alter table clients          drop column if exists company_registration;
alter table websites         drop column if exists pm_id;
alter table websites         drop column if exists developer_id;
alter table websites         drop column if exists designer_id;
alter table ai_conversations drop column if exists requested_by_client_contact_id;

comment on table websites is
  'Client websites. pm_id/developer_id/designer_id dropped in 0086 - never populated by any sync, read by nothing. Staff assignment lives on maintenance_plans.pm_name, which is populated and actually read.';
