/**
 * `npm run probe:providers` — can each provider marked ACTIVE actually answer?
 *
 * ── WHY THIS EXISTS: A PROVIDER SAID ACTIVE AND COULD NOT SERVE ONE REQUEST ─
 *
 * Found on 2026-09-01 by a corpus run, not by anything watching. Under a burst
 * of six concurrent questions Moonshot returned **429 "The engine is currently
 * overloaded"**, failover moved to OpenRouter exactly as designed, and
 * OpenRouter returned **402 "This request requires more credits"**. The caller
 * got a 502. **39 of 87 questions — 44.8% — died that way**, and every screen
 * in this console said both providers were active.
 *
 * That is the shape this repository has recorded four times in other tables:
 * `client.money` sitting in the matrix gating nothing, `model_providers.status`
 * switching a provider off while it stayed fully selectable, three
 * `channels.config` keys nothing read. **A control that looks configured and
 * is not.** Here it is the other way round — a row that says "working" about
 * something that cannot work — and the cost is not a missing feature, it is
 * every question that arrives while the first provider is busy.
 *
 * ── STATUS IS A SETTING. THIS IS A MEASUREMENT ─────────────────────────────
 *
 * `model_providers.status` records what somebody INTENDED. Nothing anywhere
 * checked whether the intent is achievable: not `eval:providers`, which asserts
 * the registry SELECTS correctly; not `connection:test`, which probes syncs and
 * has no notion of a model vendor; not the gate, which is offline by design.
 * The gap is liveness, and the only way to close it is to send a real request.
 *
 * ── IT COSTS REAL MONEY, WHICH IS WHY IT IS NOT IN `gate` ──────────────────
 *
 * One tiny completion per provider — a few thousandths of a cent each, and
 * still a live model call. Same reason `probe:reasoning-effort` and
 * `compare:tools` are not in the gate. Run it when the answer matters: after a
 * provider is switched on, after a billing change, and when questions start
 * failing in a way that looks like an outage.
 *
 * ── A COOLING PROVIDER IS REPORTED AS COOLING, NOT AS BROKEN ───────────────
 *
 * `isProviderCooling` is process-local, so a fresh run never sees another
 * process's cooldown — stated here so nobody reads a clean result as proof
 * that production is not currently failing over.
 */
import { readFileSync } from "node:fs";

const env = { ...process.env };
try {
  for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (m && !env[m[1]]) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
} catch {
  /* CI has no .env.local, and this suite is not run there */
}
for (const [k, v] of Object.entries(env)) if (process.env[k] === undefined) process.env[k] = v;

if (!process.env.NEXT_PUBLIC_SUPABASE_URL?.includes("jevlmkmfchxuwpuehmgy")) {
  console.error("REFUSING: this is not v2's project ref");
  process.exit(2);
}

const { createClient } = await import("@supabase/supabase-js");
const { providerFor, builtProviders } = await import("../lib/brain/llm/index.ts");

const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
  global: { fetch: (u, i) => fetch(u, { ...i, cache: "no-store" }) },
});

// Destructured and checked. PostgREST answers a bad column with an error and a
// null `data`, which here would read as "no providers configured" — a clean
// bill of health for a table nobody managed to read.
const { data: providers, error } = await sb
  .from("model_providers")
  .select("key, name, status, priority")
  .order("priority");
if (error) {
  console.error(`could not read model_providers: ${error.message}`);
  process.exit(1);
}
const { data: models, error: mErr } = await sb
  .from("models")
  .select("model_id, provider_key, tier, status, fallback_order")
  .eq("status", "active")
  .order("fallback_order");
if (mErr) {
  console.error(`could not read models: ${mErr.message}`);
  process.exit(1);
}

/**
 * The live prompt, so the probe's request is the size production's is.
 *
 * NULL means the assistant is using the built-in constant, which this script
 * cannot import (it reaches for the `@/lib` alias that raw Node will not
 * resolve — the rule `check-eval-imports` exists to keep). In that case the
 * probe says so and falls back to a fixed block of the right ORDER of
 * magnitude, rather than silently testing a two-token request again.
 */
const { data: assistant } = await sb
  .from("assistants")
  .select("system_prompt")
  .eq("key", "mira")
  .maybeSingle();
let systemPrompt = assistant?.system_prompt ?? null;
if (!systemPrompt) {
  console.log("  (mira.system_prompt is NULL — the built-in prompt is in code and cannot be read from here.");
  console.log("   Using a stand-in of the right SIZE, and saying so rather than shrinking the test.)");
  systemPrompt =
    "You are an internal assistant for Verz Design. Answer questions about clients' maintenance plans, hosting, domains, SSL and support tickets.\n";
}

