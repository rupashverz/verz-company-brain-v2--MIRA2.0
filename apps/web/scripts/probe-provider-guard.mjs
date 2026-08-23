/**
 * 16.0.4.4.2 — exercise the provider-status filter for real.
 *
 * `eval:providers` check 6 reported itself NOT EXERCISED: no active model names
 * an inactive provider, so `loadChains()`'s filter had nothing to exclude and
 * the check passed vacuously. CP8 — an empty row cannot corroborate.
 *
 * ── WHY THIS RUNS ONLY NOW ──────────────────────────────────────────────────
 *
 * This inserts an ACTIVE model row pointing at the INACTIVE `anthropic`
 * provider. Before 16.0.4 shipped, production would have selected that row on
 * the strong tier and POSTed `claude-…` to api.moonshot.ai — the row would have
 * ARMED the live bug rather than tested the guard against it. The fix deployed
 * green at 8ed19f3 first.
 *
 * ── THE FIRST VERSION OF THIS SCRIPT PASSED WITHOUT SEEING ANYTHING ─────────
 *
 * It read `.env.local` into a local object and never put it on `process.env`,
 * which is where `supabaseService()` looks. So `loadChains()` threw, returned
 * `{}` by design — "a registry that can take the reasoner down is worse than
 * one that is absent" — and every tier answered `(none)`. The script printed
 * `correct` three times and exited 0.
 *
 * That is not the guard working. That is the guard being BLIND, and it is the
 * exact shape this repo keeps meeting: the merge detector reading "0
 * candidates" as success after its own signal had been tidied away, unrated
 * feedback folded into neutral, an erroring tool looking like an empty one.
 *
 * So the run now PROVES IT CAN SEE before it concludes anything — the same
 * reason `eval:money` asserts the unredacted record carries money first.
 *
 * ── SAFETY ──────────────────────────────────────────────────────────────────
 *
 * - Asserts the v2 project ref before any write (CLAUDE.md).
 * - `('strong', 1)` is free: `idx_models_tier_order` is unique on
 *   (tier, fallback_order) among ACTIVE rows, and no active model claims strong.
 * - Deletes in a `finally`, then re-reads to prove the delete landed.
 */
import { readFileSync } from "node:fs";

/* Run via `npm run probe:provider-guard` from apps/web - .env.local is read
   cwd-relative, and npm sets the cwd to the package root. */
import { createClient } from "@supabase/supabase-js";

const env = Object.fromEntries(
  readFileSync(".env.local", "utf8").split(/\r?\n/)
    .filter((l) => l.includes("=") && !l.startsWith("#"))
    .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()])
);
// The registry reads process.env, not this object. Omitting this is what made
// the first version blind.
for (const [k, v] of Object.entries(env)) if (!process.env[k]) process.env[k] = v;

