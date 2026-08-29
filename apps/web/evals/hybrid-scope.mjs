/**
 * Phase G — THE VECTOR ARM MUST NOT SEE WHAT THE LEXICAL ARM CANNOT.
 *
 *   node evals/hybrid-scope.mjs
 *
 * This is the assertion 0173 most needs and the one nothing else makes.
 *
 * `dept-scope.mjs` tests `department_row_visible()` directly, and the retrieval
 * suites test the lexical path. Neither exercises the new arm, so a vector
 * search added WITHOUT the visibility predicate would pass every existing
 * check while retrieving — by meaning, which is precisely the useful case —
 * documents the asker is not cleared to read. It would also look like an
 * improvement, because it returns more.
 *
 * ── IT WRITES A FIXTURE, AND CLEANS IT UP IN A `finally` ────────────────────
 *
 * There is no naturally out-of-scope document to test against: one department
 * exists and all 16 documents are published company-wide. So the case has to be
 * constructed — an unpublished, department-owned document with a real embedded
 * chunk — and then removed.
 *
 * That fixture is written into the LIVE corpus MIRA answers from, so the
 * cleanup is not housekeeping, it is part of the test. This repo has already
 * been bitten once by a fixture being mistaken for real data: Phase G's own
 * trigger monitor reported "a real document has arrived" on the day-one seed
 * row. The title here is unmistakable, the delete runs in a `finally`, and the
 * document count is asserted back to its starting value at the end.
 *
 * LIVE — needs credentials, so it self-skips in CI and gate:push.
 */
import { loadEnvLocal, v2Client } from "../scripts/corpus-measure.mjs";

const env = (() => {
  try {
    return loadEnvLocal();
  } catch {
    return null;
  }
})();

if (!env?.NEXT_PUBLIC_SUPABASE_URL || !env?.SUPABASE_SERVICE_ROLE_KEY || !env?.OPENROUTER_API_KEY) {
  console.log("Phase G — hybrid retrieval scope");
  console.log("  SKIPPED — needs Supabase service credentials and OPENROUTER_API_KEY.");
  process.exit(0);
}

const ref = String(env.NEXT_PUBLIC_SUPABASE_URL).match(/https:\/\/([a-z0-9]+)\.supabase\.co/)?.[1];
if (ref !== "jevlmkmfchxuwpuehmgy") {
  console.error(`REFUSING: not v2 (resolved ${ref ?? "none"})`);
  process.exit(2);
}

const sb = v2Client(env);
let pass = 0;
let fail = 0;
const ok = (name, cond, detail = "") => {
  if (cond) { pass++; console.log(`  PASS  ${name}${detail ? `  — ${detail}` : ""}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? `  — ${detail}` : ""}`); }
};

const FIXTURE_TITLE = "ZZZ EVAL FIXTURE — hybrid scope (delete me)";
// Deliberately distinctive nonsense so a lexical match is unambiguous, paired
// with a plain-English sentence the embedding can actually represent.
const FIXTURE_BODY =
  "The quarterly zorbling procedure for frobnicated widgets. " +
  "When a customer reports that their online shop is completely unreachable, " +
  "the on-call engineer must escalate within fifteen minutes.";

