#!/usr/bin/env node
/**
 * MEASURE THE TICKET CORPUS BEFORE SYNTHESISING ANYTHING — ROADMAP 16.E.6.
 *
 * The item is written around two numbers — *"17,950 resolved HUMAN tickets
 * against 16 knowledge documents"* — and one of them has already been wrong
 * twice: it said 30,107 until 16.0.7.4 found that 12,229 of those were
 * automated mail. **Five quoted figures in this repo failed re-measurement in a
 * single week.** So this script re-derives every number 16.E.6 rests on, from
 * the live v2 database, and prints them beside what the item claims.
 *
 * READ-ONLY. It writes nothing. `scripts/synthesis-seed.mjs` is the half that
 * writes, and it takes this script's output rather than re-querying.
 *
 *   npm run synthesis:measure
 *   npm run synthesis:measure -- --json     # what the seeder consumes
 *   npm run synthesis:measure -- --top 40   # more of the candidate list
 *
 * ── IT READS `v_ticket_corpus`, NEVER `tickets` ─────────────────────────────
 *
 * 16.E.6 states that constraint and 0089 explains it: the view is
 * `source_class = 'human' AND resolved_at is not null`, and it exists because
 * "a future 16.E.6 that writes its own `select ... from tickets` will forget".
 * The header block below prints what the view removes — measured against
 * `tickets` directly — so the filter is a fact on screen rather than a promise
 * in a migration comment.
 *
 * ── THE SELECTION RULES ARE NOT IN THIS FILE ────────────────────────────────
 *
 * They are in `lib/brain/synthesis-select.ts`, imported by this script, by the
 * seeder and by the admin screen. Three copies of "what counts as a candidate"
 * is the failure this repo keeps re-learning; one is the fix.
 *
 * ── THE 1000-ROW CAP AND THE SILENT-COLUMN TRAP ─────────────────────────────
 *
 * `selectAll()` paginates and throws on error. A bad column name returns an
 * ERROR and a null `data` from PostgREST, which reads exactly like an empty
 * table — four bugs in one day, per CLAUDE.md.
 */
import { pathToFileURL } from "node:url";
import { v2Client, loadEnvLocal, selectAll } from "./corpus-measure.mjs";
import { selectCandidates, EXCLUSIONS, DEFAULT_PARAMS } from "../lib/brain/synthesis-select.ts";

/** What ROADMAP 16.E.6 says today, so the print can disagree with it out loud. */
const CLAIMED = { corpus: 17950, knowledgeDocuments: 16 };

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : fallback;
}

async function count(sb, table, apply = (q) => q) {
  const { count: n, error } = await apply(sb.from(table).select("*", { count: "exact", head: true }));
  if (error) throw new Error(`count ${table}: ${error.message}`);
  return n;
}

export async function measureSynthesis(sb, params = DEFAULT_PARAMS) {
  // Both halves of what the view filters, measured against `tickets` itself, so
  // the claim in 0089's comment is checked rather than repeated.
  const [ticketsTotal, human, machine, resolved, humanResolved, corpusRows, knowledgeDocuments] = await Promise.all([
    count(sb, "tickets"),
    count(sb, "tickets", (q) => q.eq("source_class", "human")),
    count(sb, "tickets", (q) => q.eq("source_class", "machine")),
    count(sb, "tickets", (q) => q.not("resolved_at", "is", null)),
    count(sb, "tickets", (q) => q.eq("source_class", "human").not("resolved_at", "is", null)),
    count(sb, "v_ticket_corpus"),
    count(sb, "knowledge_documents", (q) => q.is("deleted_at", null)),
  ]);

  const rows = await selectAll(
    sb,
    "v_ticket_corpus",
    "id, freshdesk_ticket_id, client_id, website_id, subject, category, requester_email, created_at, resolved_at",
    "created_at"
  );

  const selection = selectCandidates(rows, params);

  return {
    measuredAt: new Date().toISOString(),
    claimed: CLAIMED,
    view: {
      ticketsTotal,
      human,
      machine,
      resolved,
      humanResolved,
      corpusRows,
      // The view is human AND resolved. These are what each half removes.
      removedAsMachine: ticketsTotal - human,
      removedAsUnresolved: ticketsTotal - resolved,
      /* If these disagree the view is not what 0089 says it is, and everything
         downstream is measuring something else. Checked, not assumed. */
      viewMatchesPredicate: corpusRows === humanResolved,
    },
    knowledgeDocuments,
    dateRange: [rows[0]?.created_at ?? null, rows[rows.length - 1]?.created_at ?? null],
    withClientId: rows.filter((r) => r.client_id).length,
    withCategory: rows.filter((r) => r.category).length,
    ...selection,
  };
}

