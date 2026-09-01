/**
 * Phase G — chunk and embed the knowledge corpus.
 *
 * THE IMPLEMENTATION, shared by the CLI (`scripts/embed-knowledge.mjs`) and by
 * `sync-lark-wiki.mjs`, which calls it after every wiki sync.
 *
 * ONE IMPLEMENTATION, TWO CALLERS — the rule this repo states about
 * `readFixtureDates()` and enforces in `search_knowledge()`. The sync is what
 * CHANGES a document, so it is the right place to re-embed one; a second copy
 * of the chunking rules living there would drift from this one, and the two
 * would then disagree about what a chunk is.
 *
 * Fills `knowledge_chunks`, which migration 0002 created on day one and which
 * has been empty ever since — 0022 wrote down that it should be filled "when
 * real ingestion lands", ingestion landed on 2026-08-16, and nobody came back.
 *
 * ── OPENROUTER, BECAUSE MOONSHOT'S EMBEDDINGS API IS CLOSED ─────────────────
 *
 * Probed rather than assumed, both providers, live:
 *
 *   moonshot   /v1/embeddings -> 403 {"message":"The API you are accessing is not open"}
 *   openrouter /v1/embeddings -> 200, a real 1536-dimension vector
 *
 * So the reasoner's own provider cannot do this and the second active provider
 * can. Worth stating plainly because it is a NEW EXTERNAL DATA FLOW: the SOP
 * text now leaves for OpenRouter as well as Moonshot. That is the same class of
 * exposure the reasoner already carries for client records, and a smaller one
 * (SOPs are internal procedure, not client commercial data), but it is a
 * decision rather than an implementation detail — 16.G.2.5 records it where
 * Rupash can reverse it.
 *
 * ── IDEMPOTENT ON THE DOCUMENT'S CONTENT HASH ───────────────────────────────
 *
 * Re-running must cost nothing when nothing changed, or it will not be run.
 * Each chunk stores `source_hash`, the SHA-256 of its DOCUMENT's content at
 * embed time; a document whose hash still matches is skipped whole.
 *
 * The hash is of the document, not of the chunk, on purpose: chunk boundaries
 * move when the text around them changes, so a per-chunk hash would report
 * "unchanged" for a chunk that now covers different neighbouring text. The
 * document is the unit that either changed or did not.
 *
 * ── WHY THE WRITE IS DELETE-THEN-INSERT PER DOCUMENT ────────────────────────
 *
 * An edited document usually yields a DIFFERENT NUMBER of chunks. Upserting on
 * (document_id, chunk_index) would leave the tail of a now-shorter document
 * behind — orphan passages, still embedded, still retrievable, describing text
 * that no longer exists. That is rule S7's deletion problem in a new table, so
 * the old chunks go first.
 */
import crypto from "node:crypto";



const MODEL = "openai/text-embedding-3-small";
const DIMENSIONS = 1536;

/**
 * ~1,500 characters with ~200 of overlap, split on blank lines.
 *
 * The size is chosen against what these documents ARE: SOPs written in short
 * headed sections, where a procedure step and its explanation sit together in
 * one or two paragraphs. Much smaller and a step is separated from the
 * condition it applies under; much larger and the specific sentence is averaged
 * away, which is the whole failure mode chunking exists to avoid.
 *
 * The overlap exists so a passage that straddles a boundary is whole in one of
 * the two chunks. Without it the answer to a question can be split across two
 * vectors and retrieved by neither.
 */
function chunkText(text, target = 1500, overlap = 200) {
  const paras = String(text ?? "").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const chunks = [];
  let buf = "";
  for (const p of paras) {
    // A single paragraph longer than the target is split on sentence ends
    // rather than mid-word — a hard character cut can land inside a URL or a
    // price, which then embeds as neither.
    if (p.length > target) {
      if (buf) { chunks.push(buf); buf = ""; }
      const sentences = p.split(/(?<=[.!?])\s+/);
      let s = "";
      for (const sent of sentences) {
        if ((s + " " + sent).trim().length > target && s) { chunks.push(s.trim()); s = sent; }
        else s = (s ? s + " " : "") + sent;
      }
      if (s.trim()) chunks.push(s.trim());
      continue;
    }
    if ((buf + "\n\n" + p).trim().length > target && buf) {
      chunks.push(buf);
      const tail = buf.slice(-overlap);
      buf = (tail + "\n\n" + p).trim();
    } else {
      buf = (buf ? buf + "\n\n" : "") + p;
    }
  }
  if (buf.trim()) chunks.push(buf.trim());
  return chunks;
}

const sha = (s) => crypto.createHash("sha256").update(String(s ?? ""), "utf8").digest("hex");

