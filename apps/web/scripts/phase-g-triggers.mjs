#!/usr/bin/env node
/**
 * Phase G — has anything's trigger fired?
 *
 *   npm run triggers
 *
 * Phase G's rule is "on trigger only, never ahead". Every item in it carries a
 * stated threshold, and until 2026-08-29 **nobody had ever checked a single
 * one** — so "not yet" was an assumption maintained by nobody looking, which is
 * the same state as "overdue and unnoticed". This turns that into a
 * measurement anyone can re-run.
 *
 * ── IT DOES NOT DECIDE. IT REPORTS. ─────────────────────────────────────────
 *
 * A fired trigger is not a mandate to build; it is the moment the question
 * becomes live. 16.G.1's trigger has fired and it is deliberately still held,
 * for a reason recorded in the roadmap. This script exists so that decision is
 * taken knowingly rather than by default.
 *
 * ── THE TRAP THIS SCRIPT EXISTS TO AVOID ────────────────────────────────────
 *
 * The Phase E gate is "50+ clusters or 1,000 questions". `ai_conversations`
 * held 1,809 rows on 2026-08-29 and a naive count would have fired it, starting
 * NINE items. But 1,620 of those were the `api` channel — eval runs and
 * verification calls made while building. Real human questions were 86.
 *
 * That is the same failure the admin Overview shipped with once — "289
 * questions this week from 2 people", where 252 were machine — and the reason
 * this repo wrote down that a dashboard overstating its own success is worse
 * than no dashboard. So every count here that could include machine traffic
 * EXCLUDES it explicitly, and says so in its own output.
 *
 * ── WHAT IT REFUSES TO GUESS ────────────────────────────────────────────────
 *
 * Several triggers are judgements, not measurements — "a department has a
 * genuinely multi-step workflow", "a client contract forbids external
 * processing". Those report UNKNOWN with the reason. Inventing a proxy for them
 * would be worse than leaving them to a person: a number that looks decided is
 * harder to revisit than one that says it cannot be.
 */
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";

const env = (() => {
  try {
    return loadEnvLocal();
  } catch {
    return null;
  }
})();

