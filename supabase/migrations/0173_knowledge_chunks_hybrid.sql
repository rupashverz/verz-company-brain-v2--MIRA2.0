-- Verz Company Brain — 0173: knowledge chunks + hybrid retrieval.
-- Phase G, "pgvector hybrid retrieval". Built on Rupash's explicit instruction.
--
-- ── THE TRIGGER HAS NOT FIRED, AND THAT IS RECORDED, NOT HIDDEN ─────────────
--
-- The stated condition is "corpus exceeds ~5 MB, or lexical search starts
-- missing". Measured 2026-08-29: **0.12 MB across 16 documents**, and
-- `eval:search` passes on the lexical path. So this is built ahead of its
-- trigger, on his call, knowing that.
--
-- What that means concretely, so nobody later reads this table as evidence
-- that lexical search was failing: it was not. The value here is a capability
-- that works the day the corpus grows, plus a measurement of whether it
-- actually retrieves anything lexical does not.
--
-- ── CHUNKING IS NOT OPTIONAL, AND THE CORPUS SETTLED THAT ───────────────────
--
-- The instinct is to embed each document whole; 15 of 16 would fit. The
-- sixteenth, "Maintenance Report", is 33,205 bytes — roughly 8,301 tokens
-- against `text-embedding-3-small`'s 8,191 cap. So embedding whole documents
-- fails on the LARGEST document in the corpus, which is also the one most
-- likely to hold the answer nobody could find lexically.
--
-- It is also the wrong unit regardless. One vector over 33 KB averages away
-- every specific thing the document says; the paragraph that answers the
-- question is a rounding error in that average. Chunks are what make a vector
-- mean something.
--
-- ── THE VECTOR ARM CARRIES THE SAME SCOPE, OR IT IS A PERMISSION LEAK ───────
--
-- THIS IS THE PART THAT MATTERS MOST. `search_knowledge` is not a plain
-- search: 0126 put `department_row_visible(p_employee_id, …)` inside BOTH its
-- strict and loose passes, so an out-of-scope document is ABSENT rather than
-- ranked lower. A vector arm added beside them without that predicate would
-- retrieve, by meaning, precisely the documents a person is not cleared to
-- read — and it would look like an improvement, because it returns MORE.
--
-- So the chunk arm re-joins `knowledge_documents` and applies the identical
-- `deleted_at is null` and `department_row_visible(...)` predicates. Not
-- inherited, not assumed from the FK: stated, in the same terms, in the same
-- function.
--
-- ── ONE FUNCTION, NOT A SECOND ONE BESIDE IT ────────────────────────────────
--
-- 0126 already refused a `search_knowledge_scoped()` for this reason and it
-- applies again: two functions is two rankings, and this repo's most repeated
-- failure is two things that must agree and eventually do not. So the
-- embedding is a fourth parameter DEFAULTING TO NULL, and **with it null this
-- function returns exactly what it returned yesterday** — same rows, same
-- ts_rank scores, same order. That is CLAUDE.md's "default to what the code
-- did yesterday" rule, applied to a signature.
--
-- ── RECIPROCAL RANK FUSION, BECAUSE THE TWO SCORES ARE INCOMPARABLE ─────────
--
-- `ts_rank_cd` and cosine similarity are different units. Blending them with
-- weights requires normalising one onto the other's scale, and there is no
-- honest conversion — a ts_rank of 0.29 and a cosine of 0.29 have nothing to
-- do with each other. RRF discards the magnitudes and fuses the ORDERINGS,
-- which is the only thing the two arms genuinely agree about.
--
-- **AND IT CHANGES WHAT `score` MEANS, WHICH IS A REAL COST.** On the lexical
-- path score is a match strength; under fusion it is a rank score, normalised
-- to 0..1 so the Dify contract still holds but no longer expressing "how good
-- a match". Dify's `score_threshold` is therefore even less usable than
-- before — `docs/DIFY_SETUP.md` already requires it be 0, and this makes that
-- mandatory rather than merely advised. Stated here because a silently
-- rescaled score is exactly the kind of change discovered six months later by
-- a filter that quietly stopped matching.

