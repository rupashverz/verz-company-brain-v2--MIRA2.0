-- 0139 — ROADMAP 16.E.6 / 16.E.7. The writer, and where its output is owned.
--
-- 0124 built the SELECTION half and said so plainly: "there is no
-- `synthesis_documents` table here: nothing writes one yet." Measured live
-- 2026-08-24 immediately before this migration: `synthesis_runs` held 0 rows —
-- the selection has been designed in exhaustive detail and never actually run.
-- This migration is the two small, additive facts `scripts/synthesis-write.mjs`
-- needs in order to exist at all: WHERE its output is owned, and HOW ONE
-- CANDIDATE remembers what it produced. It adds no new table.
--
-- ── 16.E.7 STAYS WITH 16.E.6 ON PURPOSE, AND THIS IS WHY THAT IS CHEAP HERE ──
--
-- The roadmap's own words: "§15's deferred list says before the next ingest,
-- not after. 16.E.6 IS that ingest." The audience mechanism already exists —
-- 0123 gave `knowledge_documents` a `department_key` FORCED by
-- `trg_knowledge_department_from_source` from the `connections` row named by
-- `source`, and 0126 taught `search_knowledge()` to call
-- `department_row_visible()`. Nothing here reimplements either. 16.E.7's whole
-- job, for THIS ingest, is: register a `connections` row so the existing
-- trigger has something to resolve `source = 'ticket_synthesis'` against,
-- exactly the shape 0117 already used for `lark_wiki`.
--
-- ── WHY `scope = 'department'`, `department_key = 'maintenance'` ────────────
--
-- The corpus is `v_ticket_corpus` — resolved Freshdesk tickets — and Freshdesk
-- is the Maintenance team's own support queue (0054's escalation table names
-- Maria, Poonam and Akashdeep, all Maintenance). There is exactly one
-- department in this schema today (`departments` holds one row, 'maintenance',
-- per 0123's own measurement), so this is not a close call: every synthesized
-- document is Maintenance's, the same as the 15 Lark Wiki SOPs already are.
--
-- ── WHY `shared_at` IS NEVER SET BY THE WRITER, STATED SO NOBODY "FIXES" IT ──
--
-- 0123: "sharing is an ACT, not a default … a recorded decision with an
-- author." Approving a synthesis CANDIDATE (`synthesis_candidates.status`)
-- authorises the Freshdesk fetch — 0124's own words, "approval gates the fetch,
-- not the other way round." It says nothing about the PROSE a writer then
-- produces from that fetch, which no human has read. So every row
-- `synthesis-write.mjs` inserts carries `department_key = 'maintenance'` and
-- `shared_at = null`: visible to Maintenance's 8 members via
-- `department_row_visible()`, invisible to everyone else, and — measured
-- against 0126's own "what this does not do" — invisible even to Maintenance
-- via MIRA today, because none of `search_knowledge()`'s three callers pass an
-- employee id yet. Publishing company-wide is 16.F.3's Publish control, not
-- this migration's, and not this writer's.
--
-- ── WHY A COLUMN AND NOT A THIRD `status` VALUE ──────────────────────────────
--
-- `synthesis_candidates.status` answers "should this shape be fetched and
-- written" (pending/approved/rejected) — a SELECTION decision. Whether it HAS
-- been written is a different question with a different author (the writer
-- script, not a human), and the two must stay separable: an approved-but-not-
-- yet-synthesized candidate and an approved-and-written one both read
-- `status = 'approved'` today, and folding "written" into that column would be
-- exactly the shape 0123 rejected for department_key vs shared_at — "answers
-- two questions… would make 'owned by Maintenance' and 'readable by everyone'
-- the same state." `synthesized_document_id` NULL means not yet written, which
-- is also what makes a re-run of the writer against the same shape an UPDATE
-- rather than a duplicate document (see the writer's own idempotency key,
-- `(source, source_url)`, unique since 0052).
--
-- `on delete set null`, not `cascade`: soft-deleting the produced document
-- (0062) must not silently rewrite the candidate that produced it back to
-- "not yet synthesized" — that would make a re-run of the writer look like the
-- first run, spending Freshdesk calls a human already paid for once.

-- ---------------------------------------------------------------------------
-- 1. The connection. Same shape as 0117's lark_wiki row.
-- ---------------------------------------------------------------------------
insert into connections (key, name, kind, status, scope, department_key, schedule)
values (
  'ticket_synthesis',
  'Ticket knowledge synthesis',
  'internal',
  'active',
  'department',
  'maintenance',
  'manual — scripts/synthesis-write.mjs, one candidate at a time, gated by human approval at /admin/synthesis'
)
on conflict (key) do update
  set name = excluded.name, scope = excluded.scope, department_key = excluded.department_key, schedule = excluded.schedule;

comment on table connections is
  'External systems the Brain reads, plus ticket_synthesis (0139): an INTERNAL writer, not an external system, registered here anyway because knowledge_department_from_source() (0123) resolves ownership by joining knowledge_documents.source against this table by key, and a second resolution mechanism for one row would be the readFixtureDates() failure again. An agent''s DATA sources are the ones linked to it through assistant_sources, which bounds what its tools may reach (0117). lark_directory is platform-wide and deliberately not linked: it feeds access control and no tool reads employees.';

-- ---------------------------------------------------------------------------
-- 2. What one candidate produced, if anything.
-- ---------------------------------------------------------------------------
alter table synthesis_candidates
  add column if not exists synthesized_document_id uuid references knowledge_documents(id) on delete set null,
  add column if not exists synthesized_at timestamptz;

comment on column synthesis_candidates.synthesized_document_id is
  '16.E.6. The knowledge_documents row the writer produced from this candidate, or null if it never has been. Deliberately not a fourth `status` value — status is the SELECTION decision (should this be fetched), this is the WRITER''s own record (was it), and 0123 already rejected folding two questions into one column for exactly this shape. ON DELETE SET NULL: soft-deleting the document must not make a re-run look like a first run and re-spend the Freshdesk calls a human already approved once.';

comment on column synthesis_candidates.synthesized_at is
  '16.E.6. When synthesized_document_id was last set. Distinct from decided_at (a human''s approve/reject) and from knowledge_documents.created_at (reachable only via the FK) for the same reason source_synced_at sits beside updated_at on knowledge_documents: "was this looked at by the current writer" is a different question from "when did the row last change."';

-- Only the candidates a run actually produced need finding by this; no new
-- index. `idx_synthesis_candidates_pending` (0124) already covers the
-- '/admin/synthesis' read path this migration does not change.

-- ---------------------------------------------------------------------------
-- 3. Assert the one fact the writer's safety depends on.
-- ---------------------------------------------------------------------------
--
-- knowledge_department_from_source() (0123) is a black box from here unless
-- this is checked: if the row above did not land, or landed with the wrong
-- scope, every document synthesis-write.mjs inserts with source =
-- 'ticket_synthesis' would get department_key forced to NULL — unowned, which
-- under department_row_visible() is invisible to EVERYONE, super admin
-- included, and would look like a bug in the trigger rather than in this
-- migration's own data.
do $$
declare
  v_scope text;
  v_dept  text;
begin
  select scope, department_key into v_scope, v_dept
    from connections where key = 'ticket_synthesis';

  if v_scope is distinct from 'department' or v_dept is distinct from 'maintenance' then
    raise exception
      '0139: connections.ticket_synthesis is scope=%, department_key=% — expected department/maintenance. knowledge_department_from_source() would force every synthesized document to the wrong owner.',
      v_scope, v_dept;
  end if;
end $$;
