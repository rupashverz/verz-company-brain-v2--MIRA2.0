#!/usr/bin/env node
/**
 * Phase G — does the vector arm actually find anything lexical does not?
 *
 *   npm run compare:retrieval
 *
 * The item was built ahead of its trigger, so the honest thing is to measure
 * whether it earns its place rather than to assert that it does. This runs the
 * SAME queries through `search_knowledge()` twice — once with the embedding
 * argument null (exactly the pre-0173 lexical path) and once with it supplied —
 * and reports where they differ.
 *
 * ── THE QUERIES ARE DELIBERATELY NOT THE DOCUMENTS' OWN WORDS ───────────────
 *
 * A query built from words the document contains proves nothing: lexical search
 * finds it, and the comparison shows agreement. Vector retrieval's whole claim
 * is about the case where somebody asks in DIFFERENT words from the ones that
 * were written down — "the site is down" against a document that says
 * "unreachable", "outage", "502".
 *
 * So each case below is a paraphrase, written from what the corpus is ABOUT
 * rather than from its text, plus the shape that matters most: a question whose
 * words appear nowhere in the corpus at all, where lexical returns nothing and
 * only the vector arm can answer.
 */
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";

const env = loadEnvLocal();
const sb = v2Client(env);

const MODEL = "openai/text-embedding-3-small";

async function embed(text) {
  const res = await fetch("https://openrouter.ai/api/v1/embeddings", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${env.OPENROUTER_API_KEY}` },
    body: JSON.stringify({ model: MODEL, input: text }),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`embeddings HTTP ${res.status}`);
  return body.data[0].embedding;
}

async function search(query, embedding) {
  const { data, error } = await sb.rpc("search_knowledge", {
    search_query: query,
    match_count: 3,
    p_employee_id: null,
    ...(embedding ? { p_query_embedding: JSON.stringify(embedding) } : {}),
  });
  if (error) throw new Error(`search_knowledge: ${error.message}`);
  return (data ?? []).map((r) => r.title);
}

const CASES = [
  "a customer is angry and threatening to leave, what do I do",
  "the website will not load for anyone",
  "how much do we charge for keeping a site online each year",
  "someone cannot receive messages in their inbox",
  "what promise have we made about how fast we reply",
  "a colleague needs to take over a conversation midway",
  "checking in with the client once the problem is solved",
  "the certificate warning in the browser",
];

console.log("Phase G — lexical vs hybrid retrieval");
console.log("─".repeat(78));
console.log("Queries are PARAPHRASES, not the documents' own words. See the header.\n");

let lexEmpty = 0;
let rescued = 0;
let differentTop = 0;
let same = 0;
let surfaced = 0;

for (const q of CASES) {
  const lex = await search(q, null);
  const hyb = await search(q, await embed(q));

  const label = q.length > 52 ? q.slice(0, 49) + "..." : q;
  console.log(`  "${label}"`);
  console.log(`     lexical : ${lex.length ? lex.join(" | ") : "(nothing)"}`);
  console.log(`     hybrid  : ${hyb.length ? hyb.join(" | ") : "(nothing)"}`);

  // A TOP-1 COMPARISON UNDERCOUNTS, and the first run of this script proved
  // it: "someone cannot receive messages in their inbox" kept the same first
  // result while hybrid surfaced "Handling Email Related Issues" at rank 2,
  // which lexical missed entirely. That is a recall improvement and the metric
  // scored it as "unchanged". So new documents are counted separately from
  // reordering.
  const newlyFound = hyb.filter((t) => !lex.includes(t));
  if (newlyFound.length) surfaced += newlyFound.length;

  if (lex.length === 0) {
    lexEmpty++;
    if (hyb.length > 0) {
      rescued++;
      console.log(`     -> RESCUED: lexical found nothing, the vector arm did`);
    }
  } else if (lex[0] !== hyb[0]) {
    differentTop++;
    console.log(`     -> reordered: a different document now ranks first`);
  } else if (newlyFound.length === 0) {
    same++;
  }
  if (newlyFound.length) {
    console.log(`     -> surfaced only by the vector arm: ${newlyFound.join(", ")}`);
  }
  console.log("");
}

console.log("─".repeat(78));
console.log(`  ${CASES.length} paraphrased queries`);
console.log(`  ${lexEmpty} found NOTHING lexically, of which the vector arm answered ${rescued}`);
console.log(`  ${differentTop} reordered (both arms had something, hybrid ranks a different document first)`);
console.log(`  ${surfaced} document(s) surfaced ONLY by the vector arm, across all queries`);
console.log(`  ${same} wholly unchanged`);
console.log("");
if (rescued === 0 && differentTop === 0 && surfaced === 0) {
  console.log("  VERDICT: the vector arm changed nothing on this sample. On a 0.12 MB corpus");
  console.log("  that is the expected result and is not a defect — it is the trigger not");
  console.log("  having fired, measured rather than argued.");
} else {
  console.log(`  VERDICT: the vector arm changed the result for ${CASES.length - same} of ${CASES.length} queries ` +
    `(${differentTop} reordered, ${surfaced} document(s) it alone surfaced).`);
}
