#!/usr/bin/env node
/**
 * Measure every model on the SAME scenarios, repeatedly, and record speed, cost
 * and whether the answer was actually correct.
 *
 *   node scripts/benchmark-models.mjs                     # every active tier, 3 runs
 *   node scripts/benchmark-models.mjs --tier cheap
 *   node scripts/benchmark-models.mjs --repeats 5
 *   node scripts/benchmark-models.mjs --scenarios 1,2,4   # a subset, for a quick check
 *
 * Rupash's spec (ROADMAP §2.9): a new model should be measured before anyone
 * sets its place in the fallback order, and the numbers should be on the screen
 * where that order is edited.
 *
 * WHY THIS EXISTS AT ALL. On 2026-08-17 I told him two models had the same
 * speed. That came from aggregate medians over DIFFERENT question mixes, which
 * is not a comparison. A controlled run on identical questions showed a
 * four-second gap and a 3.9x cost gap. Ad-hoc comparison is how you get
 * confidently wrong numbers, and `fallback_order` had been set from one.
 *
 * THREE RULES IT ENFORCES, each because of a specific mistake:
 *
 *  1. EVERY MODEL RUNS THE SAME SCENARIOS. Sourced from lib/brain/eval-suite.ts,
 *     the same nine questions the prompt gate uses, so speed and correctness are
 *     measured in one pass and cannot drift apart into two definitions of good.
 *
 *  2. REPEATS, MEDIAN, AND THE SPREAD REPORTED. Identical questions measured
 *     21.9s to 39.5s that same day. One sample is noise presented as a fact —
 *     which is exactly how a single 8/9 eval run nearly caused a working tool to
 *     be reverted.
 *
 *  3. PASS RATE BESIDE LATENCY, NEVER INSTEAD OF IT. A fast model that answers
 *     wrong is not a better model. The runner refuses to print a "winner" on
 *     speed alone.
 *
 * Benchmarks by TIER rather than by model id, because tier is how the router
 * actually chooses — measuring anything else would measure a path production
 * never takes. The model that answered is recorded from the response, so the
 * table still reads per model.
 */
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { buildEvalQuestions, fixtureTickets, readFixtureDates, EVAL_CLIENT_ID } from "../lib/brain/eval-suite.ts";

function loadEnvLocal() {
  const env = { ...process.env };
  try {
    for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m && !env[m[1]]) env[m[1]] = m[2].trim();
    }
  } catch {
    /* CI */
  }
  return env;
}

const argv = process.argv.slice(2);
const flag = (n) => {
  const i = argv.indexOf(`--${n}`);
  return i === -1 ? null : (argv[i + 1] ?? "");
};

const median = (xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const pct = (xs, p) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))];
};

