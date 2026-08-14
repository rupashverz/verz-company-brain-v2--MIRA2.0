-- Verz Company Brain — 0023: don't return nothing just because one word missed
--
-- 0022 was applied and then tested against the real corpus, which is how this
-- surfaced. `websearch_to_tsquery` ANDs every term, so a natural-language
-- question fails as soon as ONE of its words is absent from the document —
-- even when the rest match perfectly:
--
--   "cloudflare cache"                -> hit,  score 0.6198
--   "purge the zone"                  -> hit,  score 0.0654
--   "how do we handle stale content"  -> NOTHING, because the SOP never uses
--                                        the word "handle", though it does
--                                        say "stale content" verbatim
--
-- "how do we handle X" is the exact phrasing the reasoner's own tool
-- description tells it to use, and the shape of question staff ask out loud.
-- Returning nothing there is not a tuning nicety, it is the tool failing at
-- its stated job.
--
-- The fix is progressive relaxation: try the strict AND first, and only if it
-- matches nothing, retry the same terms as an OR. Strict results are never
-- diluted by loose ones — the fallback runs only when the strict pass is
-- empty — so a precise query keeps its precision, and the score naturally
-- comes out lower for a partial match because fewer lexemes hit.
--
-- The loose query is built from plainto_tsquery, NOT from the
-- websearch_to_tsquery output. websearch supports negation ("cloudflare
-- -cache" -> 'cloudflare' & !'cach'), and swapping & for | there would
-- produce 'cloudflare' | !'cach', which matches every document that merely
-- lacks the word "cache" — turning an exclusion into a firehose.
-- plainto_tsquery ignores operators entirely and emits a plain AND of
-- lexemes, so & -> | means exactly "any of these words" and nothing else.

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
    -- Only consulted when the strict pass found nothing at all.
    select d.id, ts_rank_cd(d.search_vector, q.loose_q, 32)
    from knowledge_documents d, q
    where not exists (select 1 from strict_hits)
      and q.loose_q is not null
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
  limit greatest(coalesce(match_count, 5), 1);
$$;

comment on function search_knowledge(text, int) is
  'Ranked full-text search over knowledge_documents. Tries a strict AND of all terms, falling back to OR only when that matches nothing, so "how do we handle X" still finds a document that never says "handle". score is ts_rank_cd normalised to (0,1) — a LEXICAL score, not a cosine similarity, so its values run low. Shared by the knowledge_search tool and POST /api/knowledge/retrieval so both rank identically.';
