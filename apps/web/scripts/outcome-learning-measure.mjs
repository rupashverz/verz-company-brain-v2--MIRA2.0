#!/usr/bin/env node
/**
 * 16.E.10 — OUTCOME LEARNING, measured against the live database.
 *
 * Answers three questions in order, because the second is meaningless
 * without the first and the third is meaningless without the second:
 *
 *   1. What does `renewal_queue` (0112) actually say happened — the real
 *      kept/not-kept distribution over the 94 closed cycles.
 *   2. Can any of those cycles be tied to a real MIRA conversation at all —
 *      using `lib/brain/outcome-learning.ts`'s four tiers (exact clientId/
 *      websiteId argument, canonical-domain match, floor-guarded name
 *      match), against source='human' conversations by default.
 *   3. IF cycles are linked: does the kept-rate for linked cycles differ from
 *      everyone else's, and is the sample large enough to say so
 *      (`MIN_LINKED_FOR_COMPARISON`, `compareKeptRates`'s own floor).
 *
 * Read-only unless `--write` is passed, in which case confirmed links are
 * upserted into `renewal_outcome_links` (0142) — which may not exist yet in
 * this environment, handled the same way `evals/renewal-queue.mjs` handles a
 * migration that has not been applied: report NOT EXERCISED, do not throw.
 *
 *   node scripts/outcome-learning-measure.mjs             # human-readable
 *   node scripts/outcome-learning-measure.mjs --json       # machine-readable
 *   node scripts/outcome-learning-measure.mjs --write       # + persist links
 *
 * Reuses `corpus-measure.mjs`'s v2 assertion and paginated select rather than
 * copying them — the same discipline `renewal-measure.mjs` already applies.
 */
import { pathToFileURL } from "node:url";
import { loadEnvLocal, v2Client, selectAll } from "./corpus-measure.mjs";
import { linkCycles, compareKeptRates, TIER_ORDER } from "../lib/brain/outcome-learning.ts";
import { OUTCOME_LABEL, OUTCOME_ORDER } from "../lib/brain/renewal-vocabulary.ts";

const RENEWAL_QUEUE_COLUMNS =
  "id, service_line_id, due_on, client_id, client_name_at_open, domain_at_open, status, outcome, kept, opened_at, outcome_recorded_at, source_note";

export async function loadCycles(sb) {
  const rows = await selectAll(sb, "renewal_queue", RENEWAL_QUEUE_COLUMNS, "id");
  // service_lines.website_id is the only piece the queue itself does not
  // carry that outcome-learning.ts's best tier (website_id_exact) needs —
  // one paginated select rather than a per-cycle round trip.
  const lines = await selectAll(sb, "service_lines", "id, website_id", "id");
  const websiteIdByLine = new Map(lines.map((l) => [l.id, l.website_id]));

  return rows.map((r) => ({
    id: r.id,
    serviceLineId: r.service_line_id,
    websiteId: websiteIdByLine.get(r.service_line_id) ?? null,
    dueOn: r.due_on,
    clientId: r.client_id,
    clientNameAtOpen: r.client_name_at_open,
    domainAtOpen: r.domain_at_open,
    status: r.status,
    outcome: r.outcome,
    kept: r.kept,
    openedAt: r.opened_at,
    outcomeRecordedAt: r.outcome_recorded_at,
    sourceNote: r.source_note,
  }));
}

export async function loadConversations(sb) {
  const rows = await selectAll(sb, "ai_conversations", "id, source, created_at", "created_at");
  return rows.map((r) => ({ id: r.id, source: r.source, createdAt: r.created_at }));
}

export async function loadToolCalls(sb) {
  const rows = await selectAll(
    sb,
    "tool_calls",
    "id, conversation_id, tool_name, arguments, created_at",
    "created_at"
  );
  return rows.map((r) => ({
    id: r.id,
    conversationId: r.conversation_id,
    toolName: r.tool_name,
    arguments: r.arguments,
    createdAt: r.created_at,
  }));
}

/** The whole measurement, as data — `main()` below only formats it. */
export async function measure(sb) {
  const cycles = await loadCycles(sb);
  const conversations = await loadConversations(sb);
  const toolCalls = await loadToolCalls(sb);

  const closed = cycles.filter((c) => c.status === "closed");
  const open = cycles.filter((c) => c.status !== "closed");

  const outcomeDistribution = {};
  for (const c of closed) outcomeDistribution[c.outcome] = (outcomeDistribution[c.outcome] ?? 0) + 1;

  const linksHuman = linkCycles(cycles, conversations, toolCalls, { sourceFilter: "human" });
  const linksAll = linkCycles(cycles, conversations, toolCalls, { sourceFilter: "all" });

  const comparisonHuman = compareKeptRates(closed, linksHuman);
  const comparisonAll = compareKeptRates(closed, linksAll);

  const linkedRows = (cycleList, links) =>
    cycleList
      .filter((c) => links.get(c.id)?.best)
      .map((c) => ({ cycle: c, link: links.get(c.id) }));

  return {
    measuredAt: new Date().toISOString(),
    counts: {
      cycles: cycles.length,
      closed: closed.length,
      open: open.length,
      conversations: conversations.length,
      humanConversations: conversations.filter((c) => c.source === "human").length,
      toolCalls: toolCalls.length,
    },
    outcomeDistribution,
    comparisonHuman,
    comparisonAll,
    linkedClosedHuman: linkedRows(closed, linksHuman),
    linkedClosedAll: linkedRows(closed, linksAll),
    openTouchedHuman: linkedRows(open, linksHuman),
    // Carried for --write; not part of the printed report.
    _cycles: cycles,
    _linksHuman: linksHuman,
  };
}