async function main() {
  const env = loadEnvLocal();
  // No default: the old fallback was v1's production host, and the workflow
  // sets BRAIN_URL, not BRAIN_BASE_URL, so a run with the token present would
  // have benchmarked v1 and recorded it against v2's models.
  const baseUrl = env.BRAIN_BASE_URL || env.BRAIN_URL;
  if (!baseUrl) throw new Error("BRAIN_BASE_URL (or BRAIN_URL) not set; refusing to guess which deployment to measure");
  console.log(`Benchmarking ${baseUrl}`);
  const serviceToken = env.BRAIN_SERVICE_TOKEN;
  if (!serviceToken) throw new Error("BRAIN_SERVICE_TOKEN not found in .env.local");

  const repeats = Number(flag("repeats") ?? 3);
  const onlyTier = flag("tier");
  const onlyScenarios = flag("scenarios")
    ?.split(",")
    .map((s) => Number(s.trim()))
    .filter(Boolean);

  const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
  });

  // Which tiers are actually configured. Benchmarking a tier with no model
  // behind it would produce rows attributed to whatever the router fell back to,
  // which is worse than no data.
  const { data: models, error: modelErr } = await supabase
    .from("models")
    .select("model_id, tier, fallback_order, status")
    .eq("status", "active")
    .not("tier", "is", null);
  if (modelErr) throw new Error(`reading models: ${modelErr.message}`);

  const tiers = [...new Set(models.map((m) => m.tier))].filter((t) => !onlyTier || t === onlyTier);
  if (!tiers.length) throw new Error(onlyTier ? `No active model on tier "${onlyTier}"` : "No active models");

  console.log(`Models: ${models.map((m) => `${m.model_id} (${m.tier})`).join(", ")}`);
  console.log(`Benchmarking tiers: ${tiers.join(", ")} — ${repeats} run(s) per scenario\n`);

  // The fixture must be intact before anything is timed: a full-history Freshdesk
  // sync can overwrite these two rows and break Q6 in a way that reads as a slow
  // or wrong model rather than as missing data.
  await supabase.from("tickets").upsert(fixtureTickets(), { onConflict: "freshdesk_ticket_id" });

  const fixtureDates = await readFixtureDates(supabase);
  if (Object.keys(fixtureDates).length !== 4) {
    console.warn("! not all fixture dates could be read — date checks may report false failures\n");
  }
  let questions = buildEvalQuestions(fixtureDates);
  if (onlyScenarios?.length) questions = questions.filter((q) => onlyScenarios.includes(q.id));

  const rows = [];
  for (const tier of tiers) {
    for (const q of questions) {
      for (let run = 1; run <= repeats; run++) {
        const startedAt = Date.now();
        let answer = "";
        let error = null;
        let modelUsed = null;
        let cost = null;
        try {
          const res = await fetch(`${baseUrl}/api/brain/ask`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-brain-service-token": serviceToken },
            body: JSON.stringify({ question: q.question, channel: "api", source: "eval", clientId: EVAL_CLIENT_ID, tier }),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
          const data = await res.json();
          answer = data.answer ?? "";
          // WHICH MODEL AND WHAT IT COST COME FROM THE CONVERSATION ROW, not
          // from the response body — the response carries only answer,
          // conversationId and latencyMs. A first version read
          // `data.model_used` and `data.cost_usd`, which do not exist, so every
          // row recorded "tier:cheap" and $0.0000: a benchmark table full of
          // zero-cost unnamed models, which is worse than an empty one because
          // it looks like data. Same shape as the trace summariser reading
          // `r.tickets` and reporting 0 tickets for clients that had them.
          //
          // No race: /api/brain/ask writes the row BEFORE it responds, and
          // deliberately returns the id of the row that was actually written.
          if (data.conversationId) {
            const { data: conv, error: convErr } = await supabase
              .from("ai_conversations")
              .select("model_used, cost_usd")
              .eq("id", data.conversationId)
              .maybeSingle();
            if (convErr) console.warn(`    ! could not read the conversation row: ${convErr.message}`);
            modelUsed = conv?.model_used ?? null;
            cost = conv?.cost_usd ?? null;
          }
        } catch (e) {
          error = e instanceof Error ? e.message : String(e);
        }
        const latencyMs = Date.now() - startedAt;
        const passed = !error && q.check(answer);
        rows.push({
          model_id: modelUsed ?? `tier:${tier}`,
          tier,
          scenario_id: q.id,
          scenario: q.question,
          run_index: run,
          latency_ms: latencyMs,
          cost_usd: cost,
          passed,
          answer: answer.slice(0, 4000) || null,
          error,
          run_by: "benchmark-models.mjs",
        });
        process.stdout.write(
          `  ${tier.padEnd(7)} Q${String(q.id).padEnd(2)} run ${run}/${repeats}  ` +
            `${passed ? "PASS" : "FAIL"}  ${String(latencyMs).padStart(6)}ms\n`
        );
      }
    }
  }

  // model_used comes back per request, so a tier whose model changed mid-run
  // (failover on a 429) records honestly under both models rather than being
  // averaged into a fiction.
  const { error: insErr } = await supabase.from("model_benchmarks").insert(rows);
  if (insErr) throw new Error(`writing benchmarks: ${insErr.message}`);
  console.log(`\nRecorded ${rows.length} runs.`);

  const { data: summary, error: sumErr } = await supabase
    .from("v_model_benchmarks")
    .select("*")
    .order("median_latency_ms");
  if (sumErr) throw new Error(`reading summary: ${sumErr.message}`);

  console.log("\nSUMMARY — pass rate sits beside speed on purpose:\n");
  console.log("  model            runs  median   p90     spread          cost/q    pass");
  for (const s of summary) {
    console.log(
      `  ${String(s.model_id).padEnd(16)} ${String(s.runs).padStart(4)}  ` +
        `${String(s.median_latency_ms).padStart(6)}ms ${String(s.p90_latency_ms).padStart(6)}ms  ` +
        `${String(s.fastest_ms) + "-" + String(s.slowest_ms)}`.padEnd(15) +
        ` $${Number(s.median_cost_usd ?? 0).toFixed(4)}  ${s.pass_rate_pct}%`
    );
  }

  // Deliberately NOT "the winner is". Ranking on latency is the mistake this
  // whole script exists to prevent, and a script that prints a winner will have
  // that line quoted without the pass rate beside it.
  const suspect = summary.filter((s) => Number(s.pass_rate_pct) < 100);
  if (suspect.length) {
    console.log(
      `\n! ${suspect.map((s) => `${s.model_id} at ${s.pass_rate_pct}%`).join(", ")} — ` +
        `do not promote a model in fallback_order on speed while its answers are wrong.`
    );
  }
  console.log("\nfallback_order is edited at /admin/models, with these figures beside it.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
