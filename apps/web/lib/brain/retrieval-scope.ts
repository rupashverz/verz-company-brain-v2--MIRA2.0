import type { SupabaseClient } from "@supabase/supabase-js";
import { embedQuery } from "./embed.ts";

/**
 * 16.B.10 — the ONE place a caller turns "who is asking" into a retrieval call.
 *
 * ── WHY THIS FILE EXISTS AT ALL ─────────────────────────────────────────────
 *
 * The enforcement is NOT here. It is in `search_knowledge()` (migration 0126),
 * inside the database, where a caller cannot forget it: the function resolves
 * the asker's departments itself and returns only rows `department_row_visible()`
 * allows. A caller that omits the identity gets the published corpus and
 * nothing else — narrower, never wider.
 *
 * What is here is the WIDENING half, and the reason it is a module rather than
 * three hand-written `supabase.rpc(...)` payloads is that there are three
 * callers and PostgREST resolves by ARGUMENT NAME:
 *
 *   lib/brain/tools.ts                    MIRA's `knowledge_search` tool
 *   app/api/knowledge/retrieval/route.ts  Dify's External Knowledge API
 *   app/api/admin/knowledge/route.ts      the console's test box
 *
 * A typo in one of those keys does not throw — PostgREST answers `PGRST202
 * Could not find the function`, which reads exactly like "the migration was
 * never applied". Three copies of a payload is three chances at that, and it is
 * the same argument 0022 makes for there being one ranking function in the
 * first place: two callers ranking one corpus differently is how one question
 * starts getting two answers depending on which door it came in through.
 *
 * ── `employeeId` IS REQUIRED, AND THAT IS THE POINT ─────────────────────────
 *
 * `string | null`, with no default. Every call site has to state its answer,
 * because "we forgot" and "there is genuinely no asker" are different facts
 * that an optional parameter renders identical. It is the same call 0123 makes
 * about `connections.scope` — NOT NULL with no default, so a source cannot be
 * registered without declaring its class.
 *
 *   MIRA           the asker's employee id. They see what their departments own.
 *   admin console  the signed-in administrator's id, so the test box tests what
 *                  a person would actually get rather than a floor nobody sees.
 *   Dify           null, deliberately: that endpoint is authenticated by a
 *                  shared API key and carries no person at all. Published
 *                  documents only, which is the correct answer and not a gap.
 *
 * ── AND NO "TRUSTED CALLER SEES EVERYTHING" ESCAPE ──────────────────────────
 *
 * There is no flag here that widens the scope for a service caller, and there
 * must not be one. `resolveIdentity()` once exempted any request carrying a
 * valid service token; the Lark webhook is trusted infrastructure and carries
 * one, so every Lark question skipped the whitelist entirely while the flag
 * looked switched on. A service token attests where a request came from, not
 * that it is on nobody's behalf. All three callers hold the service role.
 */

/** The RPC name, in one place. */
export const KNOWLEDGE_RETRIEVAL_FUNCTION = "search_knowledge";

/** 0024 clamps to 1..50 server-side; this is only the default. */
export const DEFAULT_MATCH_COUNT = 5;

export interface KnowledgeHit {
  document_id: string;
  title: string;
  doc_type: string | null;
  source: string | null;
  source_url: string | null;
  tags: string[] | null;
  content: string;
  score: number;
}

export interface ScopedRetrievalOptions {
  /** Free text. Punctuation, quotes and `-exclusions` are all safe (0023/0024). */
  query: string;
  /** Clamped to 1..50 by the function itself. */
  matchCount?: number;
  /**
   * The person this search is FOR — never a department list, because a caller
   * may not assert the membership it is being checked for. `null` means there
   * is no asker, and yields only documents published company-wide.
   */
  employeeId: string | null;
  /**
   * Phase G. Omit and the wrapper embeds the query itself; pass an explicit
   * null to force the pre-0173 lexical path, which is what the comparison
   * harness does to measure one arm against the other.
   */
  queryEmbedding?: number[] | null;
}

export interface ScopedRetrievalResult {
  hits: KnowledgeHit[];
  /** Null on success. A message, not a thrown error: every caller reports differently. */
  error: string | null;
}

/**
 * The RPC payload, exported so a test can assert the key names without going
 * through a database. `p_employee_id` is sent even when null — PostgREST would
 * default it to the same value, and sending it makes "this caller decided" and
 * "this caller forgot" distinguishable in a query log.
 */
export function retrievalRpcArgs(options: ScopedRetrievalOptions): Record<string, unknown> {
  return {
    search_query: options.query,
    match_count: options.matchCount ?? DEFAULT_MATCH_COUNT,
    p_employee_id: options.employeeId,
    // Phase G. Sent even when null, for the same reason p_employee_id is:
    // "this caller had no embedding" and "this caller never tried" are
    // different facts, and only one of them is a bug.
    p_query_embedding: options.queryEmbedding ? JSON.stringify(options.queryEmbedding) : null,
  };
}

/**
 * Ranked, scope-filtered retrieval over the SOP corpus.
 *
 * An empty query returns no hits without a round trip: 0022 makes an empty
 * tsquery match nothing rather than everything, and asking anyway would spend a
 * trip to be told so.
 */
export async function searchKnowledgeScoped(
  supabase: SupabaseClient,
  options: ScopedRetrievalOptions
): Promise<ScopedRetrievalResult> {
  const query = (options.query ?? "").trim();
  if (!query) return { hits: [], error: null };

  // PHASE G — THE EMBEDDING IS TAKEN HERE, NOT AT THE CALL SITES.
  //
  // Every caller reaches the corpus through this one function, so embedding
  // here is what stops MIRA’s knowledge_search, Dify’s retrieval endpoint and
  // the console test box from ranking the same corpus differently — the
  // failure CLAUDE.md names as this repo’s most repeated, and the same reason
  // 0126 refused a second scoped function beside the first.
  //
  // `embedQuery` never throws and returns null on any failure, so the worst
  // case is the lexical search this function already performed.
  const queryEmbedding = options.queryEmbedding ?? (await embedQuery(query));

  const { data, error } = await supabase.rpc(
    KNOWLEDGE_RETRIEVAL_FUNCTION,
    retrievalRpcArgs({ ...options, query, queryEmbedding })
  );

  // Not optional. PostgREST returns an ERROR and a null `data` for a bad
  // argument name, and an unchecked error reads exactly like an empty corpus —
  // the failure CLAUDE.md records costing four bugs in one day.
  if (error) return { hits: [], error: error.message };

  return { hits: (data ?? []) as KnowledgeHit[], error: null };
}
