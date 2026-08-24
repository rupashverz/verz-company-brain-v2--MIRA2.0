#!/usr/bin/env node
/**
 * THE MISTAKE REGISTER'S REAL CURRENT STATE — ROADMAP 16.E.14, migration 0145.
 *
 *   node scripts/mistakes-measure.mjs         # human-readable
 *   node scripts/mistakes-measure.mjs --json  # machine-readable
 *
 * READ-ONLY. Reports what actually exists rather than what the design
 * intends: `teaching_corrections` (0141) — the table that IS the mistake
 * register, per migration 0145's investigation — `episodes`' correction
 * socket (0140), and `v_mistake_register` (0145) if it has been applied yet.
 *
 * CREDENTIAL-FREE SAFE, per the pattern this session's own fix (commit
 * 0760fc7) established: check for NEXT_PUBLIC_SUPABASE_URL /
 * SUPABASE_SERVICE_ROLE_KEY BEFORE calling v2Client(), which throws
 * uncaught otherwise. Not wired into `npm run gate` (measure scripts never
 * are — episodes-measure.mjs and teaching-measure.mjs are developer-invoked
 * design tools, not a repeated CI check), but graceful regardless, because a
 * script that crashes on a fresh clone with no .env.local is a bad first
 * impression before it is anything else.
 */
import { pathToFileURL } from "node:url";
import { loadEnvLocal, v2Client, selectAll } from "./corpus-measure.mjs";

export async function measureMistakeRegister(sb) {
  const corrections = await selectAll(
    sb,
    "teaching_corrections",
    "id, destination, status, corrected_at, conversation_id, corrected_by_employee_id, corrected_by_hint",
    "corrected_at"
  );

  const byDestination = {};
  for (const c of corrections) byDestination[c.destination] = (byDestination[c.destination] ?? 0) + 1;
  const byStatus = {};
  for (const c of corrections) byStatus[c.status] = (byStatus[c.status] ?? 0) + 1;
  const standalone = corrections.filter((c) => !c.conversation_id).length;
  const anchored = corrections.length - standalone;

  const episodes = await selectAll(sb, "episodes", "id, conversation_id, outcome, correction_source, correction_ref, corrected_at", "occurred_at");
  const episodesCorrected = episodes.filter((e) => e.correction_source !== null).length;
  const byOutcome = {};
  for (const e of episodes) byOutcome[e.outcome] = (byOutcome[e.outcome] ?? 0) + 1;

  const viewProbe = await sb.from("v_mistake_register").select("id", { count: "exact" }).limit(1);
  const viewMissing = !!viewProbe.error && /does not exist|could not find the (table|relation)|schema cache/i.test(viewProbe.error.message ?? "");
  let viewRows = null;
  let byAnchor = null;
  if (!viewMissing) {
    if (viewProbe.error) throw new Error(`v_mistake_register: ${viewProbe.error.message}`);
    const rows = await selectAll(sb, "v_mistake_register", "id, anchor, episode_outcome", "corrected_at");
    viewRows = rows.length;
    byAnchor = {};
    for (const r of rows) byAnchor[r.anchor] = (byAnchor[r.anchor] ?? 0) + 1;
  }

  return {
    measuredAt: new Date().toISOString(),
    teachingCorrections: {
      total: corrections.length,
      byDestination,
      byStatus,
      standalone,
      anchored,
    },
    episodes: {
      total: episodes.length,
      byOutcome,
      correctionSocketPopulated: episodesCorrected,
    },
    view: {
      applied: !viewMissing,
      rows: viewRows,
      byAnchor,
    },
  };
}

async function main() {
  const env = loadEnvLocal();
  const hasCredentials = Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);
  if (!hasCredentials) {
    if (process.argv.includes("--json")) {
      console.log(JSON.stringify({ skipped: true, reason: "no Supabase credentials in this environment" }, null, 2));
    } else {
      console.log("\nSKIPPED — no Supabase credentials in this environment (expected in CI).");
      console.log("This script has no offline mode — every section reads live rows.\n");
    }
    return;
  }

  const sb = v2Client(env);
  const m = await measureMistakeRegister(sb);

  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(m, null, 2));
    return;
  }

  const line = (k, v) => console.log(`  ${String(k).padEnd(38)} ${v}`);
  console.log(`\nmistake register measurement, ${m.measuredAt}\n`);

  console.log("teaching_corrections (0141) — the mistake register itself, 16.E.14's own finding: every row IS one, by construction");
  line("total rows", m.teachingCorrections.total);
  for (const [k, v] of Object.entries(m.teachingCorrections.byDestination)) line(`  destination = ${k}`, v);
  for (const [k, v] of Object.entries(m.teachingCorrections.byStatus)) line(`  status = ${k}`, v);
  line("standalone (no conversation_id)", m.teachingCorrections.standalone);
  line("anchored to a conversation", m.teachingCorrections.anchored);
  if (m.teachingCorrections.total === 0) {
    console.log("  0 rows — honest, not a bug. Nobody has captured a real correction through /api/admin/teaching yet.");
  }
  console.log("");

  console.log("episodes (0140) — the correction socket 16.E.14 closed the wiring on");
  line("total episodes", m.episodes.total);
  for (const [k, v] of Object.entries(m.episodes.byOutcome)) line(`  outcome = ${k}`, v);
  line("correction_source populated", m.episodes.correctionSocketPopulated);
  if (m.episodes.correctionSocketPopulated === 0) {
    console.log(
      "  0 populated — consistent with 0 teaching_corrections rows above. The wiring (lib/brain/mistakes.ts's"
    );
    console.log("  linkCorrectionToEpisode, called from captureCorrection()) is proven in evals/mistakes.mjs; nothing has called it for real yet.");
  }
  console.log("");

  console.log("v_mistake_register (0145)");
  if (!m.view.applied) {
    console.log("  NOT APPLIED — migration 0145 has not been pushed to this database yet.");
  } else {
    line("rows", m.view.rows);
    for (const [k, v] of Object.entries(m.view.byAnchor ?? {})) line(`  anchor = ${k}`, v);
    if (m.view.rows === 0) console.log("  0 rows — matches teaching_corrections being empty. An empty view cannot corroborate anything (CP8).");
  }
  console.log("");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
