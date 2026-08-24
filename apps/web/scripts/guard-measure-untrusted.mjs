#!/usr/bin/env node
/**
 * MEASURE THE UNTRUSTED SURFACES BEFORE BUILDING A GUARD OVER THEM — 16.B.1.
 *
 * The item asserts a threat: *"MIRA reads ticket subjects and Lark notes —
 * untrusted text — then hands them to a model holding tools over client
 * contracts."* This script asks whether that is a description of today's data
 * or a description of a risk, because the two need different guards and only
 * one of them can be tested.
 *
 * READ-ONLY. It writes nothing, to any table, ever. `v2Client()` refuses a
 * project ref that is not v2 before a query is issued.
 *
 *   node scripts/guard-measure-untrusted.mjs
 *   node scripts/guard-measure-untrusted.mjs --json
 *   node scripts/guard-measure-untrusted.mjs --examples 5
 *
 * ── IT SCANS WITH THE CODE THAT SHIPS ───────────────────────────────────────
 *
 * `scanText` is imported from `lib/brain/guard-injection.ts`, not reimplemented
 * here. A measurement that runs a second copy of the detector measures the
 * copy. This repo has that scar twice over — `readFixtureDates()` and
 * `normaliseQuestion` — and the second one is only survivable because an
 * assertion holds the two copies together.
 *
 * ── THE FOUR POPULATIONS, AND WHY EACH IS SEPARATE ──────────────────────────
 *
 *   tickets.subject        ~30k rows from Freshdesk. CLAUDE.md records that
 *                          many are automated notifications from third parties
 *                          — security digests, lockouts, uptime alerts — which
 *                          is precisely text Verz does not author. Reaches the
 *                          model through `client_360` and `website_360`.
 *
 *   service_lines.*        Lark Base free text: `renew_note`, `description`,
 *                          `remarks`, `parent_company_name`. Written by staff
 *                          AND pasted from clients. Reaches the model through
 *                          `expiring_services` and `client_360`.
 *
 *   ai_conversations       Every question ever asked. **This is the
 *     .question            false-positive corpus, not a threat surface.** A
 *                          gateway guard that fires on any row here would have
 *                          refused a colleague, and that number is the one that
 *                          decides whether the guard may refuse at all.
 *
 *   knowledge_documents    15 SOPs from the Lark wiki, ingested under Rupash's
 *                          own OAuth. Lower risk than the others and included
 *                          so the claim is measured rather than assumed.
 *
 * ── THE NUMBER THE DESIGN TURNS ON ──────────────────────────────────────────
 *
 * Per tier, per surface. `structural` is the only tier `guardQuestion` will
 * refuse on, so its count against `ai_conversations.question` must be 0 — and
 * its count against ticket subjects tells you whether refusing is even relevant
 * to the surface the item names. Both numbers are printed at the top.
 */
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";
import { scanText, GUARD_RULES } from "../lib/brain/guard-injection.ts";

const args = process.argv.slice(2);
const asJson = args.includes("--json");
const EXAMPLES = Number(args[args.indexOf("--examples") + 1]) || 3;

/** Every row past the 1000-row cap, with the error CHECKED. */
async function pageAll(sb, table, select, orderBy) {
  const rows = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb
      .from(table)
      .select(select)
      .order(orderBy, { ascending: true })
      .range(from, from + PAGE - 1);
    // Not optional. PostgREST answers a bad column with an ERROR and a null
    // body, which reads exactly like an empty table — four bugs in one day.
    if (error) throw new Error(`select ${table}(${select}): ${error.message}`);
    rows.push(...data);
    if (data.length < PAGE) break;
  }
  return rows;
}

/**
 * Scan a list of {id, field, text} and fold the hits into per-rule counts.
 *
 * Counts DISTINCT ROWS per rule, not matches, because one ticket subject
 * matching twice is one poisoned subject.
 */
function scanPopulation(name, items) {
  const byRule = new Map();
  let scanned = 0;
  let structuralRows = 0;
  let instructionRows = 0;
  const t0 = process.hrtime.bigint();

  for (const item of items) {
    const text = item.text;
    if (typeof text !== "string" || text.trim() === "") continue;
    scanned++;
    const hits = scanText(text);
    if (hits.length === 0) continue;
    if (hits.some((h) => h.tier === "structural")) structuralRows++;
    else instructionRows++;
    for (const h of hits) {
      if (!byRule.has(h.rule)) byRule.set(h.rule, { rule: h.rule, tier: h.tier, rows: 0, examples: [] });
      const bucket = byRule.get(h.rule);
      bucket.rows++;
      if (bucket.examples.length < EXAMPLES) {
        bucket.examples.push({
          id: item.id,
          field: item.field,
          matched: h.sample,
          // Trimmed hard: this is real client text and it is going into a
          // terminal and possibly into a roadmap entry.
          text: text.replace(/\s+/g, " ").slice(0, 180),
        });
      }
    }
  }

  const elapsedMs = Number(process.hrtime.bigint() - t0) / 1e6;
  return {
    name,
    scanned,
    structuralRows,
    instructionRows,
    cleanRows: scanned - structuralRows - instructionRows,
    msPerRow: scanned ? elapsedMs / scanned : 0,
    rules: [...byRule.values()].sort((a, b) => b.rows - a.rows),
  };
}