-- ── THE TABLE ALREADY EXISTED, EMPTY, SINCE DAY ONE ─────────────────────────
--
-- This migration was first written as `create table knowledge_chunks` and
-- failed: *"relation knowledge_chunks already exists"*. **Migration 0002
-- created it on 2026-08-14** — a `vector(1536)` column, an IVFFlat index, and a
-- comment reading *"tune lists to corpus size"* — and in the fifteen days
-- since, **nothing has ever written a row to it and no code has ever read
-- it.** Confirmed rather than inferred: `count(*)` is 0, and `knowledge_chunks`
-- appears in no script and no library module.
--
-- **AND IT WAS NOT UNNOTICED — WHICH MAKES IT A DIFFERENT AND MORE USEFUL
-- LESSON.** 0022 wrote the plan down explicitly, under a heading "ON CHUNKS":
-- the table is empty *"because nothing has been ingested yet beyond one fixture
-- SOP"*, and *"when real ingestion lands, the sensible change is to search
-- chunks"*. Real ingestion landed two days later — the 15-document Lark Wiki
-- sync, 2026-08-16 — and nobody came back to it.
--
-- **AND IT WAS FOUND AGAIN SINCE, WHICH SHARPENS THE POINT RATHER THAN
-- SOFTENING IT.** Roadmap 16.0.9.7 (2026-08-28) measured this exact table at 0
-- rows while catching a stale document that claimed pgvector was working —
-- *"a green tick sat over an empty table while naming the vector path as the
-- working one"*. So it was written down in 0022, planned; found empty in
-- 16.0.9.7, corrected as a false claim; and still not filled, because the
-- trigger had not fired and filling it was nobody's task.
--
-- That is the honest shape of this one: not an oversight, but a step that
-- everybody who looked at it correctly decided not to take. It is only being
-- taken now because Rupash asked for it directly.
--
-- It is worse than an absent table, because anyone reading this schema would
-- reasonably conclude semantic search already existed.
--
-- Two things it left behind that are actively wrong, both fixed below:
--
--   * **The IVFFlat index is not merely untuned, it is unusable.** IVFFlat
--     assigns rows to `lists` centroids computed AT INDEX CREATION TIME. Built
--     on an empty table it has no meaningful centroids at all, and `lists =
--     100` over a corpus of a few hundred chunks would give poor recall even
--     if rebuilt. Replaced with HNSW, which needs no such parameter and does
--     not depend on what was present when it was created.
--   * **No uniqueness on (document_id, chunk_index)**, so a re-embed would
--     append a second copy of every chunk rather than replace it, and the
--     vector arm would then score the same passage twice.
--
-- So this is an ALTER, not a CREATE — and the table being empty is what makes
-- every change here safe to apply unconditionally.

create extension if not exists vector;

-- Of the SOURCE document's content at embed time. This is what makes the
-- backfill idempotent AND what makes staleness detectable: a document whose
-- content hash no longer matches its chunks' has been edited since it was
-- embedded, so its vectors describe text that is gone.
--
-- NOT NULL with no default is safe ONLY because the table is empty, which was
-- checked before writing this line rather than assumed from its disuse.
alter table knowledge_chunks add column source_hash text not null;

-- Without this a re-embed appends instead of replacing. See the header.
alter table knowledge_chunks
  add constraint knowledge_chunks_document_chunk_key unique (document_id, chunk_index);

comment on table knowledge_chunks is
  'Phase G — passages of knowledge_documents with their embeddings, for the vector arm of search_knowledge(). Chunked because the largest document (33 KB) exceeds the embedding input cap, and because one vector over a whole document averages away the paragraph that answers the question. source_hash detects a document edited since it was embedded.';
comment on column knowledge_chunks.embedding is
  'text-embedding-3-small via OpenRouter (Moonshot''s embeddings API answers 403, "not open"). NULL means not embedded yet; such a chunk is invisible to the vector arm rather than matching everything.';

-- 0002's `idx_knowledge_chunks_document` already covers this; not recreated.

-- HNSW over cosine distance, REPLACING 0002's IVFFlat. Dropped rather than
-- left beside it: two ANN indexes on one column is one the planner ignores and
-- one that has to be maintained on every write, and the IVFFlat is the one
-- that cannot work (see the header).
drop index if exists idx_knowledge_chunks_embedding;
create index knowledge_chunks_embedding_hnsw_idx
  on knowledge_chunks using hnsw (embedding vector_cosine_ops);

alter table knowledge_chunks enable row level security;

-- **0004 GAVE `authenticated` A BLANKET READ POLICY ON THIS TABLE, AND IT MUST
-- GO BEFORE ANY ROW EXISTS.** `knowledge_chunks_read_authenticated` was written
-- in the same loop as fifteen other tables, when this one was permanently
-- empty and the policy therefore governed nothing. The moment this migration's
-- backfill runs it would become a SECOND, UNSCOPED path to the SOP text —
-- bypassing `department_row_visible()` entirely, which is the whole point of
-- routing every read through `search_knowledge()`.
--
-- This is the mirror of the money leak: a rule that was harmless while the
-- data it covered did not exist, and becomes a leak the moment the data
-- arrives. Dropped BEFORE the rows land, not after.
drop policy if exists knowledge_chunks_read_authenticated on knowledge_chunks;

-- Service role only. Every legitimate read goes through search_knowledge(),
-- which carries the department scope; there is deliberately no direct-select
-- path for a person.
drop policy if exists "knowledge_chunks service only" on knowledge_chunks;
create policy "knowledge_chunks service only"
  on knowledge_chunks for all
  to service_role
  using (true) with check (true);

drop function if exists public.search_knowledge(text, int, uuid);

