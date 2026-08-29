/**
 * Phase G — turning a question into a vector, for `search_knowledge()`'s
 * vector arm.
 *
 * ── IT NEVER THROWS, AND THAT IS THE WHOLE DESIGN ───────────────────────────
 *
 * Retrieval worked before this existed and must keep working when this fails.
 * `search_knowledge()` takes the embedding as a nullable argument and reproduces
 * its pre-0173 lexical behaviour exactly when it is null, so the correct
 * response to *any* failure here — no key, provider down, a timeout, a
 * malformed body — is to return null and let the caller do a plain lexical
 * search.
 *
 * The alternative, propagating the error, would turn a degraded search into no
 * search at all: an outage at an embeddings provider would stop MIRA answering
 * SOP questions she could have answered from full-text search the whole time.
 *
 * It is logged, though. Silently and permanently degrading to lexical while
 * reporting success is how a capability comes to look present and be absent —
 * which is precisely what `knowledge_chunks` did for fifteen days.
 *
 * ── OPENROUTER, BECAUSE MOONSHOT'S EMBEDDINGS API IS CLOSED ─────────────────
 *
 * Probed live rather than assumed: `api.moonshot.ai/v1/embeddings` answers
 * **403, "The API you are accessing is not open"**, while OpenRouter returns a
 * real 1536-dimension vector. Both are already active providers in
 * `model_providers`, so this adds a new USE of an existing dependency rather
 * than a new vendor — but it does mean SOP text and question text now reach
 * OpenRouter. Recorded as a decision at roadmap 16.G.2.5, not buried here.
 */

/** text-embedding-3-small. Must match `knowledge_chunks.embedding`'s declared width. */
const MODEL = "openai/text-embedding-3-small";
const DIMENSIONS = 1536;

/**
 * A question as a vector, or null when it could not be produced.
 *
 * Null is not an error condition for the caller — it means "search lexically",
 * which is what this system did before Phase G.
 */
export async function embedQuery(text: string): Promise<number[] | null> {
  const input = String(text ?? "").trim();
  if (!input) return null;

  const key = process.env.OPENROUTER_API_KEY;
  if (!key) {
    // Not an error: a deployment may legitimately not carry this key, and the
    // lexical path is complete without it. Logged once per call rather than
    // thrown, and deliberately quiet about the key itself.
    console.warn("[embed] OPENROUTER_API_KEY is not set — knowledge search is lexical only");
    return null;
  }

  try {
    // A short timeout on purpose. This sits IN FRONT of a retrieval that
    // already works; waiting seconds for a better ranking is worse than
    // answering now with the ranking we have. CLAUDE.md's latency section is
    // about a p90 of 38s, and this must not add to it.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4_000);
    let res: Response;
    try {
      res = await fetch("https://openrouter.ai/api/v1/embeddings", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({ model: MODEL, input }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      console.warn(`[embed] embeddings HTTP ${res.status} — falling back to lexical search`);
      return null;
    }
    const body = (await res.json()) as { data?: Array<{ embedding?: unknown }> };
    const vector = body?.data?.[0]?.embedding;

    // WIDTH IS CHECKED, not trusted. A vector of the wrong length is rejected
    // by the column type at query time with an error that names dimensions and
    // not the cause; catching it here means a model swap upstream degrades to
    // lexical search instead of breaking retrieval outright.
    if (!Array.isArray(vector) || vector.length !== DIMENSIONS) {
      console.warn(
        `[embed] expected a ${DIMENSIONS}-dimension vector, got ${Array.isArray(vector) ? vector.length : typeof vector} — falling back to lexical search`
      );
      return null;
    }
    return vector as number[];
  } catch (err) {
    // Includes the abort. Named rather than swallowed.
    console.warn(`[embed] could not embed the query (${(err as Error)?.name ?? "error"}) — falling back to lexical search`);
    return null;
  }
}
