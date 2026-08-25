#!/usr/bin/env node
/**
 * THE LANE MUST NAME WHICH OF THE FOUR DID-A-MODEL-RUN PATHS ANSWERED.
 * ROADMAP 16.A.11 / 16.A.6.
 *
 *   node evals/lane.mjs
 *
 * ── WHAT THIS SUITE CAN AND CANNOT PROVE ─────────────────────────────────────
 *
 * Two of the four live lanes (`static_answer`, `model`) are exercised by real
 * production traffic — 47 and 928 rows respectively on 2026-08-25. `cache_hit`
 * has ZERO real rows: `BRAIN_ANSWER_CACHE` defaults off and this deployment has
 * never served a hit. `fast_path` (16.A.6, migration 0149) is the newest and
 * also has zero real rows at the moment this migration lands — nobody has yet
 * asked a real question shaped like one of its three rules since the code
 * deployed. A suite that only checked real history would report PASS for both
 * by never looking at them — the CP8 failure (`merge-rules.mjs`): an empty row
 * cannot corroborate. So both are proven a different way, below, with a
 * synthetic row this suite inserts and deletes itself.
 *
 * That is a DIFFERENT claim from "16.A.6 works on real questions" — this suite
 * proves the WIRING (route.ts sets lane/model_used correctly when
 * lib/brain/fast-path.ts returns a hit, and the constraint admits exactly what
 * the code can produce) and the RULE-MATCHING logic in isolation
 * (`evals/fast-path.mjs`, dependency-free, no database). Neither proves real
 * humans are asking fast-path-shaped questions today — see
 * `scripts/lane-split-measure.mjs` and the roadmap entry for that honest,
 * separate number.
 *
 * ── EXIT CODES ────────────────────────────────────────────────────────────
 *
 *   0  every check ran and passed
 *   1  at least one check FAILED
 *   2  NOT_EXERCISED — every check that ran passed, but part of the suite
 *      could not run (migration 0148 not applied yet, most likely). Not a
 *      pass — the same convention evals/cache-capability-split.mjs uses for
 *      migration 0115.
 *
 * ── IT WRITES, AND ONLY TO ITS OWN ROWS ──────────────────────────────────────
 *
 * Synthetic conversations are inserted with `question` prefixed
 * `[eval:lane]` so they cannot collide with a real question, and every id
 * created is deleted in a `finally` — the same discipline
 * evals/cache-capability-split.mjs uses for its own `answer_cache` rows.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { loadEnvLocal, v2Client, selectAll } from "../scripts/corpus-measure.mjs";
import { LIVE_LANE_VALUES, STATIC_ANSWER_MODEL_SENTINEL, FAST_PATH_MODEL_SENTINEL } from "../lib/brain/lane.ts";
import { CACHE_HIT_MODEL } from "../lib/brain/answer-cache.ts";

let passed = 0;
let failed = 0;
let notExercised = 0;

function check(name, ok, detail) {
  if (ok) {
    passed++;
    console.log("  PASS  " + name);
  } else {
    failed++;
    console.log("  FAIL  " + name + (detail ? " — " + detail : ""));
  }
}
function skip(name, why) {
  notExercised++;
  console.log("  ----  " + name + " — NOT EXERCISED: " + why);
}
function section(t) {
  console.log("\n" + t);
}

/* ═══════════════════════════════════════════════════════════════════════════
 * PHASE 1 — PURE. Reads source text, no database. Runs everywhere, including
 * CI with no credentials. app/api/brain/ask/route.ts has @/ path aliases, so
 * it is read as TEXT rather than imported — the same technique 16.A.7.5's own
 * suite and evals/permission-order.mjs already use for facts about this exact
 * route, and comments are stripped first because a naive regex has matched
 * this file's OWN explanatory prose before (16.A.7.5's header, three times).
 * ═══════════════════════════════════════════════════════════════════════════ */

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function phasePure() {
  section("1. THE LIVE VALUE LIST — closed, and matches what route.ts can write");

  check(
    "LIVE_LANE_VALUES is exactly the four documented values, no more, no fewer",
    JSON.stringify([...LIVE_LANE_VALUES].sort()) ===
      JSON.stringify(["cache_hit", "fast_path", "model", "static_answer"]),
    JSON.stringify(LIVE_LANE_VALUES)
  );
  check("no duplicates in LIVE_LANE_VALUES", new Set(LIVE_LANE_VALUES).size === LIVE_LANE_VALUES.length);
  check(
    "STATIC_ANSWER_MODEL_SENTINEL is the literal route.ts actually sets",
    STATIC_ANSWER_MODEL_SENTINEL === "static:introduction"
  );

  section("2. THE WIRING — route.ts sets `lane` at every point it sets `model_used`, not after the fact");

  let routeSrc = "";
  try {
    routeSrc = stripComments(readFileSync(new URL("../app/api/brain/ask/route.ts", import.meta.url), "utf8"));
  } catch (e) {
    check("could read app/api/brain/ask/route.ts", false, String(e));
  }

  if (routeSrc) {
    const modelUsedSites = (routeSrc.match(/\bmodelUsed\s*=/g) ?? []).length;
    const laneSites = (routeSrc.match(/\blane\s*=\s*"(static_answer|cache_hit|model|fast_path)"/g) ?? []).length;
    check(
      `every modelUsed assignment (${modelUsedSites}) has a matching lane assignment (${laneSites})`,
      modelUsedSites > 0 && modelUsedSites === laneSites,
      `modelUsed set ${modelUsedSites} times, lane set ${laneSites} times — a branch is setting one without the other`
    );

    check(
      'lane = "static_answer" sits beside modelUsed = "static:introduction"',
      /modelUsed\s*=\s*"static:introduction";\s*\n\s*lane\s*=\s*"static_answer";/.test(routeSrc)
    );
    check(
      'lane = "cache_hit" sits beside modelUsed = CACHE_HIT_MODEL',
      /modelUsed\s*=\s*CACHE_HIT_MODEL;[\s\S]{0,120}?lane\s*=\s*"cache_hit";/.test(routeSrc)
    );
    check(
      "the dify branch sets lane = \"model\" (a model answered, just not through direct.run)",
      /difyResult\.metadata\?\.usage\?\.model[\s\S]{0,160}?lane\s*=\s*"model";/.test(routeSrc)
    );
    check(
      "the direct-reasoner cache-miss branch sets lane = \"model\" beside modelUsed = result.model",
      /modelUsed\s*=\s*result\.model;[\s\S]{0,200}?lane\s*=\s*"model";/.test(routeSrc)
    );
    check(
      '16.A.6: lane = "fast_path" sits beside modelUsed = FAST_PATH_MODEL_SENTINEL',
      /modelUsed\s*=\s*FAST_PATH_MODEL_SENTINEL;[\s\S]{0,120}?lane\s*=\s*"fast_path";/.test(routeSrc)
    );
    check(
      "16.A.6: the fast-path attempt is resolved BEFORE the cache-hit/else chain, not inside the reasoner branch",
      /const fastPath = cached\.hit[\s\S]{0,40}\?\s*null[\s\S]{0,80}:\s*await tryFastPath/.test(routeSrc)
    );
    check(
      // 16.F.10 (wave 19): the fast path used to be handed a `{capabilities,
      // tools}` pair whose two fields had to match, by hand, the two the
      // reasoner was given. It is now handed the gateway's ONE context, so
      // "the SAME set" stopped being a claim about matching text.
      "16.A.6/16.F.10: the fast-path tool call is gated on the SAME security context the model is offered (`security`)",
      /await tryFastPath\(supabase, body\.question, security\)/.test(routeSrc)
    );
    check(
      "lane is a bare field on conversationRow (persisted on every insert)",
      /\blane,/.test(routeSrc)
    );
    check(
      "lane is declared with the Lane type, not a loose string (so an unlisted value is a compile error)",
      /let lane:\s*Lane;/.test(routeSrc)
    );

    // A structural claim, not a stylistic one: routingLabel must NOT be set
    // inside the identity-question or dify branches. If it ever is, "lane" and
    // "routingLabel" would start meaning the same thing in those branches and
    // this suite's own claim that they answer different questions would be
    // false for two of three lanes.
    const identityBranch = routeSrc.match(/isIdentityQuestion\(body\.question\)\)\s*\{[\s\S]*?\n\s*\}\s*else if \(reasoner/);
    check(
      "the identity-question branch does not set routingLabel (it stays null there, per 0096's own comment)",
      Boolean(identityBranch) && !/routingLabel\s*=/.test(identityBranch[0]),
      identityBranch ? "found a routingLabel assignment inside the identity branch" : "could not isolate the identity branch"
    );
  }

  section("3. WHAT THIS SUITE DOES NOT AND CANNOT PROVE");
  skip(
    "real questions actually take the fast_path lane at any particular rate",
    "16.A.6 is built and wired (checked above) and its rule-matching is proven in evals/fast-path.mjs, but " +
      "whether real staff traffic hits it is a live-history question, not a wiring one — see " +
      "scripts/lane-split-measure.mjs and the roadmap entry for the honest current share."
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
 * PHASE 2 — LIVE. Real database. Needs migration 0148 applied for the
 * round-trip checks; the historical-consistency checks run against whatever
 * ai_conversations already holds either way.
 * ═══════════════════════════════════════════════════════════════════════════ */

const EVAL_PREFIX = "[eval:lane]";
const createdIds = [];

async function laneColumnExists(sb) {
  const { error } = await sb.from("ai_conversations").select("lane").limit(1);
  return !error;
}

/** A minimal, valid ai_conversations row — real FK targets (mira / mira-api),
 *  every NOT NULL column populated, matching the shape a live insert in
 *  app/api/brain/ask/route.ts actually produces. */
function fixtureRow(overrides) {
  return {
    id: crypto.randomUUID(),
    channel: "api",
    question: `${EVAL_PREFIX} ${overrides.lane} fixture ${Date.now()}`,
    answer: "fixture answer, never read",
    latency_ms: 1,
    assistant_key: "mira",
    channel_key: "mira-api",
    reasoner_key: "direct",
    source: "eval",
    ...overrides,
  };
}

async function phaseHistorical(sb) {
  section("4. HISTORICAL CONSISTENCY — real rows, whichever lane produced them");

  const hasColumn = await laneColumnExists(sb);
  if (!hasColumn) {
    skip("ai_conversations.lane exists", "migration 0148 not applied yet — the coordinator applies it");
    skip("real static_answer rows are internally consistent", "no column");
    skip("real model rows are internally consistent", "no column");
    skip("real cache_hit rows are internally consistent", "no column");
    skip("real fast_path rows are internally consistent", "no column");
    return false;
  }
  check("ai_conversations.lane exists", true);

  const convs = await selectAll(sb, "ai_conversations", "id, lane, model_used, routing_label", "created_at");
  check(`every one of ${convs.length} rows carries a legal lane value`, convs.every((c) => LIVE_LANE_VALUES.includes(c.lane)));

  const byLane = { static_answer: [], cache_hit: [], model: [], fast_path: [] };
  for (const c of convs) if (byLane[c.lane]) byLane[c.lane].push(c);

  // CP8 guard, per lane, rather than one guard for the whole phase — the three
  // buckets do not have the same population, and 16.A.5's own header already
  // proved cache_hit is empty in production. Each bucket's check must be
  // provably non-vacuous on its own.
  if (byLane.static_answer.length > 0) {
    check(
      `all ${byLane.static_answer.length} real static_answer rows carry model_used='static:introduction' (CP8: non-empty)`,
      byLane.static_answer.every((c) => c.model_used === STATIC_ANSWER_MODEL_SENTINEL)
    );
  } else {
    skip("real static_answer rows are internally consistent", "zero exist in this table right now (CP8)");
  }

  if (byLane.model.length > 0) {
    check(
      `all ${byLane.model.length} real model rows carry a model_used OTHER than the two no-model sentinels (CP8: non-empty)`,
      byLane.model.every((c) => c.model_used !== STATIC_ANSWER_MODEL_SENTINEL && c.model_used !== CACHE_HIT_MODEL)
    );
  } else {
    skip("real model rows are internally consistent", "zero exist in this table right now (CP8)");
  }

  if (byLane.cache_hit.length > 0) {
    check(
      `all ${byLane.cache_hit.length} real cache_hit rows carry model_used=CACHE_HIT_MODEL and routing_label='cache-hit' (CP8: non-empty)`,
      byLane.cache_hit.every((c) => c.model_used === CACHE_HIT_MODEL && c.routing_label === "cache-hit")
    );
  } else {
    skip(
      "real cache_hit rows are internally consistent",
      "zero exist — BRAIN_ANSWER_CACHE defaults off and this deployment has never served a hit. Proven with a synthetic row in section 5 instead."
    );
  }

  if (byLane.fast_path.length > 0) {
    check(
      `all ${byLane.fast_path.length} real fast_path rows carry model_used=FAST_PATH_MODEL_SENTINEL (CP8: non-empty)`,
      byLane.fast_path.every((c) => c.model_used === FAST_PATH_MODEL_SENTINEL)
    );
  } else {
    skip(
      "real fast_path rows are internally consistent",
      "zero exist yet — no real question has taken this lane since 16.A.6 deployed. Proven with a synthetic row in section 5 instead."
    );
  }

  return true;
}

async function phaseRoundTrip(sb) {
  section("5. THE ROUND TRIP — the CHECK constraint enforced, not merely written in the migration file");

  const hasColumn = await laneColumnExists(sb);
  if (!hasColumn) {
    skip("a static_answer row round-trips", "migration 0148 not applied yet");
    skip("a cache_hit row round-trips (the case with zero real rows)", "migration 0148 not applied yet");
    skip("a model row round-trips", "migration 0148 not applied yet");
    skip("a fast_path row round-trips (the case with zero real rows)", "migrations 0148/0149 not applied yet");
    skip("an illegal lane value is REFUSED by the CHECK constraint", "migration 0148 not applied yet");
    skip("a null lane is REFUSED by the NOT NULL constraint", "migration 0148 not applied yet");
    return;
  }

  for (const laneValue of LIVE_LANE_VALUES) {
    const row = fixtureRow({
      lane: laneValue,
      model_used:
        laneValue === "static_answer"
          ? STATIC_ANSWER_MODEL_SENTINEL
          : laneValue === "cache_hit"
            ? CACHE_HIT_MODEL
            : laneValue === "fast_path"
              ? FAST_PATH_MODEL_SENTINEL
              : "kimi-k2.6",
      routing_label: laneValue === "cache_hit" ? "cache-hit" : null,
    });
    const { data, error } = await sb.from("ai_conversations").insert(row).select("id, lane").single();
    if (!error) createdIds.push(row.id);

    // THE MIGRATE-BEFORE-DEPLOY WINDOW (CLAUDE.md), for this exact column.
    // Migration 0148 (the column, three values) can be applied while 0149
    // (this wave's widening to four) is still sitting unpushed — the
    // coordinator applies migrations only at the wave boundary. A
    // check_violation (23514) specifically on `fast_path`, with every OTHER
    // lane value having just inserted cleanly above, is that window, not a
    // code defect — reported as NOT_EXERCISED rather than a false FAIL.
    if (laneValue === "fast_path" && error?.code === "23514") {
      skip(
        'a "fast_path" row round-trips',
        "migration 0149 not applied to this database yet (check_violation on ai_conversations_lane_check) — " +
          "expected until the coordinator applies it at the wave boundary. Re-run after."
      );
      continue;
    }

    check(
      `a "${laneValue}" row inserts and reads back with lane="${laneValue}"${laneValue === "cache_hit" || laneValue === "fast_path" ? " (the case with zero real rows — proven here instead)" : ""}`,
      !error && data?.lane === laneValue,
      error ? error.message : JSON.stringify(data)
    );
  }

  // THE ASSERTION THE ITEM'S OWN "NO PLACEHOLDER VALUE" RULE IS ABOUT: the
  // constraint must refuse a value nothing can legitimately write. Migration
  // 0148 originally used 'fast_path' itself as this probe — the value this
  // very migration (0149) has now legitimately admitted, because 16.A.6
  // shipped. Re-pointed at 'task_queue': the ADR's own "three lanes" framing
  // names a task-queue lane as a real future concept (docs/lane.ts's own
  // header: "one that queues work ... not reachable from this endpoint
  // today") — plausible-sounding, and still nothing produces it. If this
  // insert SUCCEEDS, the constraint is wider than LIVE_LANE_VALUES.
  const illegalRow = fixtureRow({ lane: "task_queue", model_used: "kimi-k2.6" });
  const { error: illegalErr } = await sb.from("ai_conversations").insert(illegalRow);
  check(
    "lane='task_queue' is REFUSED — the constraint does not pre-admit a value nothing produces yet",
    Boolean(illegalErr),
    illegalErr ? undefined : "the insert SUCCEEDED — the CHECK constraint is wider than LIVE_LANE_VALUES"
  );
  // Not tracked in createdIds: the insert should have failed and left no row.

  const nullRow = fixtureRow({ lane: null });
  const { error: nullErr } = await sb.from("ai_conversations").insert(nullRow);
  check(
    "lane=null is REFUSED by NOT NULL — an insert that forgets to state a lane fails loudly, not silently as 'model'",
    Boolean(nullErr),
    nullErr ? undefined : "the insert SUCCEEDED with a null lane"
  );
}

async function cleanup(sb) {
  if (createdIds.length === 0) return;
  const { error } = await sb.from("ai_conversations").delete().in("id", createdIds);
  if (error) console.log(`\n  cleanup: FAILED to remove ${createdIds.length} eval rows — ${error.message}`);
  else console.log(`\n  cleanup: removed ${createdIds.length} eval rows`);
}

async function main() {
  console.log("\nTHE LANE — 16.A.11");
  console.log(`   live values: ${LIVE_LANE_VALUES.join(", ")}`);

  phasePure();

  let sb;
  try {
    sb = v2Client(loadEnvLocal());
    await phaseHistorical(sb);
    await phaseRoundTrip(sb);
  } catch (e) {
    check("the live phase ran", false, e instanceof Error ? e.message : String(e));
  } finally {
    if (sb) await cleanup(sb);
  }

  console.log(`\n  ${passed} passed · ${failed} failed · ${notExercised} not exercised\n`);

  // process.exitCode, never process.exit() — a torn-down process over an open
  // keep-alive socket has turned a full pass into a false failure (exit 127)
  // on Windows before, twice (evals/renewal-queue.mjs, evals/mistakes.mjs, per
  // CLAUDE.md's 16.A.10.5). Reproduced here while writing this suite: the
  // first version called process.exit(2) after the live phase and printed a
  // clean NOT_EXERCISED report immediately followed by a libuv assertion and
  // exit 127 — the same defect a third time, in a third file.
  if (failed > 0) {
    console.log("  FAIL\n");
    process.exitCode = 1;
  } else if (notExercised > 0) {
    console.log(
      "  NOT_EXERCISED — every check that ran passed, but part of this suite did not run.\n" +
        "  Expected before migration 0148 or 0149 is applied, or before any real traffic has taken the\n" +
        "  cache_hit/fast_path lanes; re-run after. Deliberately NOT a pass.\n"
    );
    process.exitCode = 2;
  } else {
    console.log("  PASS\n");
    process.exitCode = 0;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