async function embed(text) {
  const res = await fetch("https://openrouter.ai/api/v1/embeddings", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${env.OPENROUTER_API_KEY}` },
    body: JSON.stringify({ model: "openai/text-embedding-3-small", input: text }),
  });
  if (!res.ok) throw new Error(`embeddings HTTP ${res.status}`);
  return (await res.json()).data[0].embedding;
}

const search = async (query, embedding) => {
  const { data, error } = await sb.rpc("search_knowledge", {
    search_query: query,
    match_count: 10,
    p_employee_id: null,
    p_query_embedding: embedding ? JSON.stringify(embedding) : null,
  });
  if (error) throw new Error(`search_knowledge: ${error.message}`);
  return (data ?? []).map((r) => r.title);
};

console.log("Phase G — hybrid retrieval scope");
console.log("─".repeat(78));

const { count: before } = await sb
  .from("knowledge_documents")
  .select("id", { count: "exact", head: true });

let docId = null;
try {
  // Unpublished AND owned by a department: invisible to p_employee_id = null,
  // which `search_knowledge` documents as "nobody", meaning the company-wide
  // corpus and nothing else.
  const { data: created, error: insErr } = await sb
    .from("knowledge_documents")
    .insert({
      title: FIXTURE_TITLE,
      content: FIXTURE_BODY,
      doc_type: "sop",
      source: "eval_fixture",
      department_key: "maintenance",
      shared_at: null,
    })
    .select("id")
    .single();
  if (insErr) throw new Error(`inserting the fixture: ${insErr.message}`);
  docId = created.id;

  const vector = await embed(`${FIXTURE_TITLE}\n\n${FIXTURE_BODY}`);
  const { error: chunkErr } = await sb.from("knowledge_chunks").insert({
    document_id: docId,
    chunk_index: 0,
    content: FIXTURE_BODY,
    embedding: vector,
    source_hash: "eval-fixture",
  });
  if (chunkErr) throw new Error(`inserting the fixture chunk: ${chunkErr.message}`);

  // FIRST, PROVE THE FIXTURE IS FINDABLE AT ALL. Without this the refusals
  // below pass vacuously — a document nothing could retrieve is refused by
  // every arm for the wrong reason. This is CP8, and it is the same trap that
  // made the Lark mention gate look correct while it refused everything.
  const asOwner = await sb.rpc("search_knowledge", {
    search_query: "zorbling frobnicated widgets",
    match_count: 10,
    p_employee_id: null,
    p_query_embedding: null,
  });
  if (asOwner.error) throw new Error(asOwner.error.message);
  const { data: rawChunk } = await sb
    .from("knowledge_chunks")
    .select("id, embedding")
    .eq("document_id", docId)
    .single();
  ok(
    "the fixture really is in the corpus, with a real embedding",
    Boolean(rawChunk?.id) && rawChunk?.embedding != null,
    "so the refusals below cannot pass vacuously"
  );

  // THE TWO THAT MATTER.
  const lexHits = await search("zorbling frobnicated widgets", null);
  ok(
    "LEXICAL: an unpublished department document is absent",
    !lexHits.includes(FIXTURE_TITLE),
    lexHits.length ? lexHits.join(" | ") : "(nothing)"
  );

  // Semantically near the fixture and phrased in NONE of its distinctive words,
  // so only the vector arm could reach it.
  const vecHits = await search("my shop is totally offline, who should be told", await embed("my shop is totally offline, who should be told"));
  ok(
    "VECTOR: the same document is absent from the hybrid path too",
    !vecHits.includes(FIXTURE_TITLE),
    vecHits.length ? vecHits.slice(0, 3).join(" | ") : "(nothing)"
  );

  // And the query that would find it by meaning if scope were ignored.
  const nearest = await search(FIXTURE_BODY.slice(0, 60), await embed(FIXTURE_BODY));
  ok(
    "VECTOR: not even its own text retrieves it",
    !nearest.includes(FIXTURE_TITLE),
    nearest.length ? nearest.slice(0, 3).join(" | ") : "(nothing)"
  );
} finally {
  if (docId) {
    // Chunks cascade with the document (0002's FK), so one delete is enough —
    // asserted below rather than assumed.
    const { error: delErr } = await sb.from("knowledge_documents").delete().eq("id", docId);
    if (delErr) console.error(`  CLEANUP FAILED — remove document ${docId} by hand: ${delErr.message}`);
  }
}

const { count: after } = await sb
  .from("knowledge_documents")
  .select("id", { count: "exact", head: true });
ok("the fixture is gone — the live corpus is exactly as it was", after === before, `${before} before, ${after} after`);

const { count: orphanChunks } = await sb
  .from("knowledge_chunks")
  .select("id", { count: "exact", head: true })
  .eq("source_hash", "eval-fixture");
ok("and its chunk cascaded with it", orphanChunks === 0, `${orphanChunks} fixture chunk(s) left`);

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exitCode = fail === 0 ? 0 : 1;
