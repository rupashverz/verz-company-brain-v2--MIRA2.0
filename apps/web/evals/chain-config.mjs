/**
 * 16.F.51 — THE FAILOVER CHAINS ARE CONFIGURABLE FROM THE CONSOLE.
 *
 *   node evals/chain-config.mjs
 *
 * ── WHY THIS EXISTS ────────────────────────────────────────────────────────
 *
 * Rupash: *"Basically I should have a option in backend to setup these logics:
 * shouldn't be the hard code."*
 *
 * The honest answer was half yes. The ROUTING ENGINE reads the chain from
 * `models` — nothing in `lib/brain/` names a Claude model or decides what
 * follows it. But the CONSOLE could not write the chains he asked for, and a
 * rule you cannot enter is hardcoded from where the administrator sits.
 *
 * `add_model` derived the row key from the model id alone, so one model got
 * one row. 0185 had already widened uniqueness to (provider, model, tier) so
 * that one model could serve several complexities — and every one of his
 * three chains needs exactly that, since Sonnet leads Medium and backs up both
 * Simple and Complex. Adding it a second time answered:
 *
 *     "claude-sonnet-5 is already registered."
 *
 * A 409 that was true of the key derivation and false of the schema.
 *
 * ── WHAT IS ASSERTED, AND WHY IT WRITES RATHER THAN GREPS ──────────────────
 *
 * Part 2 drives the REAL `admin_models_create` RPC and registers one throwaway
 * model at two complexities. A source assertion would have passed against the
 * broken version — the constraint was already correct, the key derivation was
 * not, and only an actual INSERT tells those apart. Same lesson as the Lark
 * thread fix shipping into a branch that never ran.
 *
 * It writes to the live `models` table and deletes what it wrote, in a
 * `finally`, so a mid-run failure still cleans up. The rows it creates sit at
 * position 9 under a model id no provider serves, so they cannot collide with
 * a real chain or be selected by `pickModel` even in the window they exist.
 *
 * Needs Supabase and self-skips without it.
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

console.log("FAILOVER CHAINS ARE CONFIGURABLE — 16.F.51");
console.log("═".repeat(78));

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (process.env.GATE_OFFLINE === "1" || !URL_ || !KEY) {
  console.log("  SKIPPED — GATE_OFFLINE or no Supabase credentials.");
} else if (!URL_.includes("jevlmkmfchxuwpuehmgy")) {
  console.error("  REFUSING — this suite writes, and that is not v2.");
  process.exitCode = 2;
} else {
  const H = { apikey: KEY, authorization: `Bearer ${KEY}`, "content-type": "application/json" };
  const rest = async (p, init) => {
    const r = await fetch(`${URL_}/rest/v1/${p}`, { ...init, headers: { ...H, ...(init?.headers ?? {}) } });
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : null };
  };

  // ── PART 1: the chains Rupash specified are what the database holds ──────
  //
  // Asserted as the ORDERED model list, not as a count. "Simple has 3 Claude
  // models" is true of six different chains and he asked for one of them; the
  // order IS the request.
  const SPEC = {
    cheap: ["claude-haiku-4-5", "claude-sonnet-5", "claude-opus-5"],
    medium: ["claude-sonnet-5", "claude-opus-5", "claude-haiku-4-5"],
    strong: ["claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5"],
  };
  const LABEL = { cheap: "Simple", medium: "Medium", strong: "Complex" };

  const all = await rest(
    "models?select=key,provider_key,model_id,tier,status,fallback_order&order=fallback_order"
  );
  const models = all.body ?? [];
  const providers = (await rest("model_providers?select=key,status,priority&order=priority")).body ?? [];
  const activeProviders = providers.filter((p) => p.status === "active");

  for (const [tier, expected] of Object.entries(SPEC)) {
    const got = models
      .filter((m) => m.provider_key === "anthropic" && m.tier === tier && m.status === "active")
      .sort((a, b) => (a.fallback_order ?? 99) - (b.fallback_order ?? 99))
      .map((m) => m.model_id);
    ok(
      `${LABEL[tier]} falls through ${expected.join(" → ")} on Anthropic`,
      JSON.stringify(got) === JSON.stringify(expected),
      got.join(" → ") || "(empty)"
    );
  }

  // A chain that never leaves its provider is three ways to lose one outage.
  for (const tier of Object.keys(SPEC)) {
    const others = models.filter(
      (m) =>
        m.tier === tier &&
        m.status === "active" &&
        m.provider_key !== "anthropic" &&
        activeProviders.some((p) => p.key === m.provider_key)
    );
    ok(
      `…and then leaves Anthropic entirely for ${LABEL[tier]}`,
      others.length > 0,
      others.map((m) => `${m.provider_key}/${m.model_id}`).join(", ") || "nothing after Anthropic"
    );
  }

  // ── PART 2: THE BEHAVIOUR THAT WAS BROKEN ────────────────────────────────
  //
  // One model, two complexities, both created through the same RPC the
  // console calls. This is the assertion the whole item turns on.
  const PROBE_MODEL = "zz-eval-chain-probe";
  const keys = [`${PROBE_MODEL}-cheap`, `${PROBE_MODEL}-medium`];
  const create = (key, tier) =>
    fetch(`${URL_}/rest/v1/rpc/admin_models_create`, {
      method: "POST",
      headers: H,
      body: JSON.stringify({
        p_key: key,
        p_provider_key: "anthropic",
        p_model_id: PROBE_MODEL,
        p_name: "chain-config eval probe",
        p_input_cost_per_mtok: 0,
        p_output_cost_per_mtok: 0,
        p_supports_tools: false,
        p_actor_type: "employee",
        p_actor_id: "eval:chain-config",
        p_tier: tier,
        p_fallback_order: 9,
      }),
    }).then(async (r) => ({ status: r.status, body: await r.text() }));

  try {
    const first = await create(keys[0], "cheap");
    ok("a model registers at one complexity", first.status === 200, `HTTP ${first.status}`);

    // THE ONE THAT USED TO RETURN 409.
    const second = await create(keys[1], "medium");
    ok(
      "…and THE SAME model registers at a second complexity",
      second.status === 200,
      second.status === 200 ? "no longer refused as a duplicate" : `HTTP ${second.status} ${second.body.slice(0, 90)}`
    );

    // And it landed ROUTED. If the pre-0189 nine-argument overload were still
    // resolving these calls, both rows would exist with tier NULL — created
    // successfully, routing nothing, with the console reporting success. That
    // is this item's own defect wearing the fix's clothes, so it is checked
    // rather than assumed from the 200.
    const back = await rest(`models?select=key,tier,fallback_order&key=in.("${keys.join('","')}")`);
    const rows = back.body ?? [];
    ok(
      "…and both rows carry the complexity and position that were sent",
      rows.length === 2 && rows.every((r) => r.fallback_order === 9) &&
        rows.some((r) => r.tier === "cheap") && rows.some((r) => r.tier === "medium"),
      rows.map((r) => `${r.tier ?? "unrouted"}@${r.fallback_order ?? "-"}`).join(", ") || "no rows"
    );
  } finally {
    for (const k of keys) {
      await rest(`models?key=eq.${k}`, { method: "DELETE" });
    }
    const left = await rest(`models?select=key&model_id=eq.${PROBE_MODEL}`);
    ok(
      "the probe rows are gone again",
      (left.body ?? []).length === 0,
      `${(left.body ?? []).length} left behind`
    );
  }
}

console.log("");
console.log("═".repeat(78));
console.log(`  ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