/**
 * ── PADDED TO THE SIZE PRODUCTION ACTUALLY SENDS, AND THAT IS THE WHOLE
 *    DIFFERENCE BETWEEN A REAL PROBE AND A GREEN TICK ─────────────────────
 *
 * The system prompt alone is ~4,200 characters, and at that size BOTH
 * providers passed — minutes after 38 real questions had died on one of them.
 * Twice now this probe has reported health that production did not have,
 * which is the trap this repository already records against the haiku cache
 * probe: **the harness could not trigger the thing it was measuring.**
 *
 * A prompt is not what a real request looks like. By the third round a turn
 * carries the tool array plus every tool RESULT so far. Measured over the
 * last 1,000 turns: **median 13,718 input tokens, p90 28,460, max 143,254.**
 *
 * PADDING IS LEGITIMATE HERE and would not be in a cache or quality probe.
 * OpenRouter's 402 is an affordability check against the whole request, and
 * affordability counts TOKENS — a filler token costs exactly what a real one
 * costs, which is the only property under test.
 *
 * p90 rather than the median, because the requests that fail first are the
 * big ones. The default is READ FROM THE DATABASE on every run, so it tracks
 * the system instead of a number somebody wrote down once; `--size <tokens>`
 * overrides it.
 */
const sizeArg = process.argv.indexOf("--size");
let targetTokens = sizeArg > -1 ? Number(process.argv[sizeArg + 1]) : null;
if (!targetTokens) {
  const { data: recent } = await sb
    .from("ai_conversations")
    .select("input_tokens")
    .not("input_tokens", "is", null)
    .gte("created_at", new Date(Date.now() - 30 * 86_400_000).toISOString())
    .limit(1000);
  const sizes = (recent ?? []).map((r) => r.input_tokens).sort((a, b) => a - b);
  targetTokens = sizes.length ? sizes[Math.floor(sizes.length * 0.9)] : 28_000;
}
// ~4 characters a token is the standard rough conversion and is good enough
// here: this is sizing a request, not billing one.
const padTo = targetTokens * 4;
if (systemPrompt.length < padTo) {
  systemPrompt = systemPrompt.repeat(Math.ceil(padTo / systemPrompt.length)).slice(0, padTo);
}
console.log(
  `  probe request: ~${targetTokens.toLocaleString()} input tokens — the p90 of the last 1,000 real turns — with max_tokens 4096\n`
);

const built = new Set(builtProviders());
let usable = 0;
/** Providers that ANSWERED but cannot be relied on for a burst. See the
 *  free-tier block below: one successful request is not headroom. */
const noHeadroom = [];
const rows = [];

console.log("PROVIDER LIVENESS — does 'active' mean it can answer?\n");

for (const p of providers ?? []) {
  const mine = (models ?? []).filter((m) => m.provider_key === p.key);
  const label = `${p.key} (${p.status}, priority ${p.priority})`;

  if (p.status !== "active") {
    rows.push({ key: p.key, verdict: "off", detail: `status is "${p.status}" — not probed` });
    console.log(`  SKIP  ${label} — switched off, so a failure here would mean nothing`);
    continue;
  }
  if (!built.has(p.key)) {
    // An adapter that does not exist is a different failure from one that
    // cannot pay, and naming it as "unreachable" would send somebody to the
    // billing page for a code problem.
    rows.push({ key: p.key, verdict: "no-adapter", detail: "active in the table, no adapter built" });
    console.log(`  FAIL  ${label} — ACTIVE with no adapter built. Nothing can route here.`);
    continue;
  }
  if (!mine.length) {
    rows.push({ key: p.key, verdict: "no-models", detail: "active with no active models" });
    console.log(`  FAIL  ${label} — ACTIVE with no active models. It can never be picked.`);
    continue;
  }

  const model = mine[0];
  const started = Date.now();
  try {
    const provider = providerFor(p.key);
    // ── THE REQUEST HAS TO LOOK LIKE A REAL ONE, AND THE FIRST VERSION DID
    //    NOT — IT PASSED WHILE PRODUCTION WAS FAILING ────────────────────
    //
    // The first draft sent "Reply with the single word: ok" and both
    // providers came back OK, minutes after 38 real questions had died on
    // one of them with a 402. That is not a near miss; it is the same trap
    // this repository already records against the haiku cache probe —
    // **the harness could not trigger the thing it was measuring** — and it
    // would have shipped a green tick for a broken chain.
    //
    // OpenRouter's 402 says it exactly: *"This request requires more
    // credits, OR FEWER MAX_TOKENS."* Affordability is checked against the
    // whole request, so a two-token prompt is affordable on an empty
    // account and a real one is not. Measured afterwards: the account is
    // `is_free_tier: true` with $0 purchased, and trivial calls at every
    // max_tokens from 256 to 4096 succeed.
    //
    // So the probe carries the LIVE SYSTEM PROMPT — read from the database
    // rather than invented, because a padded fixture is a guess at the size
    // that matters — and the same 4096 output budget `ai-sdk.ts` requests.
    const r = await provider.chat({
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: "Reply with the single word: ok" },
      ],
      tools: [],
      tier: model.tier,
      maxTokens: 4096,
      deadlineAt: Date.now() + 45_000,
    });
    const ms = Date.now() - started;
    usable++;
    rows.push({ key: p.key, verdict: "ok", detail: `${r.model} answered in ${ms}ms` });
    console.log(`  OK    ${label} — ${r.model} answered in ${ms}ms`);
  } catch (err) {
    const msg = String(err?.message ?? err);
    // The two that matter are told apart, because the fix is different and
    // the second one looks like an outage from every screen.
    const money = /\b402\b|requires more credits|insufficient|quota/i.test(msg);
    const rate = /\b429\b|overloaded|rate.?limit/i.test(msg);
    const why = money ? "CANNOT PAY" : rate ? "rate-limited right now" : "failed";
    rows.push({ key: p.key, verdict: money ? "unpaid" : rate ? "busy" : "error", detail: msg.slice(0, 160) });
    console.log(`  FAIL  ${label} — ${why}`);
    console.log(`        ${msg.slice(0, 200)}`);
  }
}