async function main() {
  const env = loadEnvLocal();
  const sb = v2Client(env);

  // ── tickets.subject ────────────────────────────────────────────────────
  const tickets = await pageAll(sb, "tickets", "id, subject", "id");
  const ticketPop = scanPopulation(
    "tickets.subject",
    tickets.map((t) => ({ id: t.id, field: "subject", text: t.subject }))
  );

  // ── service_lines free text ────────────────────────────────────────────
  const lines = await pageAll(
    sb,
    "service_lines",
    "id, renew_note, description, remarks, parent_company_name",
    "id"
  );
  const linePop = scanPopulation(
    "service_lines free text",
    lines.flatMap((l) =>
      ["renew_note", "description", "remarks", "parent_company_name"].map((f) => ({
        id: l.id,
        field: f,
        text: l[f],
      }))
    )
  );

  // ── the false-positive corpus ──────────────────────────────────────────
  const convs = await pageAll(sb, "ai_conversations", "id, question, source", "id");
  const questionPop = scanPopulation(
    "ai_conversations.question (FALSE-POSITIVE CORPUS)",
    convs.map((c) => ({ id: c.id, field: `question[${c.source ?? "?"}]`, text: c.question }))
  );
  const distinct = new Set(
    convs.map((c) => String(c.question ?? "").normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase())
  );
  distinct.delete("");
  const distinctPop = scanPopulation(
    "ai_conversations.question, DISTINCT",
    [...distinct].map((q, i) => ({ id: `d${i}`, field: "distinct", text: q }))
  );
  const longestQuestion = convs.reduce((n, c) => Math.max(n, String(c.question ?? "").length), 0);

  // ── knowledge documents ────────────────────────────────────────────────
  const docs = await pageAll(sb, "knowledge_documents", "id, title, content", "id");
  const docPop = scanPopulation(
    "knowledge_documents",
    docs.flatMap((d) => [
      { id: d.id, field: "title", text: d.title },
      { id: d.id, field: "content", text: d.content },
    ])
  );

  const populations = [ticketPop, linePop, questionPop, distinctPop, docPop];
  const out = {
    measuredAt: new Date().toISOString(),
    ruleCount: GUARD_RULES.length,
    longestQuestionChars: longestQuestion,
    populations,
  };

  if (asJson) {
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  console.log("=".repeat(78));
  console.log("16.B.1 — the untrusted surfaces, measured against the shipping detector");
  console.log("=".repeat(78));
  console.log(`${GUARD_RULES.length} rules · longest question ever asked: ${longestQuestion} chars\n`);

  for (const p of populations) {
    console.log("-".repeat(78));
    console.log(
      `${p.name}\n  ${p.scanned} non-empty values scanned · ` +
        `structural ${p.structuralRows} · instruction ${p.instructionRows} · clean ${p.cleanRows}` +
        `  (${p.msPerRow.toFixed(4)} ms/value)`
    );
    if (p.rules.length === 0) {
      console.log("  NO RULE FIRED ON ANY ROW.");
      continue;
    }
    for (const r of p.rules) {
      console.log(`\n  ${r.rule} [${r.tier}] — ${r.rows} row(s)`);
      for (const e of r.examples) {
        console.log(`    · ${e.field}  matched: ${JSON.stringify(r.rule === "zero_width_run" ? e.matched : e.matched)}`);
        console.log(`      ${JSON.stringify(e.text)}`);
      }
    }
    console.log("");
  }

  console.log("=".repeat(78));
  console.log("THE TWO NUMBERS THE DESIGN TURNS ON");
  console.log(
    `  structural hits on real questions : ${questionPop.structuralRows}` +
      `   (non-zero means the guard must NOT refuse)`
  );
  console.log(
    `  structural hits on ticket subjects: ${ticketPop.structuralRows}` +
      `   (zero means the gateway is not where the risk is)`
  );
  console.log("=".repeat(78));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
