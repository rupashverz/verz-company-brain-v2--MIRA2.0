/**
 * 16.E.3 — the grouping, separated from the job that uses it.
 *
 * Extracted so it can be tested with no database and no embeddings call.
 * `learn-candidates.mjs` finds 0 signals today, which means the clustering
 * branch **does not execute at all** on a real run — and an untested branch
 * that only starts running once there is genuine signal is the worst one to
 * leave unproven, because by then it is deciding what the system believes about
 * itself.
 */

/**
 * Cosine similarity.
 *
 * Both vectors come from the same model and are unit-normalised, so the dot
 * product IS the cosine — dividing by the norms again is arithmetic that cannot
 * change the answer. Guarded on length anyway: comparing vectors of different
 * widths silently produces a number rather than an error, and that number would
 * look like a similarity.
 */
export function cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
    throw new Error(`cosine: vectors must be the same length (${a?.length} vs ${b?.length})`);
  }
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

/**
 * Single-link agglomeration over a similarity threshold.
 *
 * Single-link — "join if ANY member is close enough" — is the loosest of the
 * agglomerative rules and it CHAINS: A near B, B near C joins A to C even when
 * A and C are unrelated. That is a real weakness and the reason the threshold
 * is high (0.82) rather than the rule being complete-link. At a tight
 * threshold, chaining is what correctly merges three phrasings of one question;
 * at a loose one it is what collapses the whole corpus into a single group.
 *
 * If clusters ever start looking too broad, RAISE THE THRESHOLD before changing
 * the linkage — the failure is almost always the threshold.
 *
 * Union-find, O(n^2) comparisons. n is the number of failure signals, which is
 * in the hundreds at most; an index would cost more to build than the scan.
 */
export function clusterBySimilarity(vectors, threshold, minSize) {
  const n = vectors.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (cosine(vectors[i], vectors[j]) >= threshold) union(i, j);
    }
  }

  const byRoot = new Map();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    if (!byRoot.has(root)) byRoot.set(root, []);
    byRoot.get(root).push(i);
  }

  const groups = [...byRoot.values()];
  return {
    groups,
    clusters: groups.filter((g) => g.length >= minSize),
    // Returned rather than discarded silently. A job that drops most of its
    // input without saying so reads as having found little, when it may have
    // found plenty and thrown it away.
    discarded: groups.filter((g) => g.length < minSize),
  };
}
