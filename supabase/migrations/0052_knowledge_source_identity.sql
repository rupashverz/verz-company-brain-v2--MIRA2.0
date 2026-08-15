-- 0052 — give a knowledge document a stable identity, so ingesting twice is
-- not the same as ingesting twice as much.
--
-- `knowledge_documents` has no unique constraint on anything except its own
-- generated id. That was fine while the corpus was one hand-written fixture. It
-- stops being fine the moment a script ingests a Lark Wiki tree: every re-run
-- would insert a second copy of all fourteen documents, `search_knowledge()`
-- would return each SOP three or four times, and nobody would notice quickly
-- because the answers would still be *right* — just increasingly repetitive
-- and increasingly expensive.
--
-- This repo has been here before, in the same shape: "a table with no unique
-- constraint to upsert against isn't idempotent just because the script looks
-- idempotent" — `contacts` doubled on the second Laravel sync run for exactly
-- this reason.
--
-- (source, source_url) is the natural key. A Lark wiki node token is stable
-- across edits and renames, which is the property that matters: renaming a
-- document in Lark must update the row, not create a rival to it.
--
-- PARTIAL, because `source_url` is nullable and must stay so. A document typed
-- straight into the console has no source URL and no business having one
-- invented; several such documents must be allowed to coexist, and a plain
-- unique index would collapse them all into one on NULL.

create unique index if not exists idx_knowledge_documents_source
  on knowledge_documents (source, source_url)
  where source_url is not null;

comment on index idx_knowledge_documents_source is
  'Makes ingestion idempotent. Without it, re-running a Lark Wiki sync silently duplicates every document and search starts returning the same SOP several times — right answers, quietly getting worse.';

-- When it was last pulled from its source, as opposed to when the row changed.
--
-- `updated_at` moves whenever anything about the row changes, including a tag
-- edit made in the console. This answers a different question — "is what we
-- hold still current with Lark?" — and it is the one that matters when someone
-- says MIRA quoted an out-of-date process.
alter table knowledge_documents
  add column if not exists source_synced_at timestamptz;

comment on column knowledge_documents.source_synced_at is
  'Last successful pull from the source system. Distinct from updated_at, which also moves on local edits: this one answers "is this still current with Lark?".';
