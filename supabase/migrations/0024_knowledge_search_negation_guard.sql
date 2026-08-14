-- Verz Company Brain — 0024: relaxation must not resurrect an excluded term
--
-- Found by testing 0023, not by reading it. The OR fallback made `-term`
-- exclusion a no-op, and did it in the most misleading way possible:
--
--   query "cloudflare -cache"
--     strict:  'cloudflar' & !'cach'   -> no match (the SOP is ABOUT cache)
--     strict pass empty, so relaxation runs
--     loose:   'cloudflar' | 'cach'    -> matches, score 0.7826
--
-- So asking to exclude a word returned that word's document with a HIGHER
-- score than the unfiltered query did. A user who types a minus sign has
-- stated something specific; silently inverting it is worse than not
-- supporting the syntax at all.
--
-- The relaxation exists for the natural-language case ("how do we handle X"
-- where one word is absent), and a query carrying an explicit exclusion is
-- not that case: an empty strict result there means "nothing survived the
-- filter", which is a correct answer, not a miss to be recovered from. So
-- relaxation is skipped whenever the strict query contains a negation.
--
-- Also clamps match_count. Dify supplies top_k straight from its knowledge
-- base config, and nothing stopped a fat-fingered value from asking for the
-- whole corpus. The route clamps too; this is the layer that owns the query.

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
      -- websearch_to_tsquery, not to_tsquery: it accepts free-form user input
      -- (quotes, punctuation, a bare apostrophe) without throwing, and it
      -- honours quoted phrases and -negation when someone does use them.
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
    -- 32 = divide the rank by itself + 1, bounding the result to (0, 1).
    h.score
  from hits h
  join knowledge_documents d on d.id = h.id
  order by h.score desc, d.updated_at desc
  limit least(greatest(coalesce(match_count, 5), 1), 50);
$$;

comment on function search_knowledge(text, int) is
  'Ranked full-text search over knowledge_documents. Strict AND first; falls back to OR only when that matches nothing AND the query carries no negation, so "how do we handle X" still finds a document that never says "handle" while "-term" keeps excluding. score is ts_rank_cd normalised to (0,1) — a LEXICAL score, not a cosine similarity, so its values run low. Shared by the knowledge_search tool and POST /api/knowledge/retrieval so both rank identically. match_count is clamped to 1..50.';