function fmtPct(x) {
  return x == null ? "—" : `${(x * 100).toFixed(1)}%`;
}

function printComparison(label, cmp) {
  console.log(`\n${label}`);
  console.log(`  linked:   ${cmp.linked.kept}/${cmp.linked.total} kept (${fmtPct(cmp.linked.rate)})`);
  console.log(`  unlinked: ${cmp.unlinked.kept}/${cmp.unlinked.total} kept (${fmtPct(cmp.unlinked.rate)})`);
  console.log(`  overall:  ${cmp.overall.kept}/${cmp.overall.total} kept (${fmtPct(cmp.overall.rate)})`);
  if (cmp.verdict === "no_linked_cycles") {
    console.log(`  VERDICT: no_linked_cycles — 0 closed cycles have any matching tool call. No comparison possible.`);
  } else if (cmp.verdict === "sample_too_small") {
    console.log(
      `  VERDICT: sample_too_small — only ${cmp.linked.total} linked cycle(s), below the floor of ${cmp.floorLinked}. ` +
        `One cycle flipping moves the linked rate by ${cmp.flipSensitivityPoints?.toFixed(1)} points, so no percentage is reported as meaningful.`
    );
  } else {
    console.log(
      `  VERDICT: measurable — difference ${cmp.rateDifferencePoints?.toFixed(1)} points, Fisher's exact two-sided p=${cmp.fisherP?.toFixed(4)}`
    );
  }
}

async function writeLinks(sb, cycles, links) {
  const rows = [];
  for (const cycle of cycles) {
    const link = links.get(cycle.id);
    if (!link?.best) continue;
    rows.push({
      renewal_queue_id: cycle.id,
      conversation_id: link.best.conversationId,
      tool_call_id: link.best.toolCallId,
      match_tier: link.best.tier,
      matched_on: link.best.matchedOn,
      conversation_source: "human",
      conversation_created_at: link.best.occurredAt,
      computed_at: new Date().toISOString(),
    });
  }

  if (rows.length === 0) {
    console.log("\n--write: 0 human-linked cycles to persist (nothing to upsert).");
    return;
  }

  const { error } = await sb.from("renewal_outcome_links").upsert(rows, { onConflict: "renewal_queue_id,conversation_id" });
  if (error) {
    if (/does not exist|could not find the (table|relation)/i.test(error.message)) {
      console.log(`\n--write: NOT EXERCISED — renewal_outcome_links does not exist. Migration 0142 is not applied. (${rows.length} row(s) would have been written.)`);
      return;
    }
    throw new Error(`upsert renewal_outcome_links: ${error.message}`);
  }
  console.log(`\n--write: upserted ${rows.length} row(s) into renewal_outcome_links.`);
}

async function main() {
  const env = loadEnvLocal();
  const sb = v2Client(env);
  const m = await measure(sb);

  if (process.argv.includes("--json")) {
    const { _cycles, _linksHuman, ...json } = m;
    console.log(JSON.stringify(json, null, 2));
  } else {
    console.log(`\n16.E.10 outcome learning — measured ${m.measuredAt}`);
    console.log(
      `renewal_queue: ${m.counts.cycles} cycles (${m.counts.closed} closed, ${m.counts.open} open/awaiting/blocked)`
    );
    console.log(`ai_conversations: ${m.counts.conversations} (${m.counts.humanConversations} source=human)`);
    console.log(`tool_calls: ${m.counts.toolCalls}`);

    console.log(`\nCLOSED cycles by outcome (94 = kept + not-kept, no NULLs — status=closed always has one):`);
    for (const o of OUTCOME_ORDER) {
      const n = m.outcomeDistribution[o] ?? 0;
      if (n > 0) console.log(`  ${OUTCOME_LABEL[o].padEnd(24)} ${n}`);
    }

    console.log(`\nMatch tiers, best-first: ${TIER_ORDER.join(" > ")}`);

    printComparison("COMPARISON — source='human' conversations only (the graded population)", m.comparisonHuman);
    printComparison("COMPARISON — every conversation, any source (context only, not the headline)", m.comparisonAll);

    if (m.linkedClosedHuman.length) {
      console.log(`\nCLOSED cycles linked to a real human conversation:`);
      for (const { cycle, link } of m.linkedClosedHuman) {
        console.log(
          `  ${(cycle.clientNameAtOpen ?? "?").padEnd(30)} ${cycle.outcome}  ${link.best.tier}  ${link.best.matchedOn}  conv=${link.best.conversationId} at=${link.best.occurredAt}`
        );
      }
    } else {
      console.log(`\nNo closed cycle links to a real human conversation by any tier (see comparisonAll above for the all-source figure).`);
    }

    console.log(`\nSTILL-OPEN cycles a real human conversation has already touched (context — no outcome yet, not part of the comparison):`);
    if (m.openTouchedHuman.length === 0) {
      console.log("  none");
    } else {
      for (const { cycle, link } of m.openTouchedHuman.slice(0, 20)) {
        console.log(
          `  ${(cycle.clientNameAtOpen ?? "?").padEnd(30)} due ${cycle.dueOn}  ${link.best.tier}  ${link.best.matchedOn}`
        );
      }
      if (m.openTouchedHuman.length > 20) console.log(`  … and ${m.openTouchedHuman.length - 20} more`);
    }
  }

  if (process.argv.includes("--write")) {
    await writeLinks(sb, m._cycles, m._linksHuman);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