// `env` is a PARAMETER, not a module-level binding. It was written as a free
// variable in 0173's commit and there is no `env` in this module's scope, so
// every non-dry call threw `ReferenceError: env is not defined` before it sent
// a byte. Nobody saw it: the 16 documents in the corpus were already embedded
// when this landed, `--dry` never reaches this function, and hash change
// detection meant an unchanged corpus never called it either. The first
// document added after 0173 was the first to hit it — three brochures, on
// 2026-09-01.
async function embedBatch(env, inputs) {
  const key = env.OPENROUTER_API_KEY;
  if (!key) throw new Error("OPENROUTER_API_KEY is not set");
  const res = await fetch("https://openrouter.ai/api/v1/embeddings", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({ model: MODEL, input: inputs }),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`embeddings HTTP ${res.status}: ${JSON.stringify(body).slice(0, 200)}`);
  const vectors = (body?.data ?? []).map((d) => d.embedding);
  // A short batch would silently misalign every vector with the wrong chunk —
  // the worst available failure, because it produces a working index of
  // nonsense rather than an error.
  if (vectors.length !== inputs.length) {
    throw new Error(`embeddings returned ${vectors.length} vectors for ${inputs.length} inputs`);
  }
  for (const v of vectors) {
    if (!Array.isArray(v) || v.length !== DIMENSIONS) {
      throw new Error(`expected ${DIMENSIONS}-dimension vectors, got ${Array.isArray(v) ? v.length : typeof v}`);
    }
  }
  return vectors;
}

export async function embedCorpus({ sb, env, all = false, dry = false } = {}) {

  const { data: docs, error: docErr } = await sb
    .from("knowledge_documents")
    .select("id, title, content")
    .is("deleted_at", null);
  if (docErr) throw new Error(`knowledge_documents: ${docErr.message}`);

  const { data: existing, error: exErr } = await sb
    .from("knowledge_chunks")
    .select("document_id, source_hash");
  if (exErr) throw new Error(`knowledge_chunks: ${exErr.message}`);

  const hashByDoc = new Map();
  for (const row of existing ?? []) hashByDoc.set(row.document_id, row.source_hash);

  console.log(`Phase G — embedding the knowledge corpus`);
  console.log(`  model ${MODEL} (${DIMENSIONS}d) via OpenRouter${dry ? "   [DRY RUN — nothing is sent or written]" : ""}`);
  console.log("");

  let embedded = 0;
  let skipped = 0;
  let chunksWritten = 0;

  for (const doc of docs ?? []) {
    const hash = sha(doc.content);
    if (!all && hashByDoc.get(doc.id) === hash) {
      skipped++;
      continue;
    }

    const parts = chunkText(doc.content);
    if (parts.length === 0) {
      console.log(`  --  ${String(doc.title).slice(0, 46).padEnd(48)} empty, nothing to embed`);
      continue;
    }

    // The TITLE is prepended to every chunk. A mid-document passage often names
    // none of the words a person would search by — "escalate to the supervisor"
    // says nothing about which process it belongs to — and the title is the
    // cheapest available context that fixes it.
    const inputs = parts.map((p) => `${doc.title}\n\n${p}`);

    if (dry) {
      console.log(`  ~   ${String(doc.title).slice(0, 46).padEnd(48)} ${String(parts.length).padStart(3)} chunk(s)`);
      chunksWritten += parts.length;
      embedded++;
      continue;
    }

    const vectors = [];
    // Batched, but not in one call: a 33 KB document is ~24 chunks and the
    // request stays well inside limits at 16.
    for (let i = 0; i < inputs.length; i += 16) {
      vectors.push(...(await embedBatch(env, inputs.slice(i, i + 16))));
    }

    // Delete first — see the header. An edited document usually chunks to a
    // different count, and upserting would strand the tail.
    const { error: delErr } = await sb.from("knowledge_chunks").delete().eq("document_id", doc.id);
    if (delErr) throw new Error(`deleting old chunks for ${doc.title}: ${delErr.message}`);

    const rows = parts.map((content, i) => ({
      document_id: doc.id,
      chunk_index: i,
      content,
      embedding: vectors[i],
      source_hash: hash,
    }));
    const { error: insErr } = await sb.from("knowledge_chunks").insert(rows);
    if (insErr) throw new Error(`inserting chunks for ${doc.title}: ${insErr.message}`);

    console.log(`  ok  ${String(doc.title).slice(0, 46).padEnd(48)} ${String(parts.length).padStart(3)} chunk(s)`);
    embedded++;
    chunksWritten += parts.length;
  }

  console.log("");
  console.log(`  ${embedded} document(s) embedded, ${skipped} unchanged and skipped, ${chunksWritten} chunk(s)`);

  if (!dry) {
    const { count, error: cErr } = await sb
      .from("knowledge_chunks")
      .select("id", { count: "exact", head: true })
      .not("embedding", "is", null);
    if (cErr) throw new Error(`verify: ${cErr.message}`);
    console.log(`  ${count} chunk(s) in the table carry an embedding`);
    // Ends on the fact, not on the intent. A run that wrote nothing and reported
    // success is the shape this repo keeps finding.
    if (count === 0) {
      console.error("  NOTHING IS EMBEDDED — the vector arm cannot retrieve anything.");
        return { embedded, skipped, chunksWritten, ok: false };
    }
  }

  return { embedded, skipped, chunksWritten, ok: true };
}
