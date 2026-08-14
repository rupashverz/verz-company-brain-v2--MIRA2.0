-- Verz Company Brain — 0022: real relevance ranking for the knowledge base
--
-- WHY THIS EXISTS
--
-- Two callers need to search SOPs, and until now only one of them existed:
-- the `knowledge_search` tool, which ran two `ilike '%query%'` scans and
-- returned whatever matched, in no particular order. That is adequate for a
-- reasoner that reads all five results anyway.
--
-- It is NOT adequate for Dify's External Knowledge API, which is the second
-- caller (see app/api/knowledge/retrieval/route.ts). That contract requires
-- every returned record to carry a `score` between 0 and 1, and Dify filters
-- on it with a caller-supplied `score_threshold`. A substring match has no
-- score. Inventing one — returning 1.0 for everything — would make the
-- threshold silently meaningless while looking like it worked, which is
-- worse than not having a score at all.
--
-- So the ranking is real: Postgres full-text search, weighted title > tags >
-- body, ranked with ts_rank_cd.
--
-- ON THE SCORE'S RANGE, WHICH MATTERS WHEN CONFIGURING DIFY
--
-- ts_rank_cd's normalisation flag 32 divides the rank by itself + 1, so the
-- result is mathematically in (0, 1). It is NOT a cosine similarity, and its
-- values run much lower — a genuinely good lexical match typically lands
-- around 0.05–0.3, not 0.8. A score_threshold tuned for embeddings will
-- therefore filter out every correct answer. Dify's knowledge base must be
-- configured with a threshold of 0 (documented in docs/DIFY_SETUP.md).
-- Stated here as well because this is the layer that produces the number.
--
-- ON CHUNKS
--
-- `knowledge_chunks` exists (migration 0002) and is empty — nothing has been
-- ingested yet beyond one fixture SOP, so there is nothing to chunk. This
-- searches whole documents. When real ingestion lands, the sensible change is
-- to search chunks and return the chunk as `content` with the document title
-- alongside; the function signature below already returns both, so that is a
-- body change here, not a change at either call site.

-- array_to_string() is STABLE, not IMMUTABLE (an array's text output depends
-- on the element type's output function), so it cannot appear in a generated
-- column. For text[] specifically the output IS immutable, so the standard
-- fix is a wrapper that says so. Same pattern as canonical_domain() in 0012.
create or replace function immutable_tag_text(tags text[])
  returns text
  language sql
  immutable
  parallel safe
as $$
  select coalesce(array_to_string(tags, ' '), '');
$$;

comment on function immutable_tag_text(text[]) is
  'IMMUTABLE wrapper over array_to_string for use in generated columns. array_to_string itself is only STABLE, which Postgres rejects in a generated expression.';

-- Generated, not trigger-maintained: the vector cannot drift from the text it
-- indexes, and nothing has to remember to update it. Same reasoning as
-- websites.domain in 0012.
alter table knowledge_documents
  add column if not exists search_vector tsvector
  generated always as (
    setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('english', immutable_tag_text(tags)), 'B') ||
    setweight(to_tsvector('english', coalesce(content, '')), 'C')
  ) stored;

create index if not exists idx_knowledge_documents_search
  on knowledge_documents using gin (search_vector);

comment on column knowledge_documents.search_vector is
  'Full-text index over title (weight A), tags (B) and content (C). Generated, so it cannot drift from the source columns.';

-- search_knowledge: the one ranking implementation, shared by the
-- `knowledge_search` reasoner tool and the Dify retrieval endpoint. Two
-- callers ranking the same corpus differently is how the same question starts
-- getting two different answers depending on which door it came through.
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
  -- websearch_to_tsquery, not to_tsquery: it accepts free-form user input
  -- (quotes, punctuation, "or", a bare apostrophe) without throwing, which
  -- to_tsquery does on anything that is not already valid tsquery syntax.
  -- A search box that 500s on an apostrophe is not a search box.
  with q as (
    select websearch_to_tsquery('english', coalesce(search_query, '')) as tsq
  )
  select
    d.id,
    d.title,
    d.doc_type,
    d.source,
    d.source_url,
    d.tags,
    d.content,
    -- 32 = divide the rank by itself + 1, bounding the result to (0, 1).
    -- Doing this in SQL rather than in each caller means the two callers
    -- cannot disagree about what a score means.
    ts_rank_cd(d.search_vector, q.tsq, 32) as score
  from knowledge_documents d, q
  -- An empty tsquery matches nothing rather than everything: a query of pure
  -- stop-words ("how do we do it") must return no results, not the whole
  -- corpus ranked 0.
  where q.tsq is not null
    and q.tsq::text <> ''
    and d.search_vector @@ q.tsq
  order by score desc, d.updated_at desc
  limit greatest(coalesce(match_count, 5), 1);
$$;

comment on function search_knowledge(text, int) is
  'Ranked full-text search over knowledge_documents. score is ts_rank_cd normalised to (0,1) — a LEXICAL score, not a cosine similarity, so its values run low (0.05-0.3 for a good match). Callers filtering on a threshold must account for that. Shared by the knowledge_search tool and POST /api/knowledge/retrieval so both rank identically.';

grant execute on function search_knowledge(text, int) to authenticated, service_role;
