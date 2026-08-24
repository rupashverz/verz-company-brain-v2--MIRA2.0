#!/usr/bin/env node
/**
 * "HAS SOMETHING LIKE THIS HAPPENED BEFORE" — ROADMAP 16.E.14, migration 0145.
 *
 * The real, working lookup the roadmap item's own phrase ("checked before
 * similar work is attempted again") requires. Not wired into the live
 * reasoner path — no autonomous procedure store exists yet, that is 16.E.15,
 * explicitly gated on episodes existing, which is a different item again —
 * but proven here against real infrastructure, callable exactly as a future
 * tool or console screen would call it.
 *
 *   node scripts/mistakes-lookup.mjs "does the free tier include SSL renewal"
 *   node scripts/mistakes-lookup.mjs "..." --json
 *   node scripts/mistakes-lookup.mjs "..." --min-similarity 0.2 --limit 10
 *
 * READ-ONLY. Prefers `v_mistake_register` (0145); falls back to fetching
 * `teaching_corrections` and `episodes` directly and joining in JS when the
 * view has not been applied yet — the same fallback `evals/mistakes.mjs`
 * uses, so this script's behaviour does not depend on migration timing any
 * more than it has to.
 */
import { pathToFileURL } from "node:url";
import { loadEnvLocal, v2Client, selectAll } from "./corpus-measure.mjs";
import { findSimilarMistakes, MISTAKE_MIN_SIMILARITY, MISTAKE_LOOKUP_LIMIT } from "../lib/brain/mistakes.ts";

/** Same manual-join fallback shape v_mistake_register's own definition uses — see migration 0145. */
async function fetchMistakeRowsFallback(sb) {
  const corrections = await selectAll(
    sb,
    "teaching_corrections",
    "id, corrected_at, destination, status, correction_text, original_question, original_answer, conversation_id",
    "corrected_at"
  );
  if (corrections.length === 0) return [];
  const convIds = [...new Set(corrections.map((c) => c.conversation_id).filter(Boolean))];
  const episodesByConv = new Map();
  for (let i = 0; i < convIds.length; i += 200) {
    const chunk = convIds.slice(i, i + 200);
    const { data, error } = await sb.from("episodes").select("conversation_id, outcome").in("conversation_id", chunk);
    if (error) throw new Error(`episodes: ${error.message}`);
    for (const e of data ?? []) episodesByConv.set(e.conversation_id, e);
  }
  return corrections.map((c) => ({
    ...c,
    episode_outcome: c.conversation_id ? (episodesByConv.get(c.conversation_id)?.outcome ?? null) : null,
    anchor: !c.conversation_id ? "standalone" : episodesByConv.has(c.conversation_id) ? "traced" : "conversation_without_episode",
  }));
}

async function fetchMistakeRows(sb) {
  const probe = await sb.from("v_mistake_register").select("id", { count: "exact" }).limit(1);
  const viewMissing = !!probe.error && /does not exist|could not find the (table|relation)|schema cache/i.test(probe.error.message ?? "");
  if (probe.error && !viewMissing) throw new Error(`v_mistake_register: ${probe.error.message}`);
  if (viewMissing) {
    return { rows: await fetchMistakeRowsFallback(sb), viaView: false };
  }
  const rows = await selectAll(
    sb,
    "v_mistake_register",
    "id, corrected_at, destination, status, correction_text, original_question, original_answer, conversation_id, episode_outcome, anchor",
    "corrected_at"
  );
  return { rows, viaView: true };
}

async function main() {
  const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const query = args.join(" ").trim();
  const asJson = process.argv.includes("--json");
  const minSimIdx = process.argv.indexOf("--min-similarity");
  const limitIdx = process.argv.indexOf("--limit");
  const minSimilarity = minSimIdx >= 0 ? Number(process.argv[minSimIdx + 1]) : MISTAKE_MIN_SIMILARITY;
  const limit = limitIdx >= 0 ? Number(process.argv[limitIdx + 1]) : MISTAKE_LOOKUP_LIMIT;

  if (!query) {
    console.error('usage: node scripts/mistakes-lookup.mjs "<question or task text>" [--json] [--min-similarity 0.3] [--limit 5]');
    process.exitCode = 1;
    return;
  }

  const env = loadEnvLocal();
  const hasCredentials = Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);
  if (!hasCredentials) {
    console.log("SKIPPED — no Supabase credentials in this environment (expected in CI).");
    return;
  }

  const sb = v2Client(env);
  const { rows, viaView } = await fetchMistakeRows(sb);
  const matches = findSimilarMistakes(query, rows, { minSimilarity, limit });

  if (asJson) {
    console.log(JSON.stringify({ query, viaView, corpusSize: rows.length, minSimilarity, matches }, null, 2));
    return;
  }

  console.log(`\nquery: "${query}"`);
  console.log(`corpus: ${rows.length} mistake register row(s), read ${viaView ? "via v_mistake_register" : "via a manual join (migration 0145 not applied yet)"}`);
  console.log(`floor: similarity >= ${minSimilarity}\n`);

  if (rows.length === 0) {
    console.log("Nothing to check against — teaching_corrections holds 0 rows. This is not a broken lookup;");
    console.log("it is an honest report that nobody has captured a real correction yet. See scripts/mistakes-measure.mjs.");
    return;
  }

  if (matches.length === 0) {
    console.log("No prior mistake scores above the floor. Either genuinely new territory, or the floor is too strict —");
    console.log("try --min-similarity 0.1 to see near-misses.");
    return;
  }

  for (const m of matches) {
    console.log(`  score ${m.score.toFixed(2)}  matched on ${m.matchedOn}  (${m.mistake.anchor ?? "unknown anchor"}, ${m.mistake.destination}/${m.mistake.status})`);
    if (m.mistake.original_question) console.log(`    asked:      ${m.mistake.original_question}`);
    console.log(`    correction: ${m.mistake.correction_text.slice(0, 200)}${m.mistake.correction_text.length > 200 ? "…" : ""}`);
    console.log(`    corrected_at ${m.mistake.corrected_at}, episode_outcome ${m.mistake.episode_outcome ?? "(none)"}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