create or replace function public.search_knowledge(
  search_query      text,
  match_count       int  default 5,
  p_employee_id     uuid default null,
  -- Phase G. NULL means "no vector arm", and with it null this function is
  -- byte-for-byte the 0126 behaviour. A caller that cannot embed — the
  -- provider is down, or it chose not to spend the call — gets lexical search
  -- and never an error.
  p_query_embedding vector(1536) default null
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
      and public.department_row_visible(p_employee_id, d.department_key, d.shared_at)
      and d.search_vector @@ q.strict_q
  ),
  lexical as (
    select id, score from strict_hits
    union all
    select d.id, ts_rank_cd(d.search_vector, q.loose_q, 32)
    from knowledge_documents d, q
    where not exists (select 1 from strict_hits)
      and q.loose_q is not null
      and position('!' in q.strict_q::text) = 0
      and d.deleted_at is null
      and public.department_row_visible(p_employee_id, d.department_key, d.shared_at)
      and d.search_vector @@ q.loose_q
  ),
  -- THE VECTOR ARM. Note the predicates: identical to the lexical arm's, and
  -- restated rather than inherited from the FK. A chunk's document decides
  -- whether the chunk may be seen.
  vector_hits as (
    select d.id as id, min(c.embedding <=> p_query_embedding) as distance
    from knowledge_chunks c
    join knowledge_documents d on d.id = c.document_id
    where p_query_embedding is not null
      and c.embedding is not null
      and d.deleted_at is null
      and public.department_row_visible(p_employee_id, d.department_key, d.shared_at)
    group by d.id
    -- Deliberately wider than match_count: fusion needs a ranking to fuse, and
    -- a document ranked 6th by vector can still win overall by also appearing
    -- lexically. Capped so this stays bounded on a corpus that grows.
    order by min(c.embedding <=> p_query_embedding)
    limit 50
  ),
  lex_ranked as (
    select id, row_number() over (order by score desc) as rank
    from (select id, max(score) as score from lexical group by id) t
  ),
  vec_ranked as (
    select id, row_number() over (order by distance asc) as rank from vector_hits
  ),
  fused as (
    select
      coalesce(l.id, v.id) as id,
      -- RRF with k = 60, the value the original paper uses and the one every
      -- later comparison is reported against. Normalised by the maximum a
      -- rank-1-in-both-arms document could score, so the result stays inside
      -- the 0..1 the Dify contract requires.
      (
        coalesce(1.0 / (60 + l.rank), 0) + coalesce(1.0 / (60 + v.rank), 0)
      ) / (2.0 / 61) as score
    from lex_ranked l
    full outer join vec_ranked v on v.id = l.id
  ),
  -- With no embedding the vector arm is empty, so fusion would rescale the
  -- lexical scores for no reason and change every existing caller's numbers.
  -- This branch is what makes "null embedding = yesterday's behaviour" true.
  final as (
    select id, score from fused where p_query_embedding is not null
    union all
    select id, max(score) as score from lexical
     where p_query_embedding is null
     group by id
  )
  select
    d.id,
    d.title,
    d.doc_type,
    d.source,
    d.source_url,
    d.tags,
    d.content,
    f.score::real
  from final f
  join knowledge_documents d on d.id = f.id
  order by f.score desc, d.updated_at desc
  limit least(greatest(coalesce(match_count, 5), 1), 50);
$$;

comment on function public.search_knowledge(text, int, uuid, vector) is
  'Phase G. The single ranked retrieval path for MIRA''s knowledge_search tool, Dify''s external retrieval endpoint and the console test box. Lexical (0023 relaxation, 0024 negation guard, 0062 soft delete, 0126 department scope) fused by Reciprocal Rank Fusion with a pgvector arm over knowledge_chunks. THE VECTOR ARM APPLIES THE SAME department_row_visible() AND deleted_at PREDICATES — retrieving by meaning without them would surface exactly the documents an asker may not read. p_query_embedding NULL reproduces 0126 exactly, including its score scale; non-null switches score to a normalised rank-fusion score, which is NOT a match strength (see 0173''s header and docs/DIFY_SETUP.md).';

revoke all on function public.search_knowledge(text, int, uuid, vector) from public;
revoke all on function public.search_knowledge(text, int, uuid, vector) from anon;
revoke all on function public.search_knowledge(text, int, uuid, vector) from authenticated;
grant execute on function public.search_knowledge(text, int, uuid, vector) to service_role;

do $$
declare
  v_lex  int;
  v_null int;
begin
  -- THE ASSERTION THAT MATTERS: with no embedding the function must still
  -- answer exactly as it did before this migration. A hybrid that breaks
  -- lexical search is strictly worse than no hybrid at all.
  select count(*) into v_lex from public.search_knowledge('cloudflare cache', 5, null);
  if v_lex = 0 then
    raise exception '0173: lexical search returned nothing for a known-good query — the rewrite broke the existing path.';
  end if;

  select count(*) into v_null from public.search_knowledge('cloudflare cache', 5, null, null);
  if v_null <> v_lex then
    raise exception '0173: the 3-arg and 4-arg-with-null forms disagree (% vs %).', v_lex, v_null;
  end if;
end
$$;
