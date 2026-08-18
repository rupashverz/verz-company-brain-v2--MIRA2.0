-- 0062 — deleting a document stops meaning destroying it, 2026-08-18.
-- Roadmap §2.11.4.4 / §2.12.3.
--
-- `delete` on the Knowledge screen issued a hard DELETE. There is no version
-- history for documents, so the text went with the row and nothing anywhere
-- could bring it back — on the one table whose whole content is written by
-- hand, and which the console itself describes as the largest remaining gap in
-- what the Brain can do.
--
-- THE DANGEROUS PART OF THIS MIGRATION IS NOT THE COLUMN, IT IS THE READ PATHS.
-- A soft delete that only hides rows from the admin list leaves MIRA answering
-- from documents somebody deleted, which is worse than the hard delete it
-- replaced: the person who deleted it believes it is gone. `search_knowledge()`
-- is the single function the reasoner's `knowledge_search` tool AND Dify's
-- retrieval endpoint both call, so it is redefined here rather than left for
-- each caller to filter — two callers filtering one corpus differently is how a
-- question starts getting two answers depending which door it came in by, which
-- is the reason that function exists in the first place.

alter table public.knowledge_documents
  add column if not exists deleted_at timestamptz,
  add column if not exists deleted_by uuid references public.employees(id) on delete set null;

comment on column public.knowledge_documents.deleted_at is
  'Soft delete. Non-null means the document is in the trash: excluded from search_knowledge() and from the console list, restorable, and still readable in the audit trail.';

-- Partial index: the common read is "everything not deleted", and the trash is
-- expected to stay small.
create index if not exists knowledge_documents_live_idx
  on public.knowledge_documents (updated_at desc)
  where deleted_at is null;

-- ---------------------------------------------------------------------------
-- The read path, redefined with the deletion filter in it
-- ---------------------------------------------------------------------------
--
-- Body is 0024's verbatim, plus `and d.deleted_at is null` in both passes.
-- Kept identical otherwise on purpose: the negation guard, the loose fallback
-- and the 50-row ceiling are each there for a reason recorded in their own
-- migrations, and rewriting them while adding a filter is how one quietly
-- disappears.
create or replace function search_knowledge(
  search_query text,
  match_count   int default 5
)
  returns table (
    document_id uuid,
    title       text,
    doc_type    text,
    source      text,
    source_url  text,
    tags        text[],
    content     text,
    score       real
  )
  language sql
  stable
  security invoker
  set search_path = public
as $$
  with q as (
    select
      websearch_to_tsquery('english', coalesce(search_query, '')) as strict_q,
      nullif(
        replace(plainto_tsquery('english', coalesce(search_query, ''))::text, '&', '|'),
        ''
      )::tsquery as loose_q
  ),
  strict_hits as (
    select d.id, ts_rank_cd(d.search_vector, q.strict_q, 32) as score
    from knowledge_documents d, q
    where q.strict_q::text <> ''
      and d.deleted_at is null
      and d.search_vector @@ q.strict_q
  ),
  hits as (
    select id, score from strict_hits
    union all
    select d.id, ts_rank_cd(d.search_vector, q.loose_q, 32)
    from knowledge_documents d, q
    where not exists (select 1 from strict_hits)
      and q.loose_q is not null
      -- '!' is tsquery's NOT. Its presence means the empty strict result was
      -- the user's intent, so there is nothing to recover.
      and position('!' in q.strict_q::text) = 0
      and d.deleted_at is null
      and d.search_vector @@ q.loose_q
  )
  select
    d.id,
    d.title,
    d.doc_type,
    d.source,
    d.source_url,
    d.tags,
    d.content,
    h.score
  from hits h
  join knowledge_documents d on d.id = h.id
  order by h.score desc, d.updated_at desc
  limit least(greatest(coalesce(match_count, 5), 1), 50);
$$;

comment on function search_knowledge(text, int) is
  'Ranked full-text search over live knowledge documents. Excludes soft-deleted rows (0062). The single ranking path for both MIRA''s knowledge_search tool and Dify''s external retrieval endpoint — two callers ranking one corpus differently is how a question gets two answers.';
