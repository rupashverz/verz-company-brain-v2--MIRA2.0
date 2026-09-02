/**
 * Roadmap 6.14.5 / 6.14.6 — re-measure the cache, and put a NUMBER on the
 * cost overstatement instead of the word "slightly".
 *
 * ── WHY MEASURING BEATS RE-ARGUING ────────────────────────────────────────
 *
 * Both rows are claims about live behaviour that were true when written:
 *
 *   6.14.5  "K2.6's cached rate is unpublished, so its cached tokens still
 *            bill at full rate — its costs remain slightly overstated"
 *   6.14.6  "Cache hit rate is ~53%, close to the ceiling for this workload"
 *
 * Neither has been checked since, and 16.A.8 has already measured the same
 * number three ways and got 38.7%, 53% and 92.8% depending on which
 * population it drew from — cold vs warm, and across a cache line that FORKS
 * on the tool list (staff are offered 8 tools, admins 9). A ratio needs both
 * sides drawn from the same population, which is the error this file records
 * three times, so this reports the split rather than one headline.
 *
 * ── AND IT PRICES THE OVERSTATEMENT BOTH WAYS ────────────────────────────
 *
 * "Slightly overstated" is not a figure anybody can act on. For every model
 * with NO `cached_input_cost_per_mtok`, this recomputes the ledger at the
 * cached rate its vendor charges elsewhere and reports the difference — so
 * the question becomes "is this worth chasing" with an answer attached.
 *
 * Read-only. Writes nothing, and asserts v2's project ref before reading.
 */
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

const env = { ...process.env };
try {
  for (const l of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
    const m = l.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !env[m[1]]) env[m[1]] = m[2].trim();
  }
} catch {
  /* CI */
}
if (!env.NEXT_PUBLIC_SUPABASE_URL?.includes("jevlmkmfchxuwpuehmgy")) {
  console.error("REFUSING: not v2's project ref");
  process.exit(2);
}
const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
  global: { fetch: (u, i) => fetch(u, { ...i, cache: "no-store" }) },
});

const DAYS = Number(process.argv.find((a) => a.startsWith("--days="))?.split("=")[1] ?? 30);
const since = new Date(Date.now() - DAYS * 86_400_000).toISOString();

// Destructured and checked: PostgREST answers a bad column with an error and a
// null `data`, which would read here as "no traffic" — the trap CLAUDE.md
// records costing four bugs in one day, and the worst possible one in a script
// whose whole output is a ratio.
const { data: rows, error } = await sb
  .from("ai_conversations")
  .select("model_used, source, input_tokens, cached_input_tokens, output_tokens, cost_usd, created_at")
  .gte("created_at", since)
  .not("input_tokens", "is", null);
if (error) {
  console.error(`could not read ai_conversations: ${error.message}`);
  process.exit(1);
}
const { data: models, error: mErr } = await sb
  .from("models")
  .select("model_id, provider_key, input_cost_per_mtok, output_cost_per_mtok, cached_input_cost_per_mtok, status");
if (mErr) {
  console.error(`could not read models: ${mErr.message}`);
  process.exit(1);
}
const byModel = new Map((models ?? []).map((m) => [m.model_id, m]));

const pct = (n, d) => (d > 0 ? `${((n / d) * 100).toFixed(1)}%` : "—");

console.log(`CACHE AND COST, last ${DAYS} days — 6.14.5 / 6.14.6\n`);
console.log(`${rows.length} conversations with token counts.\n`);

// ── 6.14.6 — the hit rate, split by the populations that differ ───────────
//
// HUMAN AND MACHINE ARE REPORTED APART. Eval and script traffic asks the same
// few questions repeatedly, so its prefix is always warm; folding it in
// flatters the number people actually experience. Same reason the dashboard
// separates them.
const groups = new Map();
for (const r of rows) {
  const key = `${r.model_used ?? "?"} · ${r.source === "human" ? "human" : "machine"}`;
  const g = groups.get(key) ?? { n: 0, input: 0, cached: 0 };
  g.n++;
  g.input += r.input_tokens ?? 0;
  g.cached += r.cached_input_tokens ?? 0;
  groups.set(key, g);
}
console.log("CACHE HIT RATE — cached input tokens as a share of all input tokens\n");
console.log(`  ${"model · population".padEnd(38)} ${"turns".padStart(6)} ${"input".padStart(12)} ${"cached".padStart(12)}   rate`);
for (const [k, g] of [...groups].sort((a, b) => b[1].input - a[1].input)) {
  console.log(
    `  ${k.padEnd(38)} ${String(g.n).padStart(6)} ${g.input.toLocaleString().padStart(12)} ${g.cached
      .toLocaleString()
      .padStart(12)}   ${pct(g.cached, g.input)}`
  );
}
const allIn = rows.reduce((n, r) => n + (r.input_tokens ?? 0), 0);
const allCached = rows.reduce((n, r) => n + (r.cached_input_tokens ?? 0), 0);
console.log(`\n  overall: ${pct(allCached, allIn)} of ${allIn.toLocaleString()} input tokens served from cache`);

// ── 6.14.5 — what the missing cached rate actually costs the ledger ───────
console.log("\nCOST OVERSTATEMENT — models billing cached tokens at the full rate\n");
let anyMissing = false;
for (const [modelId, m] of byModel) {
  if (m.cached_input_cost_per_mtok != null) continue;
  const mine = rows.filter((r) => r.model_used === modelId);
  if (!mine.length) continue;
  anyMissing = true;
  const cached = mine.reduce((n, r) => n + (r.cached_input_tokens ?? 0), 0);
  const spent = mine.reduce((n, r) => n + Number(r.cost_usd ?? 0), 0);
  const full = Number(m.input_cost_per_mtok);
  // The vendor's own published discount elsewhere, as the yardstick. Stated as
  // a RANGE rather than a point, because the real rate is unpublished and a
  // single invented number would read as measured.
  const overAt = (discount) => ((cached / 1_000_000) * full * (1 - discount)).toFixed(4);
  console.log(`  ${modelId} (${m.provider_key}, ${m.status})`);
  console.log(`    ${mine.length} turns, $${spent.toFixed(4)} recorded, ${cached.toLocaleString()} cached input tokens`);
  console.log(`    charged at the full $${full}/Mtok, so the ledger is overstated by:`);
  for (const d of [0.5, 0.75, 0.9]) {
    const over = Number(overAt(d));
    console.log(
      `      $${over.toFixed(4)}  (${pct(over, spent)} of recorded spend)  if the real cached rate is ${d * 100}% off`
    );
  }
}
if (!anyMissing) console.log("  every model that answered has a cached rate on file — nothing is overstated.");

console.log("\nModels on file:");
for (const m of models ?? []) {
  console.log(
    `  ${m.model_id.padEnd(22)} ${String(m.status).padEnd(9)} in $${m.input_cost_per_mtok}  out $${m.output_cost_per_mtok}  cached ${
      m.cached_input_cost_per_mtok ?? "UNSET"
    }`
  );
}