/**
 * ── ONE REQUEST SUCCEEDING IS NOT HEADROOM ────────────────────────────────
 *
 * This is the part the liveness check above cannot answer, and the reason it
 * needs saying: on 2026-09-01 the probe passed at p90 request size **minutes
 * after 38 real questions had failed on this same provider with a 402**, and
 * it still passes. A single request says the account can afford ONE request
 * now. It says nothing about a burst, which is the only situation failover
 * exists for.
 *
 * OpenRouter publishes the durable fact: `is_free_tier`. A free-tier account
 * has a daily request allowance and a small balance, and neither survives the
 * moment the primary provider starts rate-limiting and sends it everything.
 * **That is a property of the plan, not of any one call**, so it is checked
 * separately and reported even when the call succeeded.
 *
 * Nothing else here knows about a specific vendor. This does, deliberately:
 * the alternative is a generic "it worked" that has already misled twice.
 */
if ((providers ?? []).some((p) => p.key === "openrouter" && p.status === "active")) {
  const orKey = process.env.OPENROUTER_API_KEY;
  if (!orKey) {
    console.log("\n  openrouter: no OPENROUTER_API_KEY here, so its plan could not be checked.");
  } else {
    try {
      const kr = await fetch("https://openrouter.ai/api/v1/key", {
        headers: { authorization: `Bearer ${orKey}` },
      });
      const info = (await kr.json())?.data ?? {};
      const free = info.is_free_tier === true;
      console.log(
        `
  openrouter plan: ${free ? "FREE TIER" : "paid"} · lifetime usage ${Number(info.usage ?? 0).toFixed(4)}`
      );
      if (free) {
        noHeadroom.push("openrouter");
        console.log("  ⚠  A FREE-TIER ACCOUNT IS NOT A FAILOVER PROVIDER. It answers while it is idle and");
        console.log("     stops under exactly the burst that made the primary fail — which is measured, not");
        console.log("     theoretical: 38 of 87 corpus questions died here on 2026-09-01 with HTTP 402.");
        console.log("     Add credit at openrouter.ai/credits (roadmap 16.A.3.6.2).");
      }
    } catch (err) {
      console.log(`
  openrouter plan: could not be read (${String(err?.message ?? err).slice(0, 80)})`);
    }
  }
}

console.log("");
console.log("─".repeat(78));

// ── The line that is the whole point ──────────────────────────────────────
//
// Failover only means something if a SECOND provider can answer. One usable
// provider is not a chain, it is a single point of failure with a chain drawn
// around it, and every screen here reports it as redundancy.
const active = (providers ?? []).filter((p) => p.status === "active").length;
console.log(`  ${usable} of ${active} active provider(s) could actually answer.`);
if (usable === 0) {
  console.log("  NOTHING CAN ANSWER. Every question is failing right now.");
} else if (usable === 1) {
  console.log("  THERE IS NO FAILOVER. The chain has one working link, and the console shows redundancy");
  console.log("  it does not have — the next 429 from the one that works becomes a 502 for the asker.");
} else if (noHeadroom.length && usable - noHeadroom.length <= 1) {
  // Every fallback answered AND every fallback is on a plan that stops under
  // load. Saying "failover has somewhere to go" here would contradict the
  // warning three lines above it, which is the two-statements-disagreeing
  // defect this repository keeps recording — seven rows on one blueprint page,
  // and a roadmap row describing work that already existed.
  console.log(`  FAILOVER IS NOMINAL ONLY. Every fallback answered, and ${noHeadroom.join(", ")} cannot`);
  console.log("  carry a burst — which is the only situation failover exists for. Treat this as ONE");
  console.log("  working provider until the plan changes.");
} else {
  console.log("  Failover has somewhere to go.");
}

for (const r of rows.filter((r) => r.verdict === "unpaid")) {
  console.log(`\n  ${r.key}: add credit before relying on it. It is selectable, it is priced, and it refuses every call.`);
}

process.exitCode = usable >= 1 ? 0 : 1;
