#!/usr/bin/env node
/**
 * 16.E.3 — cluster the captured signal and propose candidates.
 *
 *   npm run learn:candidates          # report only, writes nothing
 *   npm run learn:candidates -- --write
 *
 * Reads the failure signals this system already collects, groups them by
 * meaning, and writes a `learning_candidates` row for each group big enough to
 * be a pattern. It exists mainly to close the hazard 0175 named about itself:
 * a table nothing ever writes to reads as a working capability.
 *
 * ── IT PROPOSES. IT NEVER APPLIES. ──────────────────────────────────────────
 *
 * Every row is written with `decision = 'proposed'` and no decider, which
 * 0175's `decided_has_decider` constraint enforces anyway. Nothing here can
 * change a prompt, a routing rule or a document — 16.E.8's closed
 * `target_kind` set means it cannot even record a proposal against a policy.
 *
 * ── DEFAULTS TO REPORTING, BECAUSE THE HONEST ANSWER TODAY IS "NOT ENOUGH" ──
 *
 * Phase E's gate is 50+ clusters or 1,000 questions, and there are 198 real
 * human questions. This will find very few patterns, and **that is the correct
 * output, not a failure of the script.**
 *
 * The temptation a clustering job creates is to lower the threshold until it
 * produces something — at which point it manufactures patterns out of noise and
 * writes them into the one table the system is supposed to trust about itself.
 * `MIN_CLUSTER` is 3 and the script says out loud how many groups it discarded
 * for being smaller. Read a run that proposes nothing as the measurement it is.
 *
 * ── CLUSTERED BY MEANING, USING THE EMBEDDINGS PHASE G ALREADY ADDED ────────
 *
 * Grouping by exact text finds nothing: two people never phrase a question the
 * same way, which is the entire reason a dead end is worth clustering. So this
 * embeds each signal's question and groups by cosine similarity — the same
 * `text-embedding-3-small` through OpenRouter that `embed-lib.mjs` uses, for
 * the same reason (Moonshot's embeddings API answers 403).
 *
 * Single-link agglomeration at a deliberately HIGH threshold (0.82). Loose
 * clustering is what turns "everything about hosting" into one meaningless
 * group; a tight threshold produces fewer, realer clusters and leaves the rest
 * unclustered, which is the honest failure direction here.
 */
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";
import { clusterBySimilarity } from "./cluster-lib.mjs";

const env = loadEnvLocal();

const ref = String(env.NEXT_PUBLIC_SUPABASE_URL ?? "").match(/https:\/\/([a-z0-9]+)\.supabase\.co/)?.[1];
if (ref !== "jevlmkmfchxuwpuehmgy") {
  console.error(`REFUSING: not v2 (resolved project ref: ${ref ?? "none"})`);
  process.exit(2);
}

const WRITE = process.argv.includes("--write");

/** A cluster of two is a coincidence. Three is the smallest thing worth calling a pattern. */
const MIN_CLUSTER = 3;
/** Cosine similarity. High on purpose — see the header. */
const SIMILARITY = 0.82;

const sb = v2Client(env);

