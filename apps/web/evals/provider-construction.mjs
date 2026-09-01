/**
 * 16.F.47 — A PROVIDER THAT CANNOT BE BUILT IS SKIPPED, NOT FATAL.
 *
 *   node evals/provider-construction.mjs
 *
 * ── THIS EXISTS BECAUSE IT TOOK PRODUCTION DOWN ────────────────────────────
 *
 * Anthropic was promoted to provider priority #1 on Rupash's instruction
 * while its production key had been removed and not yet replaced. **Every
 * question began returning 502:**
 *
 *   Reasoner failed: ANTHROPIC_API_KEY is not set.
 *
 * Neither failover built that day could help, and the reason is the one thing
 * neither covers. 16.F.40 catches a provider that FAILS A CALL; 16.F.43
 * catches a provider that REFUSES a call. Both need a provider object to have
 * been built. `providerFor()` throws at CONSTRUCTION — deliberately, per
 * 16.0.4, so a missing key fails where the request is built rather than
 * POSTing `claude-…` to api.moonshot.ai — and that throw happens in
 * `resolveProviderForTier`, before the reasoner has anything to call.
 *
 * **A missing key is the most complete form of "this provider is unavailable"
 * there is, and it was the one form that killed the question instead of
 * moving past it.**
 *
 * ── WHAT IS ASSERTED, AND WHY IT RUNS RATHER THAN GREPS ────────────────────
 *
 * The construction throw is reproduced for real by deleting the key from the
 * environment and asking for a tier Anthropic leads. A source assertion would
 * have passed against the broken version too — the code that threw was
 * present and correct, it was simply reached from a place that could not
 * recover. That is the same lesson as the Lark thread fix shipping into a
 * branch that never ran.
 *
 * Needs Supabase (it reads the real chain) and self-skips without it.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let pass = 0;
let fail = 0;
const ok = (name, cond, detail = "") => {
  if (cond) {
    pass++;
    console.log(`  PASS  ${name}${detail ? `  — ${detail}` : ""}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}${detail ? `  — ${detail}` : ""}`);
  }
};

const here = path.dirname(fileURLToPath(import.meta.url));
try {
  for (const line of fs.readFileSync(path.resolve(here, "..", ".env.local"), "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
} catch {
  /* CI has no .env.local */
}

console.log("PROVIDER CONSTRUCTION — 16.F.47");
console.log("═".repeat(78));

if (
  process.env.GATE_OFFLINE === "1" ||
  !process.env.NEXT_PUBLIC_SUPABASE_URL ||
  !process.env.SUPABASE_SERVICE_ROLE_KEY
) {
  console.log("  SKIPPED — GATE_OFFLINE or no Supabase credentials.");
} else {
  const { resolveProviderForTier } = await import("../lib/brain/llm/index.ts");
  const { resetLlmProvider } = await import("../lib/brain/llm/index.ts");

  // CP8 FIRST: with the key present, Anthropic must be constructible at all.
  // Otherwise the test below would "pass" against a provider that was never
  // reachable, proving nothing about skipping a broken one.
  const hadKey = Boolean(process.env.ANTHROPIC_API_KEY);
  ok(
    "the Anthropic key is present to begin with",
    hadKey,
    hadKey ? "" : "without it this test cannot tell skipping from absence"
  );

  /**
   * ── AND ANTHROPIC HAS TO BE ACTIVE, OR THERE IS NOTHING TO SKIP ──────────
   *
   * Added 2026-09-01 after this suite failed for a reason that had nothing to
   * do with what it tests: Rupash switched Anthropic OFF in the console at
   * 04:18 and turned OpenRouter on. `pickModel` never offers an inactive
   * provider, so Anthropic was never attempted, so it never cooled — and the
   * assertion "it was picked and set aside" reported FAIL for a provider that
   * was correctly never picked.
   *
   * The whole-suite CP8 rule applies to its own preconditions: a test that
   * cannot reach the behaviour proves nothing about it, and must SAY SO
   * rather than score it. A red suite that is red because of a routine
   * configuration change is how a team learns to skim past red suites — the
   * same conclusion the prompt-cache eval reached about a warm cache today.
   *
   * Deliberately not "activate it for the test": provider status is live
   * routing for 126 people, and a suite that flips it would be changing
   * production to make itself pass.
   */
  const { data: providers } = await (await import("../lib/supabase.ts"))
    .supabaseService()
    .from("model_providers")
    .select("key, status");
  const anthropicActive = (providers ?? []).some((p) => p.key === "anthropic" && p.status === "active");

  if (hadKey && !anthropicActive) {
    console.log(
      "  SKIPPED  the skip-an-unbuildable-provider test  — Anthropic is switched OFF in the console, " +
        "so it is never picked and there is nothing to skip. Not a failure; re-run when it is active."
    );
  }

  if (hadKey && anthropicActive) {
    const saved = process.env.ANTHROPIC_API_KEY;
    const { coolDownProvider, isProviderCooling } = await import("../lib/brain/llm/registry.ts");

    // ── MAKING ANTHROPIC THE ONE THAT GETS PICKED, WITHOUT TOUCHING LIVE
    //    CONFIGURATION ────────────────────────────────────────────────────
    //
    // A first version of this test deleted the key and asserted the resolve
    // succeeded — and it PASSED against the broken code, because Moonshot is
    // currently priority #1 so Anthropic was never attempted at all. It was
    // measuring the provider order, not the skip. CP8 in its usual costume:
    // a check that cannot reach the behaviour proves nothing about it.
    //
    // Flipping the real priority would prove it, and would also mean a test
    // that mutates the live routing of a production system — recoverable
    // until the process is killed halfway. `coolDownProvider` does the same
    // job PROCESS-LOCALLY: `pickModel` skips a cooling provider, so Moonshot
    // steps aside for this test alone and nothing outside it can notice.
    coolDownProvider("moonshot", 30_000);
    delete process.env.ANTHROPIC_API_KEY;
    resetLlmProvider();

    let resolved = null;
    let threw = null;
    try {
      resolved = await resolveProviderForTier("cheap", { needsTools: true });
    } catch (e) {
      threw = e;
    }

    ok(
      "resolving a tier does NOT throw when the leading provider cannot be built",
      threw === null,
      threw ? String(threw.message ?? threw).slice(0, 110) : "it skipped and carried on"
    );
    // THE ASSERTION THAT MAKES IT DECISIVE. Anthropic can only be cooling if
    // it was actually PICKED, attempted, and refused to construct — which is
    // the exact path that used to throw a 502 out of the request.
    ok(
      "…because the unbuildable provider was attempted and set aside",
      isProviderCooling("anthropic"),
      "cooling means it was picked and skipped, not merely never reached"
    );
    ok(
      "…and something still answers",
      resolved !== null && resolved.name !== "anthropic",
      resolved ? `resolved to ${resolved.name}` : "nothing resolved"
    );

    process.env.ANTHROPIC_API_KEY = saved;
    resetLlmProvider();
  }
}

console.log("");
console.log("═".repeat(78));
console.log(`  ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
