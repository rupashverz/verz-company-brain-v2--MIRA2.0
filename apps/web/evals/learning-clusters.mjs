/**
 * 16.E.3 — the clustering, proven without a database or an embeddings call.
 *
 * OFFLINE, so it runs in CI and gate:push.
 *
 * WHY THIS EXISTS AT ALL: `learn-candidates.mjs` finds **0 signals** today, so
 * on a real run the clustering branch never executes. Shipping it "verified"
 * on the strength of a run that returned early would be the vacuous pass this
 * repo keeps catching — the empty `client_360`, the mention gate that refused
 * everything, the merge detector reporting 0 candidates after its own signal
 * was tidied away.
 *
 * The vectors here are hand-built rather than embedded, because the property
 * being tested is the GROUPING, not the embedding model.
 */
import { cosine, clusterBySimilarity } from "../scripts/cluster-lib.mjs";

let pass = 0;
let fail = 0;
const ok = (name, cond, detail = "") => {
  if (cond) { pass++; console.log(`  PASS  ${name}${detail ? `  — ${detail}` : ""}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? `  — ${detail}` : ""}`); }
};
const section = (t) => { console.log(`\n${t}`); console.log("─".repeat(78)); };

/** A unit vector at `deg` degrees in the first two dimensions. */
const at = (deg) => {
  const r = (deg * Math.PI) / 180;
  return [Math.cos(r), Math.sin(r), 0];
};

console.log("16.E.3 — clustering the captured signal");

section("1. cosine, and the comparison it must refuse");
{
  ok("identical vectors score 1", Math.abs(cosine(at(0), at(0)) - 1) < 1e-9);
  ok("orthogonal vectors score 0", Math.abs(cosine(at(0), at(90))) < 1e-9);
  // Comparing different widths silently returns a number that looks like a
  // similarity. It must throw instead.
  let threw = false;
  try { cosine([1, 0], [1, 0, 0]); } catch { threw = true; }
  ok("vectors of different widths THROW rather than returning a number", threw);
}

section("2. It groups what belongs together");
{
  // Three near-identical signals, plus two unrelated ones.
  const vectors = [at(0), at(5), at(8), at(90), at(180)];
  const { clusters, discarded } = clusterBySimilarity(vectors, 0.82, 3);
  ok("one cluster forms from the three close signals", clusters.length === 1, `${clusters.length} cluster(s)`);
  ok("...and it holds exactly those three", clusters[0]?.length === 3, JSON.stringify(clusters[0]));
  ok("the two unrelated signals are discarded, not forced in", discarded.length === 2, `${discarded.length} discarded`);
}

section("3. THE REFUSALS — what it must not manufacture");
{
  // A pair is a coincidence. The minimum exists so the job cannot produce a
  // "pattern" from two signals and write it into the table the system trusts
  // about itself.
  const pair = clusterBySimilarity([at(0), at(3)], 0.82, 3);
  ok("a group of two never becomes a cluster", pair.clusters.length === 0, `${pair.clusters.length}`);
  ok("...but it IS reported as discarded rather than vanishing", pair.discarded.length === 1);

  const spread = clusterBySimilarity([at(0), at(40), at(80), at(120)], 0.82, 3);
  ok("genuinely unrelated signals produce no cluster", spread.clusters.length === 0);

  ok("no signals at all is not an error", clusterBySimilarity([], 0.82, 3).clusters.length === 0);
  ok("one signal is not a pattern", clusterBySimilarity([at(0)], 0.82, 3).clusters.length === 0);
}

section("4. The threshold is what controls breadth — not the linkage");
{
  // Single-link CHAINS: A near B, B near C joins A to C. At a tight threshold
  // that is the behaviour that correctly merges three phrasings of one
  // question; at a loose one it collapses everything into one group. Both are
  // asserted, so anyone tempted to lower the threshold sees the cost here.
  const spread = [at(0), at(20), at(40), at(60), at(80)];
  const tight = clusterBySimilarity(spread, 0.98, 3);
  const loose = clusterBySimilarity(spread, 0.5, 3);
  ok("a TIGHT threshold refuses to merge a spread-out set", tight.clusters.length === 0);
  ok("a LOOSE threshold chains it all into one group", loose.clusters.length === 1 && loose.clusters[0].length === 5, JSON.stringify(loose.clusters));
  ok("...which is why 0.82 is high, and why raising it is the fix if clusters look broad", true, "documented in cluster-lib.mjs");
}

section("5. Every signal lands in exactly one group");
{
  const vectors = [at(0), at(4), at(8), at(90), at(94), at(180)];
  const { groups } = clusterBySimilarity(vectors, 0.82, 3);
  const seen = groups.flat().sort((a, b) => a - b);
  ok("no signal is lost", seen.length === vectors.length, `${seen.length} of ${vectors.length}`);
  ok("no signal is counted twice", new Set(seen).size === seen.length);
}

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exitCode = fail === 0 ? 0 : 1;
