import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { safeCompare } from "@/lib/auth";

export const dynamic = "force-dynamic";

/**
 * POST /api/knowledge/retrieval — Dify's External Knowledge API, served from
 * Verz's own database.
 *
 * WHY THIS ENDPOINT IS THE WHOLE POINT OF DIFY'S KNOWLEDGE STORY HERE
 *
 * Dify ships its own knowledge base: you upload documents, it chunks and
 * embeds them, and they live inside Dify. Doing that would put Verz's SOPs
 * inside a tool the programme explicitly treats as replaceable, and would
 * mean the same document exists twice, diverging quietly.
 *
 * Dify also supports pointing a knowledge base at an *external* retrieval
 * endpoint instead. That is this route. Dify sends the query, we search
 * Supabase, Dify gets ranked passages back and never stores a copy. Swapping
 * Dify out later costs a config change, not a migration of the corpus.
 *
 * THE CONTRACT (Dify sends POST {endpoint}/retrieval)
 *
 *   headers: Authorization: Bearer <api-key>
 *   body:    { knowledge_id, query, retrieval_setting: { top_k, score_threshold },
 *              metadata_condition? }
 *   200:     { records: [{ content, score, title, metadata }] }
 *   error:   { error_code, error_msg }  with 1001 = bad Authorization format,
 *            1002 = auth failed, 2001 = no such knowledge base.
 *
 * `metadata` is always an object, never null — a null there breaks Dify's
 * rendering of the citation.
 *
 * ON THE SCORE
 *
 * Ranking is lexical (Postgres full-text, migration 0022-0024), not vector
 * similarity, because nothing has been embedded yet. ts_rank_cd is normalised
 * into (0, 1), so the shape of the contract is honoured, but the VALUES run
 * far lower than a cosine similarity: a good match is ~0.2-0.6, not ~0.9.
 * Dify's knowledge base must therefore be configured with score_threshold 0
 * (see docs/DIFY_SETUP.md). The threshold is applied here, server-side,
 * because that is what the contract asks the provider to do — so a
 * misconfigured 0.8 will return nothing, loudly, rather than silently
 * returning everything.
 */

/**
 * Knowledge bases this endpoint will serve, keyed by the "External Knowledge
 * ID" typed into Dify. A registry rather than a single constant so adding a
 * second corpus later (ticket resolutions, say) is a line here plus a query,
 * not a redesign — and so an unknown id gets an honest 2001 instead of
 * silently searching the SOPs.
 */
const KNOWLEDGE_BASES: Record<string, { label: string }> = {
  "verz-sops": { label: "Verz SOPs, troubleshooting guides and policies" },
};

const DEFAULT_TOP_K = 5;
const MAX_TOP_K = 50;

interface RetrievalRequest {
  knowledge_id?: string;
  query?: string;
  retrieval_setting?: { top_k?: number; score_threshold?: number };
}

interface KnowledgeRow {
  document_id: string;
  title: string;
  doc_type: string | null;
  source: string | null;
  source_url: string | null;
  tags: string[] | null;
  content: string;
  score: number;
}

function difyError(code: number, message: string, status: number) {
  return NextResponse.json({ error_code: code, error_msg: message }, { status });
}

export async function POST(req: NextRequest) {
  // ---- 1001: the header must be exactly "Bearer <token>" -------------------
  const authHeader = req.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match) {
    return difyError(
      1001,
      "Invalid Authorization header format. Expected 'Bearer <api-key>'.",
      403
    );
  }

  // ---- 1002: and it must be the right token -------------------------------
  // A missing env var denies everything. An unset secret must never be the
  // thing that makes an endpoint public.
  const expected = process.env.DIFY_KNOWLEDGE_API_KEY;
  if (!expected || !(await safeCompare(match[1], expected))) {
    return difyError(1002, "Authorization failed.", 403);
  }

  let body: RetrievalRequest;
  try {
    body = (await req.json()) as RetrievalRequest;
  } catch {
    return difyError(400, "Request body must be JSON.", 400);
  }

  // ---- 2001: unknown knowledge base ---------------------------------------
  const knowledgeId = String(body.knowledge_id ?? "");
  if (!KNOWLEDGE_BASES[knowledgeId]) {
    return difyError(
      2001,
      `The knowledge base '${knowledgeId}' does not exist. Known: ${Object.keys(
        KNOWLEDGE_BASES
      ).join(", ")}.`,
      404
    );
  }

  const query = String(body.query ?? "").trim();
  if (!query) {
    // An empty query is a caller bug, not an empty corpus. Saying "no results"
    // would send Dify away believing Verz has no SOP on the subject.
    return difyError(400, "query is required and must be a non-empty string.", 400);
  }

  const rawTopK = Number(body.retrieval_setting?.top_k);
  const topK = Number.isFinite(rawTopK)
    ? Math.min(Math.max(Math.trunc(rawTopK), 1), MAX_TOP_K)
    : DEFAULT_TOP_K;

  const rawThreshold = Number(body.retrieval_setting?.score_threshold);
  const threshold = Number.isFinite(rawThreshold) ? rawThreshold : 0;

  const supabase = supabaseService();
  const { data, error } = await supabase.rpc("search_knowledge", {
    search_query: query,
    match_count: topK,
  });

  if (error) {
    console.error("[knowledge/retrieval] search failed", error);
    return difyError(500, "Knowledge search failed.", 500);
  }

  const records = ((data ?? []) as KnowledgeRow[])
    .filter((row) => row.score >= threshold)
    .map((row) => ({
      content: row.content,
      score: row.score,
      title: row.title,
      // Always an object. Null-valued keys are dropped rather than sent as
      // nulls — Dify renders these in the citation panel and a null reads as
      // a broken field.
      metadata: Object.fromEntries(
        Object.entries({
          document_id: row.document_id,
          doc_type: row.doc_type,
          source: row.source,
          source_url: row.source_url,
          tags: row.tags?.length ? row.tags.join(", ") : null,
        }).filter(([, v]) => v !== null && v !== undefined)
      ),
    }));

  return NextResponse.json({ records });
}