async function embedAll(texts) {
  const out = [];
  for (let i = 0; i < texts.length; i += 16) {
    const batch = texts.slice(i, i + 16);
    const res = await fetch("https://openrouter.ai/api/v1/embeddings", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${env.OPENROUTER_API_KEY}` },
      body: JSON.stringify({ model: "openai/text-embedding-3-small", input: batch }),
    });
    if (!res.ok) throw new Error(`embeddings HTTP ${res.status}`);
    const body = await res.json();
    // A short batch would misalign every vector with the wrong question — the
    // worst failure available, because it clusters confidently on nonsense.
    if ((body.data ?? []).length !== batch.length) {
      throw new Error(`embeddings returned ${body.data?.length} vectors for ${batch.length} inputs`);
    }
    out.push(...body.data.map((d) => d.embedding));
  }
  return out;
}



// ── GATHER THE SIGNALS ──────────────────────────────────────────────────────
//
// Only real human turns. Including the `api` channel would cluster this
// project's own eval runs and propose changes based on traffic nobody sent —
// the exact failure 16.G.0 found waiting to happen on the Phase E gate itself.
const signals = [];

const { data: lowConf, error: lcErr } = await sb
  .from("ai_conversations")
  .select("id, question, confidence")
  .neq("channel", "api")
  .not("confidence", "is", null)
  .lt("confidence", 0.5)
  .limit(500);
if (lcErr) throw new Error(`low confidence: ${lcErr.message}`);
for (const r of lowConf ?? []) signals.push({ kind: "low_confidence", id: r.id, question: r.question });

const { data: negative, error: nErr } = await sb
  .from("ai_conversations")
  .select("id, question, rating")
  .neq("channel", "api")
  // -1, not "down": 0051 declares rating as smallint check (rating in (-1, 1)).
  // The first version guessed a string and PostgREST refused it outright, which
  // is the good failure — a wrong COLUMN name would have returned null data and
  // read as "nobody has ever rated anything".
  .eq("rating", -1)
  .limit(500);
if (nErr) throw new Error(`negative feedback: ${nErr.message}`);
for (const r of negative ?? []) signals.push({ kind: "negative_feedback", id: r.id, question: r.question });

console.log("16.E.3 — clustering the captured signal");
console.log("─".repeat(78));
console.log(`  ${signals.length} signal(s): ` +
  `${signals.filter((s) => s.kind === "low_confidence").length} low-confidence, ` +
  `${signals.filter((s) => s.kind === "negative_feedback").length} negative feedback`);
console.log("  (the api channel is excluded — eval runs are not user signal)");

if (signals.length < MIN_CLUSTER) {
  console.log("");
  console.log(`  NOT ENOUGH SIGNAL TO CLUSTER (need at least ${MIN_CLUSTER}).`);
  console.log("  That is the measurement, not a failure. Phase E's gate is 50+ clusters or");
  console.log("  1,000 questions; lowering the threshold to produce output here would");
  console.log("  manufacture patterns out of noise and write them into the one table this");
  console.log("  system is meant to trust about itself.");
  process.exit(0);
}

// ── CLUSTER ─────────────────────────────────────────────────────────────────
const vectors = await embedAll(signals.map((s) => s.question ?? ""));

// The grouping itself lives in `cluster-lib.mjs` so it can be tested without a
// database or an embeddings call. With 0 signals today this path does not run
// at all, and an untested branch that only executes once there is real signal
// is the worst one to leave unproven.
const { groups, clusters, discarded } = clusterBySimilarity(vectors, SIMILARITY, MIN_CLUSTER);

console.log("");
console.log(`  ${groups.size} group(s) formed at similarity >= ${SIMILARITY}`);
console.log(`  ${clusters.length} are large enough to be a pattern (>= ${MIN_CLUSTER})`);
// SAID OUT LOUD. A script that silently drops most of its input reads as
// having found little, when it may have found plenty and thrown it away.
console.log(`  ${discarded.length} discarded as too small — ${discarded.reduce((a, g) => a + g.length, 0)} signal(s)`);

if (clusters.length === 0) {
  console.log("");
  console.log("  NO CLUSTER REACHED THE MINIMUM. Nothing is proposed, which is the correct");
  console.log("  outcome on this much signal rather than a bug to tune away.");
  process.exit(0);
}

// ── PROPOSE ─────────────────────────────────────────────────────────────────
console.log("");
for (const g of clusters) {
  const members = g.map((i) => signals[i]);
  const kinds = [...new Set(members.map((m) => m.kind))];
  // The cluster key is stable across runs for the same content, so re-running
  // updates the picture rather than accumulating duplicates of it.
  const clusterKey = `sig:${[...members.map((m) => m.id)].sort()[0]}`;

  console.log(`  cluster ${clusterKey}  ${members.length} signal(s)  [${kinds.join(", ")}]`);
  for (const m of members.slice(0, 3)) console.log(`      ${String(m.question).slice(0, 66)}`);

  if (!WRITE) continue;

  // `knowledge_document` as the target: a cluster of questions the system
  // answered badly is, most often, a gap in what it knows rather than a fault
  // in how it reasons. Proposing a PROMPT change from a failure cluster is how
  // a system talks itself into a personality change over a missing document.
  const { error } = await sb.from("learning_candidates").insert({
    signal_kind: kinds.length === 1 ? kinds[0] : "repeated_question",
    signal_refs: members.map((m) => m.id),
    cluster_key: clusterKey,
    cluster_size: members.length,
    target_kind: "knowledge_document",
    proposed_change: {
      summary: `${members.length} questions the system answered with little or no evidence`,
      examples: members.slice(0, 5).map((m) => m.question),
    },
    rationale:
      `Clustered at cosine >= ${SIMILARITY} from ${kinds.join(" and ")} signals. ` +
      `Proposed, never applied: a person decides whether this is a missing document, ` +
      `a retrieval gap, or a question this system should decline to answer.`,
    decision: "proposed",
  });
  if (error) throw new Error(`inserting candidate: ${error.message}`);
}

console.log("");
if (WRITE) {
  const { count, error } = await sb
    .from("learning_candidates")
    .select("id", { count: "exact", head: true });
  if (error) throw new Error(`verify: ${error.message}`);
  console.log(`  ${clusters.length} candidate(s) written. learning_candidates now holds ${count} row(s).`);
  console.log("  All PROPOSED. Nothing is applied, and nothing here can touch a policy.");
} else {
  console.log(`  Report only — nothing written. Re-run with --write to record ${clusters.length} candidate(s).`);
}
