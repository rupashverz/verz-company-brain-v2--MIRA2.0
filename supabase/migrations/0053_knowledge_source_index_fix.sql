-- 0053 — make 0052's index actually usable for upserts.
--
-- 0052 created the unique index PARTIAL (`where source_url is not null`), on
-- the reasoning that `source_url` is nullable and several console-authored
-- documents must be allowed to coexist without one.
--
-- Two things wrong with that:
--
-- 1. IT DOES NOT WORK. PostgREST's `on_conflict=source,source_url` infers the
--    arbiter from the column list, and Postgres will not match a partial index
--    unless the statement repeats its predicate. The upsert failed outright
--    with "there is no unique or exclusion constraint matching the ON CONFLICT
--    specification" — loudly, which is the good direction to be wrong in.
--
-- 2. THE PREDICATE WAS NEVER NEEDED. A unique index in Postgres treats NULLs as
--    DISTINCT by default, so `('manual', NULL)` never collides with another
--    `('manual', NULL)`. Unlimited rows with no source URL are already allowed
--    by a plain unique index. I added a partial predicate to solve a problem
--    the database does not have, and it broke the thing it was there for.
--
-- Worth keeping the note rather than quietly swapping the index: the failure
-- mode of "clever constraint that silently does nothing" is much worse than
-- this one, and the only reason it surfaced immediately is that ON CONFLICT
-- refuses rather than guessing.

drop index if exists idx_knowledge_documents_source;

create unique index if not exists idx_knowledge_documents_source
  on knowledge_documents (source, source_url);

comment on index idx_knowledge_documents_source is
  'Makes ingestion idempotent — re-running a Lark Wiki sync updates rather than duplicating. NOT partial: Postgres already treats NULL source_url as distinct, and a partial index cannot be used as an ON CONFLICT arbiter.';