if (!env?.NEXT_PUBLIC_SUPABASE_URL || !env?.SUPABASE_SERVICE_ROLE_KEY) {
  console.log("Phase G triggers");
  console.log("  SKIPPED — no Supabase service credentials (expected in CI / gate:push).");
  process.exitCode = 0;
} else {
  const sb = v2Client(env);

  /** Every query checks `error`. A null `data` reads as "no rows", which here
   *  would report a fired trigger as unfired — failing in the direction of
   *  never noticing. */
  const count = async (table, build) => {
    const q = build ? build(sb.from(table).select("id", { count: "exact", head: true })) : sb.from(table).select("id", { count: "exact", head: true });
    const { count: n, error } = await q;
    if (error) throw new Error(`${table}: ${error.message}`);
    return n ?? 0;
  };

  const results = [];
  const add = (item, trigger, state, measured, note = "") => results.push({ item, trigger, state, measured, note });

  // ── Phase E's nine gated items ────────────────────────────────────────────
  const convTotal = await count("ai_conversations");
  const convApi = await count("ai_conversations", (q) => q.eq("channel", "api"));
  const humanQuestions = convTotal - convApi;
  const signals = await count("learning_signals");
  add(
    "the nine gated Phase E items",
    "50+ distinct clusters, or 1,000 questions",
    humanQuestions >= 1000 || signals >= 50 ? "FIRED" : "not yet",
    `${humanQuestions} human questions (of ${convTotal} total — ${convApi} were the api channel), ${signals} learning signals`,
    "counts EXCLUDE the api channel: eval runs and verification calls are not adoption"
  );

  // ── pgvector hybrid retrieval ─────────────────────────────────────────────
  const { data: docs, error: docErr } = await sb.from("knowledge_documents").select("content, source");
  if (docErr) throw new Error(`knowledge_documents: ${docErr.message}`);
  const corpusBytes = (docs ?? []).reduce((a, d) => a + Buffer.byteLength(d.content ?? "", "utf8"), 0);
  const corpusMb = corpusBytes / 1024 / 1024;
  add(
    "pgvector hybrid retrieval",
    "corpus exceeds ~5 MB, or lexical search starts missing",
    corpusMb > 5 ? "FIRED" : "not yet",
    `${corpusMb.toFixed(2)} MB across ${(docs ?? []).length} documents`,
    "the 'lexical search starts missing' half is a judgement and is not measured here"
  );

  // ── Docling ───────────────────────────────────────────────────────────────
  // EXCLUDES the seed fixture. The first pass counted any non-wiki source and
  // reported FIRED on one row: `source = "manual"`, the hand-inserted
  // "Cloudflare cache issues" document from day one. A test fixture is not a
  // real document arriving — this is the machine-traffic trap in the header,
  // in a different column, and it fired on the very first run of the script
  // written to prevent it.
  const FIXTURE_SOURCES = new Set(["lark_wiki", "manual"]);
  const nonWiki = (docs ?? []).filter((d) => d.source && !FIXTURE_SOURCES.has(d.source)).length;
  add(
    "Docling document parsing",
    "real documents arrive — proposals, contracts, transcripts",
    nonWiki > 0 ? "FIRED" : "not yet",
    `${nonWiki} document(s) from a source other than the Lark Wiki`,
    "wiki SOPs arrive as text and need no parser; a PDF or transcript would"
  );

  // ── LangBot channel gateway ───────────────────────────────────────────────
  const { data: channels, error: chErr } = await sb.from("channels").select("key, kind");
  if (chErr) throw new Error(`channels: ${chErr.message}`);
  // `mira-api` is a service entrance, not a place a person types. Counting it
  // would fire this on a machine door.
  const humanChannels = (channels ?? []).filter((c) => c.key !== "mira-api");
  add(
    "LangBot channel gateway",
    "channel #3 is commissioned",
    humanChannels.length >= 3 ? "FIRED" : "not yet",
    `${humanChannels.length} human channel(s): ${humanChannels.map((c) => c.key).join(", ")}`,
    "mira-api excluded — a service entrance is not a channel someone talks to"
  );

  // ── Agent capability matrix ───────────────────────────────────────────────
  const { data: tools, error: tErr } = await sb.from("assistant_tools").select("assistant_key, tool_name, enabled");
  if (tErr) throw new Error(`assistant_tools: ${tErr.message}`);
  const byAgent = new Map();
  for (const t of tools ?? []) {
    if (t.enabled === false) continue;
    if (!byAgent.has(t.assistant_key)) byAgent.set(t.assistant_key, new Set());
    byAgent.get(t.assistant_key).add(t.tool_name);
  }
  // "Could plausibly handle the same task" is approximated as "shares a tool",
  // which is the only mechanical reading available. Named as an approximation.
  const toolOwners = new Map();
  for (const [agent, set] of byAgent) for (const tool of set) toolOwners.set(tool, (toolOwners.get(tool) ?? 0) + 1);
  const contested = [...toolOwners.entries()].filter(([, n]) => n >= 3);
  add(
    "16.G.1 agent capability matrix",
    "three or more agents can plausibly handle the same task",
    contested.length > 0 ? "FIRED" : "not yet",
    `${contested.length} tool(s) held by 3+ agents, across ${byAgent.size} agents`,
    "HELD ANYWAY — span detection and fan-out already arbitrate; see 16.G.1"
  );

  // ── 16.B.6 simulation before action ───────────────────────────────────────
  const { data: assistants, error: aErr } = await sb.from("assistants").select("key, can_write");
  if (aErr) throw new Error(`assistants: ${aErr.message}`);
  const writers = (assistants ?? []).filter((a) => a.can_write === true);
  add(
    "16.B.6 simulation before action",
    "the first ACT-tier operation is specified",
    writers.length > 0 ? "FIRED" : "not yet",
    `${writers.length} agent(s) with can_write = true`,
    "the system is read-only by design; nothing writes back to a source system"
  );

  // ── Structured agent-to-agent contracts ───────────────────────────────────
  // A REAL HANDOFF, not a self-call from an eval. The first pass counted every
  // row and reported 504 — all of them caller_key = target_key = "mira",
  // verdict "self_call", with a NULL conversation_id, written by
  // evals/agent-links.mjs. Zero were real. Two independent conditions, because
  // either alone would still let test rows through: the caller and target must
  // DIFFER, and it must belong to an actual conversation.
  const { data: a2a, error: a2aErr } = await sb
    .from("assistant_calls")
    .select("caller_key, target_key, conversation_id")
    .not("conversation_id", "is", null);
  if (a2aErr) throw new Error(`assistant_calls: ${a2aErr.message}`);
  const calls = (a2a ?? []).filter((r) => r.caller_key !== r.target_key).length;
  add(
    "structured agent-to-agent contracts",
    "the task lane has more than two agents handing off",
    calls > 0 ? "FIRED" : "not yet",
    `${calls} real handoff(s) — caller != target, on a real conversation`,
    "assistant_links holds edges, but nothing on a live request path reads them"
  );

  // ── Qdrant ────────────────────────────────────────────────────────────────
  const chunks = await count("knowledge_chunks").catch(() => 0);
  add(
    "Qdrant",
    "pgvector stops performing",
    "not yet",
    `${chunks} embedded chunk(s) — pgvector is not in use, so it cannot be underperforming`
  );

  // ── The ones that are judgements, not measurements ────────────────────────
  for (const [item, trigger, why] of [
    ["Dify for the task lane", "a department has a genuinely multi-step workflow to build", "whether a workflow is 'genuinely multi-step' is a judgement about the work, not a row count"],
    ["16.D.2 MCP server", "the Dify trigger fires, or a second consumer appears", "depends on Dify above, and on an intention nobody has expressed"],
    ["skill registry", "the slow loop produces a repeated pattern worth naming", "'worth naming' is the judgement; the loop has not run enough to offer one"],
    ["event bus", "more than one consumer needs the same event", "no event contract exists to have two consumers of"],
    ["local / self-hosted models", "a client contract forbids external processing", "R46 — unanswered, and only Rupash can answer it"],
    ["A/B testing agent strategies", "two strategies exist for one task", "there is one strategy; a second is a decision, not a measurement"],
    ["goal-driven agents", "outcome data exists to measure a goal against", "no outcome data is collected yet"],
  ]) {
    add(item, trigger, "UNKNOWN", "not mechanically measurable", why);
  }

  // ── Report ────────────────────────────────────────────────────────────────
  const fired = results.filter((r) => r.state === "FIRED");
  const unknown = results.filter((r) => r.state === "UNKNOWN");

  console.log("Phase G — has anything's trigger fired?\n");
  for (const r of results) {
    const mark = r.state === "FIRED" ? "FIRED  " : r.state === "UNKNOWN" ? "unknown" : "not yet";
    console.log(`  ${mark}  ${r.item}`);
    console.log(`           trigger: ${r.trigger}`);
    console.log(`           measured: ${r.measured}`);
    if (r.note) console.log(`           note: ${r.note}`);
    console.log("");
  }

  console.log(`${fired.length} fired · ${results.length - fired.length - unknown.length} not yet · ${unknown.length} not mechanically measurable\n`);

  if (fired.length) {
    console.log("A FIRED TRIGGER IS NOT A MANDATE TO BUILD. It is the moment the question");
    console.log("becomes live rather than deferred. Check the roadmap entry for each before");
    console.log("starting: at least one is fired and deliberately held, with its reason.\n");
  }

  // Exit 0 either way. This reports; it does not gate. A script that fails CI
  // because a threshold was crossed would make the honest response to a fired
  // trigger "raise the threshold", which is the opposite of the point.
  process.exitCode = 0;
}
