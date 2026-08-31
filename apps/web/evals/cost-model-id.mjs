/**
 * 16.F.48 — A DATED SNAPSHOT ID MUST STILL FIND ITS PRICE.
 *
 *   node evals/cost-model-id.mjs
 *
 * FOUND ON LIVE TRAFFIC, minutes after Claude became the default provider.
 * We request `claude-haiku-4-5`; Anthropic answers with
 * `claude-haiku-4-5-20251001`, the concrete snapshot the alias resolved to.
 * `model_used` records what the PROVIDER said — deliberately, the vendor being
 * the authority on which model answered — so the exact registry match found
 * nothing and **every Claude answer was written with `cost_usd = null`.**
 *
 * The silent-undercount shape this repo has already paid for twice: 0048's
 * 34% overstatement, and `usage: undefined` making every streamed turn free.
 * It reads as working — answers correct, ledger full, only the money column
 * quietly empty — and with Anthropic as the default it blinded both spend
 * reporting and `assistants.spend_cap_usd`. A cap that cannot see spend does
 * not cap anything.
 *
 * The last assertion is the one that keeps the fix honest: a model genuinely
 * absent from the registry must STILL come back unpriced. Otherwise the
 * fallback stops being a date-suffix rule and becomes a way to price anything
 * as anything.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let pass = 0;
let fail = 0;
const ok = (name, cond, detail = "") => {
  if (cond) { pass++; console.log(`  PASS  ${name}${detail ? `  — ${detail}` : ""}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? `  — ${detail}` : ""}`); }
};

const here = path.dirname(fileURLToPath(import.meta.url));
try {
  for (const line of fs.readFileSync(path.resolve(here, "..", ".env.local"), "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
} catch { /* CI */ }

console.log("COST BY MODEL ID — 16.F.48");
console.log("=".repeat(78));

const U = process.env.NEXT_PUBLIC_SUPABASE_URL;
const K = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (process.env.GATE_OFFLINE === "1" || !U || !K) {
  console.log("  SKIPPED — GATE_OFFLINE or no Supabase credentials.");
} else {
  const { createClient } = await import("@supabase/supabase-js");
  const sb = createClient(U, K, { auth: { persistSession: false } });
  const { computeCost } = await import("../lib/brain/cost.ts");
  const usage = { inputTokens: 6217, outputTokens: 128, cachedInputTokens: 0 };

  const dated = await computeCost(sb, "claude-haiku-4-5-20251001", usage, "anthropic");
  const alias = await computeCost(sb, "claude-haiku-4-5", usage, "anthropic");
  const kimi = await computeCost(sb, "kimi-k3", usage, "moonshot");
  const bogus = await computeCost(sb, "totally-made-up-model", usage, "anthropic");

  // CP8: the alias must price, or "the dated one prices too" proves nothing.
  ok("the registered alias prices", alias.costUsd !== null, alias.reason ?? `$${alias.costUsd}`);
  ok(
    "the DATED snapshot Anthropic actually returns also prices",
    dated.costUsd !== null,
    dated.reason ?? `$${dated.costUsd}`
  );
  ok(
    "…at exactly the same figure, since it is the same model",
    dated.costUsd === alias.costUsd,
    `${dated.costUsd} vs ${alias.costUsd}`
  );
  ok("an unrelated vendor is untouched", kimi.costUsd !== null, kimi.reason ?? `$${kimi.costUsd}`);
  // THE GUARD. Without this the rule is not "strip a date", it is "price
  // anything as anything".
  ok(
    "a genuinely unknown model is STILL unpriced, and says so",
    bogus.costUsd === null && /not in the registry/.test(bogus.reason ?? ""),
    bogus.reason ?? String(bogus.costUsd)
  );
}

console.log("");
console.log("=".repeat(78));
console.log(`  ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
