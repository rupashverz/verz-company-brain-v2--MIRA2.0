#!/usr/bin/env node
/**
 * WRITE ONE MEASUREMENT AND ITS CANDIDATES — ROADMAP 16.E.6, migration 0124.
 *
 * `synthesis-measure.mjs` re-derives the numbers; this puts one run of them on
 * `synthesis_runs` and its candidate shapes on `synthesis_candidates`, so
 * /admin/synthesis has something to show and a human has something to approve.
 *
 *   npm run synthesis:seed              # measure, then write
 *   npm run synthesis:seed -- --dry-run # measure, print what would be written
 *   npm run synthesis:seed -- --no-carry
 *
 * IT WRITES TO EXACTLY TWO TABLES, BOTH CREATED BY 0124. Nothing here touches
 * `tickets`, `knowledge_documents` or anything else — synthesis has produced no
 * document yet and this script is not the thing that will.
 *
 * ── A RE-MEASURE MUST NOT THROW AWAY A HUMAN'S DECISION ─────────────────────
 *
 * A run is a MEASUREMENT, so each one gets its own row and its own candidates;
 * that is what makes two runs comparable. The cost is that a fresh run would
 * present 144 shapes as `pending` again, including the ones somebody already
 * rejected — and the second time round they get approved out of fatigue.
 *
 * So decisions are CARRIED FORWARD by `shape_key` from the most recent previous
 * run, with the note saying where each came from. Same shape as `active_locked`
 * (0055) keeping the nightly Lark sync off a hand-set person: a scheduled
 * recalculation must not silently undo a human. `--no-carry` is the escape, and
 * it prints how many decisions it is dropping before it does.
 *
 * The carry is by shape key, and a shape key changes when the selector's
 * thresholds change — so `selector_version` is compared first and the carry is
 * refused across versions rather than applied to shapes that mean something
 * else. A decision carried onto a differently-computed shape would be worse
 * than no carry at all.
 */
import { pathToFileURL } from "node:url";
import { v2Client, loadEnvLocal } from "./corpus-measure.mjs";
import { measureSynthesis } from "./synthesis-measure.mjs";
import { DEFAULT_PARAMS } from "../lib/brain/synthesis-select.ts";

const DRY = process.argv.includes("--dry-run");
const NO_CARRY = process.argv.includes("--no-carry");

async function main() {
  const sb = v2Client(loadEnvLocal());
  const m = await measureSynthesis(sb, DEFAULT_PARAMS);

  console.log(
    `\nmeasured ${m.view.corpusRows} corpus rows -> ${m.candidates.length} candidate shapes over ${m.candidateTickets} tickets ` +
      `(${m.sampledFetches} sampled Freshdesk calls)`
  );

  // ---- decisions from the previous run -----------------------------------
  const carried = new Map();
  if (!NO_CARRY) {
    const { data: prev, error: prevError } = await sb
      .from("synthesis_runs")
      .select("id, selector_version, measured_at")
      .order("measured_at", { ascending: false })
      .limit(1);
    // Unchecked, a missing table returns null data here and the carry would
    // silently do nothing while reporting success.
    if (prevError && !/does not exist|could not find the (table|relation)/i.test(prevError.message)) {
      throw new Error(`synthesis_runs: ${prevError.message}`);
    }
    const previous = (prev ?? [])[0];
    if (previous && previous.selector_version !== m.selectorVersion) {
      console.log(
        `  previous run ${previous.id} used selector ${previous.selector_version}, this one is ${m.selectorVersion} — ` +
          `REFUSING to carry decisions across versions, the shape keys do not mean the same thing`
      );
    } else if (previous) {
      const { data: decided, error } = await sb
        .from("synthesis_candidates")
        .select("shape_key, status, decided_by, decided_at, decision_note")
        .eq("run_id", previous.id)
        .neq("status", "pending");
      if (error) throw new Error(`synthesis_candidates: ${error.message}`);
      for (const d of decided ?? []) carried.set(d.shape_key, d);
      console.log(`  carrying ${carried.size} decision(s) forward from run ${previous.id}`);
    }
  } else {
    console.log("  --no-carry: every candidate will be pending again, including ones already rejected");
  }

  const runRow = {
    corpus_rows: m.view.corpusRows,
    knowledge_documents: m.knowledgeDocuments,
    excluded: m.excluded,
    excluded_total: m.excludedTotal,
    kept_rows: m.keptRows,
    unshaped: m.unshaped,
    clusters: m.clusters.length,
    singletons: m.singletons,
    candidates: m.candidates.length,
    candidate_tickets: m.candidateTickets,
    sampled_fetches: m.sampledFetches,
    params: m.params,
    selector_version: m.selectorVersion,
    notes:
      `v_ticket_corpus ${m.view.corpusRows} (item claims ${m.claimed.corpus}); ` +
      `knowledge_documents ${m.knowledgeDocuments} (item claims ${m.claimed.knowledgeDocuments}); ` +
      `${m.withClientId} of ${m.view.corpusRows} rows resolve to a client.`,
  };

  if (DRY) {
    console.log("\n--dry-run, nothing written. The run row would be:");
    console.log(JSON.stringify(runRow, null, 2));
    console.log(`\nand ${m.candidates.length} candidate rows, the largest being:`);
    console.log(JSON.stringify(m.candidates.slice(0, 2), null, 2));
    return;
  }

  const { data: run, error: runError } = await sb.from("synthesis_runs").insert(runRow).select("id").single();
  if (runError) {
    if (/does not exist|could not find the (table|relation)/i.test(runError.message)) {
      console.error("\nsynthesis_runs does not exist. Apply supabase/migrations/0124_ticket_synthesis.sql first.");
      process.exit(2);
    }
    throw new Error(`insert synthesis_runs: ${runError.message}`);
  }

  const rows = m.candidates.map((c) => {
    const prior = carried.get(c.shapeKey);
    return {
      run_id: run.id,
      shape_key: c.shapeKey,
      label: c.label,
      ticket_count: c.ticketCount,
      distinct_clients: c.distinctClients,
      distinct_sender_domains: c.distinctSenderDomains,
      first_seen: c.firstSeen,
      last_seen: c.lastSeen,
      sample_freshdesk_ids: c.sampleFreshdeskIds,
      sample_subjects: c.sampleSubjects,
      status: prior?.status ?? "pending",
      decided_by: prior?.decided_by ?? null,
      decided_at: prior?.decided_at ?? null,
      decision_note: prior ? `${prior.decision_note ?? ""} (carried forward)`.trim() : null,
    };
  });

  // Chunked: the candidate list is small today and this is the shape that stops
  // being true quietly.
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await sb.from("synthesis_candidates").upsert(rows.slice(i, i + 500), { onConflict: "run_id,shape_key" });
    if (error) throw new Error(`upsert synthesis_candidates: ${error.message}`);
  }

  console.log(`\nwrote run ${run.id} and ${rows.length} candidates (${rows.filter((r) => r.status !== "pending").length} already decided).`);
  console.log("Review at /admin/synthesis. Nothing is fetched from Freshdesk and nothing is written to knowledge_documents until a human approves.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