const url = env.NEXT_PUBLIC_SUPABASE_URL;
if (url.match(/https:\/\/([a-z]+)\./)?.[1] !== "jevlmkmfchxuwpuehmgy") {
  console.error("REFUSING: not the v2 project");
  process.exit(2);
}
const db = createClient(url, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

const KEY = "__test-inactive-provider-guard";
const TEST_MODEL = "claude-sonnet-4-test";
const KEY_B = "__test-no-tools-guard";
const NO_TOOLS_MODEL = "kimi-no-tools-test";
let inserted = false;
let insertedB = false;
let failures = 0;

const fresh = () => "?exercise=" + Date.now() + Math.random();

try {
  // ── 0. PROVE THE REGISTRY CAN SEE, BEFORE TRUSTING ANY ABSENCE ───────────
  {
    const { pickModel } = await import("../lib/brain/llm/registry.ts" + fresh());
    const before = [];
    for (const tier of ["cheap", "medium"]) {
      const p = await pickModel(tier);
      before.push(`${tier}=${p?.modelId ?? "(none)"}`);
    }
    const sighted = before.every((b) => !b.endsWith("(none)"));
    console.log(`0. registry is reading the database: ${before.join(" ")}`);
    if (!sighted) {
      console.error(
        "\n   ABORTING. The registry returned nothing for the tiers that are\n" +
          "   configured, so it cannot see the table. Any later 'the row was\n" +
          "   excluded' would mean 'nothing was visible', which proves nothing."
      );
      process.exit(2);
    }
  }

  // ── 1. arm it ────────────────────────────────────────────────────────────
  console.log("\n1. inserting an ACTIVE model under the INACTIVE 'anthropic' provider");
  const { error: insErr } = await db.from("models").insert({
    key: KEY,
    provider_key: "anthropic",
    model_id: TEST_MODEL,
    name: "TEMPORARY - 16.0.4.4.2 guard test",
    tier: "strong",
    fallback_order: 1,
    status: "active",
    // TRUE on purpose. This row must be eligible in every OTHER respect, so
    // that being excluded can only be the provider filter doing it. A row that
    // would be dropped for a second reason proves nothing about the first.
    supports_tools: true,
    notes: "Inserted by probe-provider-guard.mjs. If this row still exists, that script did not finish - delete it.",
  });
  if (insErr) throw new Error(`insert failed: ${insErr.message}`);
  inserted = true;

  // Confirm it is really there and really active, so "excluded" means excluded
  // by the filter rather than never written.
  const { data: check } = await db
    .from("models")
    .select("model_id, provider_key, tier, status")
    .eq("key", KEY)
    .maybeSingle();
  if (!check || check.status !== "active") throw new Error("the test row is not active in the table");
  console.log(`   present and active: ${check.model_id} [${check.provider_key}/${check.tier}]`);

  // ── 2. the registry must not offer it ────────────────────────────────────
  console.log("\n2. what the registry offers now");
  const { pickModel } = await import("../lib/brain/llm/registry.ts" + fresh());
  let stillSighted = false;
  for (const tier of ["cheap", "medium", "strong"]) {
    const picked = await pickModel(tier);
    if (picked) stillSighted = true;
    const leaked = picked?.modelId === TEST_MODEL;
    console.log(
      `   ${leaked ? "LEAKED " : "correct"}  ${tier}: ${picked?.modelId ?? "(none)"} (${picked?.providerKey ?? "-"})`
    );
    if (leaked) failures++;
  }
  if (!stillSighted) {
    console.error("   ABORTING: the registry went blind mid-run. Absence proves nothing.");
    failures++;
  } else if (failures === 0) {
    console.log("\n   Never offered. `model_providers.status` is load-bearing on the answering path.");
  }

  // ── 3. and the backstop underneath it ────────────────────────────────────
  const { providerFor } = await import("../lib/brain/llm/index.ts" + fresh());
  let threw = false;
  try {
    providerFor("anthropic");
  } catch {
    threw = true;
  }
  console.log(
    `\n3. backstop: providerFor("anthropic") ${threw ? "throws" : "DOES NOT THROW"} — ` +
      "even a leak could not reach a wrong endpoint silently."
  );
  if (!threw) failures++;

  // ── SCENARIO B: a MOONSHOT model that cannot take tools (0093) ───────────
  //
  // Scenario A proved an inactive PROVIDER is excluded. This is the other
  // capability, and it has to be a moonshot model — an anthropic one would be
  // excluded by the provider filter first, and the run would prove nothing
  // while looking green. Same blinded-detector shape as the merge script
  // reading "0 candidates" after its own signal had been tidied away.
  console.log("\n4. a tools-INCAPABLE model, under an ACTIVE provider");
  const { error: insB } = await db.from("models").insert({
    key: KEY_B,
    provider_key: "moonshot",
    model_id: NO_TOOLS_MODEL,
    name: "TEMPORARY - 16.0.4.3 tools-capability test",
    tier: "strong",
    fallback_order: 2,
    status: "active",
    supports_tools: false,
    notes: "Inserted by probe-provider-guard.mjs. If this row still exists, that script did not finish - delete it.",
  });
  if (insB) throw new Error(`scenario B insert failed: ${insB.message}`);
  insertedB = true;

  {
    const { pickModel: pick } = await import("../lib/brain/llm/registry.ts" + fresh());

    // Sight check FIRST, in its own right: without tools it must be offered,
    // or "not offered with tools" would just mean "not visible at all".
    const withoutTools = await pick("strong", { needsTools: false });
    const visible = withoutTools?.modelId === NO_TOOLS_MODEL;
    console.log(
      `   visible without tools: ${visible ? "yes — " + withoutTools.modelId : "NO (" + (withoutTools?.modelId ?? "none") + ")"}`
    );
    if (!visible) {
      console.error(
        "   ABORTING scenario B: the row is not selectable even without tools,\n" +
          "   so its absence WITH tools would prove nothing."
      );
      failures++;
    } else {
      const withTools = await pick("strong", { needsTools: true });
      const leaked = withTools?.modelId === NO_TOOLS_MODEL;
      console.log(
        `   ${leaked ? "LEAKED " : "correct"}  with tools: ${withTools?.modelId ?? "(none)"}`
      );
      if (leaked) failures++;
      else console.log("\n   A model that cannot take tools never sees a request that carries them.");
    }
  }

} finally {
  // Both rows, independently, so one failing to delete does not strand the
  // other. Then ONE re-read over the whole prefix — a per-row check would miss
  // a row written under a key this run did not expect.
  for (const [k, was] of [[KEY, inserted], [KEY_B, insertedB]]) {
    if (!was) continue;
    const { error: delErr } = await db.from("models").delete().eq("key", k);
    if (delErr) {
      console.error(`\n!! CLEANUP FAILED — delete manually: models.key = '${k}': ${delErr.message}`);
      failures++;
    }
  }
  if (inserted || insertedB) {
    const { data: leftovers } = await db.from("models").select("key").like("key", "__test-%");
    if (leftovers && leftovers.length) {
      console.error(`\n!! ROWS LEFT BEHIND: ${leftovers.map((r) => r.key).join(", ")}`);
      failures++;
    } else {
      console.log("\ncleanup: every test row removed, confirmed by re-reading.");
    }
  }
  process.exitCode = failures === 0 ? 0 : 1;
}