function main(m) {
  const top = Number(arg("top", "25"));
  const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");
  const line = (k, v) => console.log(`  ${String(k).padEnd(46)} ${v}`);

  console.log(`\nTICKET SYNTHESIS CORPUS — measured ${m.measuredAt}`);

  console.log("\nWHAT `v_ticket_corpus` ACTUALLY FILTERS (0089)");
  line("tickets, all", m.view.ticketsTotal);
  line("  source_class = machine (removed)", `${m.view.machine}  (${pct(m.view.machine, m.view.ticketsTotal)})`);
  line("  resolved_at is null (removed)", m.view.ticketsTotal - m.view.resolved);
  line("v_ticket_corpus = human AND resolved", m.view.corpusRows);
  line("same predicate counted on `tickets`", `${m.view.humanResolved}  ${m.view.viewMatchesPredicate ? "— agrees" : "— DISAGREES, the view is not what 0089 says"}`);

  console.log("\nTHE TWO FIGURES 16.E.6 IS WRITTEN AROUND");
  line("corpus — item says 17,950", `${m.view.corpusRows}  (${m.view.corpusRows === m.claimed.corpus ? "holds" : `${m.view.corpusRows > m.claimed.corpus ? "+" : ""}${m.view.corpusRows - m.claimed.corpus} since 2026-08-21`})`);
  line("knowledge documents — item says 16", `${m.knowledgeDocuments}  (${m.knowledgeDocuments === m.claimed.knowledgeDocuments ? "holds" : "CHANGED"})`);
  line("corpus date range", `${String(m.dateRange[0]).slice(0, 10)} .. ${String(m.dateRange[1]).slice(0, 10)}`);
  line("rows resolved to a client", `${m.withClientId}  (${pct(m.withClientId, m.view.corpusRows)})`);
  line("rows with a category", `${m.withCategory}  (${pct(m.withCategory, m.view.corpusRows)})`);

  console.log("\nWHAT IS IN THE CORPUS THAT IS NOT KNOWLEDGE");
  console.log("  (first matching rule wins, so these partition the corpus)");
  for (const rule of EXCLUSIONS) {
    const n = m.excluded[rule.key] ?? 0;
    if (n) line(`  ${rule.key}`, `${n}  (${pct(n, m.corpusRows)})`);
  }
  line("EXCLUDED", `${m.excludedTotal}  (${pct(m.excludedTotal, m.corpusRows)})`);
  line("REMAIN", m.keptRows);

  console.log("\nWHAT THE REMAINDER LOOKS LIKE AS SHAPES");
  line("shared vocabulary after the DF cutoff", `${m.vocabulary} tokens of ${m.vocabularyBeforeCutoff}`);
  line("distinct shapes", m.clusters.length);
  line("  occurring exactly once", `${m.singletons}  (${pct(m.singletons, m.clusters.length)} of shapes)`);
  line("  no shape at all (no token survived)", m.unshaped);
  // `rejectedBy` is first-match, in threshold order, so these two are counted
  // only over the shapes that already cleared minSize. Said on screen rather
  // than left as a number that reads like a total.
  line("  of those big enough — one party only", m.clusters.filter((c) => c.rejectedBy === "one-party").length);
  line("  of those big enough — one token, too broad", m.clusters.filter((c) => c.rejectedBy === "shape-too-broad").length);

  console.log("\nCANDIDATES");
  line(`n>=${m.params.minSize}, parties>=${m.params.minParties}, tokens>=${m.params.minTokens}`, `${m.candidates.length} shapes over ${m.candidateTickets} tickets`);
  line("Freshdesk bodies a full pass would fetch", `${m.sampledFetches}  (cap ${m.params.sampleCap} per shape)`);
  line("  vs fetching the whole corpus", `${m.view.corpusRows}  — ${(m.view.corpusRows / Math.max(1, m.sampledFetches)).toFixed(1)}x more`);
  line("  at the tenant's 40 requests/minute", `${Math.ceil(m.sampledFetches / 40)} min  vs  ${Math.ceil(m.view.corpusRows / 40)} min`);

  console.log(`\nTOP ${top} CANDIDATES`);
  for (const c of m.candidates.slice(0, top)) {
    console.log(
      `  ${String(c.ticketCount).padStart(4)}  ${String(c.distinctClients).padStart(3)}cl ${String(c.distinctSenderDomains).padStart(3)}dom  ` +
        `${String(c.firstSeen).slice(0, 7)}..${String(c.lastSeen).slice(0, 7)}  ${c.shapeKey.slice(0, 52)}`
    );
    console.log(`         e.g. ${String(c.label).slice(0, 104)}`);
  }

  const broad = m.clusters.filter((c) => c.rejectedBy === "shape-too-broad").slice(0, 5);
  if (broad.length) {
    console.log("\nHELD BACK AS TOO BROAD — the reason a human decides, not a threshold");
    for (const c of broad) console.log(`  ${String(c.ticketCount).padStart(4)}  "${c.shapeKey}"  e.g. ${String(c.label).slice(0, 70)}`);
  }
  console.log("");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const m = await measureSynthesis(v2Client(loadEnvLocal()));
  if (process.argv.includes("--json")) console.log(JSON.stringify(m, null, 2));
  else main(m);
}
