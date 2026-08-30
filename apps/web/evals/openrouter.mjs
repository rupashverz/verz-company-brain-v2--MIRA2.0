#!/usr/bin/env node
/**
 * 16.D.1 — the second provider, and the failover it exists for.
 *
 *   npm run eval:openrouter
 *
 * ── WHAT THIS SUITE IS ACTUALLY FOR ─────────────────────────────────────────
 *
 * Not "does the adapter compile". The claim 16.D.1 makes is that a tier now
 * DEGRADES instead of failing, and that claim is about behaviour under an
 * outage — the one condition nobody can observe on a good day. Every section
 * here is built to make the outage real rather than argued about:
 *
 *   §3 makes a REAL call to a REAL model with THIS SYSTEM'S OWN tool schema.
 *      A stubbed provider proves the stub. The whole reason a second adapter is
 *      worth having is that the other vendor's wire format differs in ways you
 *      only find by reading a real response — this one differs in two, and both
 *      were found that way and neither from documentation.
 *
 *   §4 proves what happens to a STREAMED request on an adapter that does not
 *      stream. This adapter deliberately does not (see openrouter.ts for why),
 *      and "it degrades cleanly" is exactly the kind of claim that is true right
 *      up until somebody changes the client. So it is exercised, not asserted.
 *
 *   §5 IS THE ONE THAT MATTERS. A local server stands in for api.moonshot.ai
 *      and answers 503 to everything. The SAME question is then asked twice
 *      through the ordinary `resolveProviderForTier` path, and the second one
 *      has to come back answered — by OpenRouter, on a different vendor's
 *      infrastructure, with no failover code written for this item at all.
 *
 * ── WHY A 503 AND NOT A DEAD PORT ───────────────────────────────────────────
 *
 * Because that is what actually drives the machinery. `coolDown()` is called by
 * the adapter on a 429 or a 5xx; a refused connection is a network error and
 * takes a different branch that never cools anything. A "provider is down" test
 * built on an unreachable host would therefore prove that the reasoner fails,
 * not that it fails OVER — and it would have passed against the old
 * single-provider code, which is the definition of a test with no teeth.
 *
 * ── COSTS REAL MONEY, deliberately, and a bounded amount ────────────────────
 *
 * Three live calls at most, on the cheapest models in the chain. Every one of
 * them reports what it cost, priced through `computeCost` — the same function
 * the ledger uses — so the figure is the real one and not an estimate, and so
 * this suite also proves the new rows are PRICED, which is its own defect
 * (`computeCost` matches on `model_id` with `maybeSingle()`, so a duplicated id
 * across two providers would break costing for both).
 */
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { providerFor, resolveProviderForTier, builtProviders, resetLlmProvider } from "../lib/brain/llm/index.ts";
import { pickModel, invalidateTierModels } from "../lib/brain/llm/registry.ts";
import { createOpenRouterProvider } from "../lib/brain/llm/openrouter.ts";
import { computeCost } from "../lib/brain/cost.ts";

function loadEnvLocal() {
  const env = { ...process.env };
  try {
    for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m && !env[m[1]]) env[m[1]] = m[2].trim();
    }
  } catch {
    // No .env.local — fall back to the real environment.
  }
  return env;
}

const env = loadEnvLocal();
for (const [k, v] of Object.entries(env)) process.env[k] = v;

const url = env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const ref = url.match(/https:\/\/([a-z]+)\./)?.[1];
if (ref !== "jevlmkmfchxuwpuehmgy") {
  console.error(`REFUSING: this spends money against a model. Target is not v2 (got "${ref}"). See CLAUDE.md.`);
  process.exitCode = 2;
  throw new Error("wrong target");
}
const db = createClient(url, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

/* The real base URL, captured before any section moves it. */
const REAL_MOONSHOT_BASE = process.env.MOONSHOT_BASE_URL || "https://api.moonshot.ai/v1";

let failed = 0;
let passed = 0;
const notExercised = [];
let totalCostUsd = 0;

function check(what, ok, detail = "") {
  console.log(`  ${ok ? "pass" : "FAIL"}  ${what}${detail ? ` — ${detail}` : ""}`);
  if (ok) passed++;
  else failed++;
}

/** A claim the current configuration cannot exercise. Reported, never a pass. */
function vacuous(what, why) {
  console.log(`  ....  ${what}\n        NOT EXERCISED: ${why}`);
  notExercised.push(what);
}

/** The same tool surface shape the reasoner sends, small enough to stay cheap. */
const TOOLS = [
  {
    name: "search_clients",
    description: "Find clients by company name, contact person, website domain or email.",
    parameters: {
      type: "object",
      properties: { query: { type: "string", description: "The search text" } },
      required: ["query"],
    },
  },
];

/**
 * THE REAL NINE TOOLS AND THE REAL SYSTEM PROMPT, read out of the source files
 * rather than restated here — see §5b for the defect that made this necessary.
 *
 * PARSED OUT OF SOURCE, NOT IMPORTED. `lib/brain/tools.ts` imports through `@/`
 * path aliases and pulls in the Supabase client, so raw Node cannot load it
 * (that is exactly what `scripts/check-eval-imports.mjs` exists to police, and
 * this file is one of the suites it walks). What §5b needs is the SHAPE AND SIZE
 * of the payload, and the declaration is a plain literal with no interpolation,
 * so slicing it out and evaluating it gives the real thing.
 *
 * A SECOND COPY WOULD HAVE BEEN WORSE THAN USELESS. The whole point of §5b is
 * that the request is the size production sends; a hand-copied array would drift
 * the moment a tool's description changed, and drift DOWNWARD is invisible —
 * the check would go on passing while the payload it tests shrank away from the
 * real one. That is the failure §5b was written to catch, applied to itself.
 */
function readProductionToolSurface() {
  const toolsSrc = readFileSync(new URL("../lib/brain/tools.ts", import.meta.url), "utf8");
  const open = toolsSrc.indexOf("[", toolsSrc.indexOf("export const brainTools: LlmToolDef[] = ["));
  const close = toolsSrc.indexOf("\n];", open);
  const tools = open > 0 && close > open ? (0, eval)("(" + toolsSrc.slice(open, close + 2) + ")") : [];

  const rSrc = readFileSync(new URL("../lib/brain/reasoner.ts", import.meta.url), "utf8");
  const marker = "export const SYSTEM_PROMPT = `";
  const ps = rSrc.indexOf(marker);
  const prompt =
    ps < 0
      ? ""
      : rSrc
          .slice(ps + marker.length, rSrc.indexOf("`;", ps))
          // The only two interpolations, filled with real values so the byte
          // count matches what the model is actually sent.
          .replaceAll("${ASSISTANT_NAME}", "MIRA 2.0")
          .replaceAll("${ASSISTANT_EXPANSION}", "Maintenance Intelligence & Records Assistant");
  return { tools, prompt };
}
const { tools: PRODUCTION_TOOLS, prompt: SYSTEM_PROMPT_APPROX } = readProductionToolSurface();

async function priceIt(label, response) {
  const { costUsd, reason } = await computeCost(db, response.model, response.usage);
  if (typeof costUsd === "number") totalCostUsd += costUsd;
  console.log(
    `        ${label}: ${response.model} · ${response.usage.inputTokens} in / ${response.usage.outputTokens} out · ` +
      (typeof costUsd === "number" ? `$${costUsd.toFixed(6)}` : `UNPRICED (${reason})`)
  );
  return { costUsd, reason };
}

console.log("\nOpenRouter: the second provider and the failover it exists for (16.D.1)\n");

/* ── 1. the wiring ───────────────────────────────────────────────────────── */
console.log("1. the adapter is built and reachable");
{
  const built = builtProviders();
  check("openrouter is in the adapter map", built.includes("openrouter"), built.join(", "));

  let or = null;
  try {
    or = providerFor("openrouter");
  } catch (err) {
    check("providerFor('openrouter') returns an adapter", false, err.message);
  }
  if (or) {
    check("providerFor('openrouter') returns an adapter", or.name === "openrouter", `name=${or.name}`);
    check("case is not significant", providerFor("OpenRouter") === or, "same instance");
    check(
      "modelFor() names a real, current catalogue id for every tier",
      ["cheap", "medium", "strong"].every((t) => /^[a-z0-9-]+\//.test(or.modelFor(t))),
      ["cheap", "medium", "strong"].map((t) => `${t}=${or.modelFor(t)}`).join(" ")
    );
  }

  // 16.0.4's assertion must still hold: an unbuilt provider fails HERE, before
  // a request is built. Adding a second adapter is exactly the change that
  // could accidentally turn this into a silent pass-through.
  let threw = null;
  try {
    providerFor("anthropic");
  } catch (err) {
    threw = err;
  }
  check("providerFor('anthropic') still throws — no adapter written", threw !== null);
  check(
    "…and the message now lists BOTH built adapters, so the operator knows what exists",
    !!threw && /moonshot/.test(threw.message) && /openrouter/.test(threw.message),
    threw ? threw.message.match(/Built adapters: [^.]*/)?.[0] ?? "" : "no error"
  );
}

/* ── 2. the configuration this item registers ────────────────────────────── */
console.log("\n2. the registry offers OpenRouter as a fallback, and only as a fallback");
const { data: orModels, error: orErr } = await db
  .from("models")
  .select("key, model_id, tier, fallback_order, status, supports_tools, min_completion_tokens")
  .eq("provider_key", "openrouter")
  .order("tier")
  .order("fallback_order");
if (orErr) {
  check("read the openrouter models", false, orErr.message);
}
const registered = orModels ?? [];
const ROWS_PRESENT = registered.length > 0;

if (!ROWS_PRESENT) {
  vacuous(
    "OpenRouter models are registered behind Moonshot in every tier",
    "no models row names provider_key='openrouter'. Migration 0153 has not been applied to this database, " +
      "so nothing below can prove failover. Apply it with: npx supabase db push"
  );
} else {
  const { data: provRow } = await db
    .from("model_providers")
    .select("key, status")
    .eq("key", "openrouter")
    .maybeSingle();
  check("the openrouter provider row is active", provRow?.status === "active", `status=${provRow?.status}`);
  console.log(
    `        ${registered.map((m) => `${m.tier}#${m.fallback_order} ${m.model_id}`).join("  ·  ")}`
  );
  check(
    "every OpenRouter model sits at fallback_order 2 or more — Moonshot still answers first",
    registered.every((m) => (m.fallback_order ?? 0) >= 2),
    registered.map((m) => `${m.model_id}=${m.fallback_order}`).join(" ")
  );
  check(
    "every registered OpenRouter model supports tools",
    registered.every((m) => m.supports_tools === true),
    "a model that accepts tools, ignores them and answers from nothing is fluent and sourceless"
  );
  // The distinction 0153 makes deliberately: the floor travels with the model,
  // so the same weights carry it through either route.
  const kimi = registered.filter((m) => m.model_id.includes("kimi"));
  if (kimi.length === 0) {
    vacuous("a reasoning model reached through OpenRouter keeps its completion floor", "no kimi row registered");
  } else {
    check(
      "a reasoning model reached through OpenRouter keeps its completion floor",
      kimi.every((m) => m.min_completion_tokens === 512),
      kimi.map((m) => `${m.model_id}=${m.min_completion_tokens}`).join(" ")
    );
  }

  // THE NORMAL PATH IS UNCHANGED. This is the assertion that says the migration
  // was a configuration change and not a behaviour change wearing its clothes.
  for (const tier of ["cheap", "medium"]) {
    const picked = await pickModel(tier, { needsTools: true });
    check(
      `${tier}: an ordinary request still resolves to Moonshot`,
      picked?.providerKey === "moonshot",
      `${picked?.modelId} (${picked?.providerKey})`
    );
  }
}

/* ── 3. a real call, real tools, real money ──────────────────────────────── */
console.log("\n3. it actually answers — real model, this system's own tool schema");
{
  const provider = createOpenRouterProvider();
  let res = null;
  let err = null;
  const t0 = Date.now();
  try {
    res = await provider.chat({
      messages: [
        { role: "system", content: "You are MIRA, the Verz maintenance assistant. Use the tools to look up real records." },
        { role: "user", content: "What is on file for Beauty Language?" },
      ],
      tools: TOOLS,
      tier: "cheap",
      maxTokens: 512,
      deadlineAt: Date.now() + 60_000,
    });
  } catch (e) {
    err = e;
  }
  const ms = Date.now() - t0;

  check("the call completes without throwing", err === null, err ? String(err.message).slice(0, 140) : `${ms}ms`);
  if (res) {
    check(
      "it asks for a tool rather than answering from nothing",
      res.finishReason === "tool_calls" && res.toolCalls.length > 0,
      `finish=${res.finishReason} calls=${res.toolCalls.map((t) => t.name).join(",") || "none"}`
    );
    check(
      "the tool call is PARSED, not handed back as raw JSON text",
      res.toolCalls.every((t) => t.arguments && typeof t.arguments === "object" && !("__unparsed" in t.arguments)),
      JSON.stringify(res.toolCalls[0]?.arguments ?? {})
    );
    check(
      "it names the model it used, in the form the ledger prices on",
      typeof res.model === "string" && res.model.includes("/"),
      res.model
    );
    check("usage is reported, so the turn is not invisible to the spend cap", res.usage.inputTokens > 0);
    // THE `null` TRAP. OpenRouter returns the `reasoning` KEY on every model,
    // set to literal null on the ones that do not reason — so a presence test
    // reads as "this model reasoned" platform-wide, and `String(value)` yields
    // the four characters "null". `LlmResponse.reasoning` is what the
    // complexity classifier's "content beats reasoning" rule consumes, so that
    // would be feeding it a token no model emitted.
    //
    // DELIBERATELY MODEL-AGNOSTIC. Which model serves this depends on the
    // registry — it is whatever sits first in the cheap chain for THIS
    // provider, and that is a configuration choice a future edit may change.
    // An assertion worded "a non-reasoning model reports no reasoning" would
    // silently stop testing the trap the day the chain reorders onto a
    // reasoning model, while still printing a pass. So the invariant asserted
    // is the one that holds either way: absent, or real text — never the
    // string "null".
    const reasoned = typeof res.reasoning === "string";
    check(
      "reasoning is EITHER absent OR real text — never the literal string \"null\"",
      res.reasoning === undefined || (reasoned && res.reasoning !== "null" && res.reasoning.length > 0),
      `${res.model} ${reasoned ? `reasoned: ${JSON.stringify(res.reasoning.slice(0, 34))}` : "reported no reasoning"}`
    );

    const { costUsd, reason } = await priceIt("call", res);
    if (ROWS_PRESENT) {
      check(
        "the ledger can price it — the model_id resolves to exactly one models row",
        typeof costUsd === "number",
        typeof costUsd === "number" ? `$${costUsd.toFixed(6)}` : `UNPRICED: ${reason}`
      );
    } else {
      vacuous("the ledger can price it", "migration 0153 not applied, so no row carries this model_id");
    }
  }
}

/* ── 4. a streamed request on the failover adapter ───────────────────────── */
/*
 * ── THIS SECTION USED TO ASSERT THE OPPOSITE, AND THAT IS THE POINT ────────
 *
 * Until 16.A.3 it was headed *"a streamed request degrades to blocking, losing
 * the reveal and nothing else"*, and it asserted `chunks.length === 0` — that
 * this adapter accepted a token sink and honestly ignored it. That was a true
 * statement about a real limitation: `moonshot.ts` owned a 120-line streamed
 * body parser, `evals/streaming.mjs` pinned it by matching that ONE file's
 * source text, and the two honest options were a second copy of the parser or
 * moving it and rewriting the suite that guarded it. 16.D.1 could do neither
 * and said so out loud rather than leaving a gap.
 *
 * 16.A.3 is the change that moved the parser. It belongs to the AI SDK now,
 * `lib/brain/llm/ai-sdk.ts` is the one body both adapters configure, and
 * streaming stopped being a per-adapter capability — so this gap closed as a
 * CONSEQUENCE of the swap rather than as extra work.
 *
 * THE SECTION IS RE-AIMED, NOT DELETED. `chunks.length === 0` is now false, and
 * a check that goes red because the system got better is a check that gets
 * deleted or loosened; either way the property stops being guarded. What was
 * always worth guarding is that the CALLER'S CONTRACT holds — a complete answer
 * on the response, a real finish reason, no spurious retraction — and that the
 * deltas are a preview of that answer rather than a second version of it. Those
 * are the assertions below, and they are strictly more than the old ones
 * checked.
 */
console.log("\n4. the failover adapter streams too — and the deltas are a preview, not a second answer");
{
  const provider = createOpenRouterProvider();
  const chunks = [];
  let discards = 0;
  let res = null;
  let err = null;
  try {
    res = await provider.chat({
      messages: [{ role: "user", content: "Reply with exactly: hello there friend" }],
      tier: "cheap",
      maxTokens: 64,
      deadlineAt: Date.now() + 60_000,
      onDelta: (t) => chunks.push(t),
      onDiscard: () => discards++,
    });
  } catch (e) {
    err = e;
  }

  check("supplying onDelta does not break the call", err === null && res !== null, err ? String(err.message).slice(0, 120) : "");
  check(
    "tokens ARRIVE — the failover path is no longer the one channel that cannot show progress",
    chunks.length > 0,
    `${chunks.length} chunk(s)`
  );
  check(
    "the COMPLETE answer still comes back on the response",
    !!res && typeof res.content === "string" && res.content.length > 0,
    JSON.stringify((res?.content ?? "").slice(0, 60))
  );
  check(
    "…and the chunks RECONSTRUCT it exactly — a preview that disagrees with the answer is two answers",
    !!res && chunks.join("") === res.content,
    `assembled ${chunks.join("").length} chars vs content ${(res?.content ?? "").length}`
  );
  check(
    "onDiscard is never called on a round that succeeded first time — there is nothing to retract",
    discards === 0,
    `${discards} discard(s)`
  );
  check(
    "the finish reason is a real one, so the caller cannot mistake this for a truncation",
    res?.finishReason === "stop" || res?.finishReason === "tool_calls",
    `finish=${res?.finishReason}`
  );
  check(
    "usage survives the streamed turn — a streamed answer must not be a free one",
    (res?.usage?.inputTokens ?? 0) > 0 && (res?.usage?.outputTokens ?? 0) > 0,
    // `@openrouter/ai-sdk-provider` sends `stream_options.include_usage`
    // unconditionally, unlike `@ai-sdk/openai-compatible` where it is an opt-in
    // setting that is off by default. Checked anyway: a cheaper-looking channel
    // that is actually just unmeasured is worse than no figure.
    `in=${res?.usage?.inputTokens} out=${res?.usage?.outputTokens}`
  );
  if (res) await priceIt("call", res);

  // The other half of the claim lives in the SSE route and the chat client, and
  // it is the half that would regress silently: if the client ever started
  // rendering assembled deltas instead of `final`, this adapter would go from
  // "no progressive reveal" to "no answer at all", with nothing in this file
  // failing. Asserted from source, the way evals/streaming.mjs asserts its own.
  const routeSrc = readFileSync(new URL("../app/api/brain/ask/route.ts", import.meta.url), "utf8");
  const chatSrc = readFileSync(new URL("../app/chat.tsx", import.meta.url), "utf8");
  check(
    "the SSE route sends a `final` event carrying the whole answer, independent of any delta",
    /send\("final",\s*outcome\.body\)/.test(routeSrc),
    "this is what a non-streaming adapter's answer arrives on"
  );
  check(
    "…and the client takes the answer FROM `final`, not from what the deltas assembled",
    /THE ANSWER IS TAKEN FROM `final`/.test(chatSrc) || /name === "final"/.test(chatSrc),
    "if this ever inverts, a non-streaming adapter stops producing an answer at all"
  );
}

/* ── 5. THE ONE THAT MATTERS: a real cross-provider failover ─────────────── */
console.log("\n5. Moonshot refuses, and the same question is answered anyway");

const brokenMoonshot = createServer((req, res) => {
  // 503, not a closed socket: a 5xx is what drives coolDown(), and a refused
  // connection takes the network-error branch which cools nothing.
  res.writeHead(503, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: { message: "simulated Moonshot outage (16.D.1 eval)" } }));
});
await new Promise((r) => brokenMoonshot.listen(0, "127.0.0.1", r));
const brokenPort = brokenMoonshot.address().port;

if (!ROWS_PRESENT) {
  vacuous(
    "a question that Moonshot refuses is answered by OpenRouter instead",
    "migration 0153 is not applied, so the medium tier has no second provider to fall to. " +
      "Without it this section can only demonstrate the single point of failure 16.D.1 exists to remove."
  );
} else {
  process.env.MOONSHOT_BASE_URL = `http://127.0.0.1:${brokenPort}/v1`;
  resetLlmProvider();
  invalidateTierModels();

  const QUESTION = [
    { role: "system", content: "You are MIRA, the Verz maintenance assistant. Use the tools to look up real records." },
    { role: "user", content: "What is on file for Beauty Language?" },
  ];
  const ask = async () => {
    const provider = await resolveProviderForTier("medium", { needsTools: true });
    let res = null;
    let err = null;
    try {
      res = await provider.chat({
        messages: QUESTION,
        tools: TOOLS,
        tier: "medium",
        maxTokens: 512,
        deadlineAt: Date.now() + 60_000,
      });
    } catch (e) {
      err = e;
    }
    return { provider: provider.name, res, err };
  };

  // FIRST ASK — must reach Moonshot, must fail, must cool the model down.
  const first = await ask();
  check(
    "the first ask is routed to Moonshot, as it always was",
    first.provider === "moonshot",
    `adapter=${first.provider}`
  );
  check(
    "…and it fails, because Moonshot is refusing everything",
    first.err !== null && /503/.test(String(first.err?.message ?? "")),
    String(first.err?.message ?? "no error").slice(0, 90)
  );

  // SECOND ASK — the cooled model is skipped, and the tier's next entry is a
  // different vendor. No code written for this item participates in the choice.
  const second = await ask();
  check(
    "THE SECOND ASK IS ROUTED TO OPENROUTER — the tier fell to its next provider",
    second.provider === "openrouter",
    `adapter=${second.provider}`
  );
  check(
    "…and it ANSWERS, on a vendor that was never reachable before this item",
    second.err === null && second.res !== null && second.res.toolCalls.length > 0,
    second.err
      ? String(second.err.message).slice(0, 110)
      : `finish=${second.res?.finishReason} model=${second.res?.model} calls=${second.res?.toolCalls.map((t) => t.name).join(",")}`
  );
  check(
    "…served by a model id that is demonstrably not the Moonshot one",
    !!second.res && second.res.model !== "kimi-k3" && second.res.model.includes("/"),
    second.res?.model ?? "no response"
  );
  if (second.res) {
    const { costUsd } = await priceIt("failover answer", second.res);
    check(
      "the failover turn is PRICED, so an outage does not become an invisible bill",
      typeof costUsd === "number",
      typeof costUsd === "number" ? `$${costUsd.toFixed(6)}` : "UNPRICED"
    );
  }

  /* ── 5b. THE SAME FAILOVER, ON A REQUEST THE SIZE PRODUCTION ACTUALLY SENDS
   *
   * ── WHY THIS EXISTS: THE CHECKS ABOVE PASSED WHILE THE FAILOVER DID NOT WORK
   *
   * Everything above asks with ONE tool and `maxTokens: 512`. A real reasoner
   * request carries the NINE tools in `lib/brain/tools.ts` (~9.4 KB of JSON
   * schema), the full 5.3 KB `SYSTEM_PROMPT`, and a 4096-token completion
   * budget. Found 2026-08-25 while verifying 16.A.3: under a real request
   * OpenRouter answers **HTTP 402** —
   *
   *   "This request requires more credits, or fewer max_tokens. You requested
   *    up to 4096 tokens, but can only afford 2412."
   *
   * — so the tier falls over to a provider that then refuses, and the person
   * who asked gets a 502. Observed three times in a local corpus run, every
   * time immediately after `[llm/registry] medium: using moonshotai/kimi-k3 —
   * kimi-k3 is busy`.
   *
   * PRE-EXISTING, AND PROVEN SO RATHER THAN ASSUMED. The identical payload was
   * replayed with a raw `fetch` in the exact shape the pre-16.A.3 hand-written
   * adapter built, key order included: also 402. The same request with
   * `max_tokens: 1024` returns 200. So the cause is the ACCOUNT BALANCE, not
   * the adapter, and 16.A.3 neither introduced it nor fixed it.
   *
   * THE LESSON IS THE PAYLOAD SIZE, AND IT IS THIS REPO'S OWN. A failover
   * exercised only on a request SMALLER than production ever sends has not
   * been exercised — the same shape as `larkGet` where "both refusal cases
   * passed first" made a gate that refused everything look like a gate that
   * worked. The remedy is a billing action nobody can take from here, so this
   * is left as a FAILING check rather than papered over: lowering `max_tokens`
   * in code would trade a visible outage for a truncated answer, and a
   * reasoning model truncated mid-thought returns EMPTY content (0093).
   */
  // CP8 FIRST — AN EMPTY PAYLOAD CANNOT CORROBORATE. If the source extraction
  // silently returned nothing, §5b would send a REQUEST SMALLER THAN §5's and
  // pass, reporting that the failover handles production load while proving the
  // opposite. The size is stated on screen so the number can be disbelieved.
  const toolBytes = JSON.stringify(PRODUCTION_TOOLS).length;
  // A FLOOR, NOT AN EXACT COUNT (corrected 2026-08-29). This required exactly
  // 9 tools and started failing when a tenth was added — a suite going red
  // because the system GREW, which is the "fails for the wrong reason" shape
  // CLAUDE.md calls worse than failing for the right one.
  //
  // The assertion only ever needed to prove the payload is production-SIZED,
  // so that §5b cannot pass by sending something smaller than §5 and reporting
  // that the failover handles real load. A floor does that and survives the
  // next tool; an equality tests the tool count, which is not what this
  // section is about.
  check(
    "the production tool surface was actually recovered — a real tool set and prompt, or this section is vacuous",
    PRODUCTION_TOOLS.length >= 9 && toolBytes > 5000 && SYSTEM_PROMPT_APPROX.length > 3000,
    `${PRODUCTION_TOOLS.length} tools, ${toolBytes} bytes of schema, ${SYSTEM_PROMPT_APPROX.length} bytes of prompt`
  );

  const bigAsk = async () => {
    const provider = await resolveProviderForTier("medium", { needsTools: true });
    try {
      const res = await provider.chat({
        messages: [
          { role: "system", content: SYSTEM_PROMPT_APPROX },
          { role: "user", content: "What is on file for Beauty Language?" },
        ],
        tools: PRODUCTION_TOOLS,
        tier: "medium",
        // No `maxTokens`, so the adapter applies its own 4096 default — which
        // is exactly what the reasoner does.
        deadlineAt: Date.now() + 60_000,
      });
      return { res, err: null, provider: provider.name };
    } catch (e) {
      return { res: null, err: e, provider: provider.name };
    }
  };
  const big = await bigAsk();
  check(
    "THE FAILOVER ANSWERS A PRODUCTION-SIZED REQUEST — 9 tools, the real system prompt, a 4096-token budget",
    big.err === null && !!big.res && big.res.toolCalls.length > 0,
    big.err
      ? `${String(big.err.message).slice(0, 150)}` +
        (/402|credits/i.test(String(big.err.message))
          ? "  <<< OPENROUTER IS OUT OF CREDIT. The failover cannot answer a real question until it is topped up; a Moonshot rate-limit becomes a 502 in the meantime. Not a code defect — proven identical on the pre-16.A.3 adapter shape."
          : "")
      : `finish=${big.res?.finishReason} model=${big.res?.model} in=${big.res?.usage.inputTokens}`
  );
  if (big.res) await priceIt("production-sized failover", big.res);
}

/* ── 6. the deadline contract, against a server that never answers ───────── */
//
// Same technique and same reasoning as evals/provider-deadline.mjs: a second
// adapter that quietly lacked a timeout would reintroduce the 15.4.3 defect on
// the one path nobody watches, and asserting the arithmetic would prove my
// arithmetic rather than that the socket closes. No network, no cost.
console.log("\n6. the new adapter honours the request budget, like the old one");
{
  const hung = createServer(() => {
    /* deliberately empty: the socket stays open, no bytes are written */
  });
  await new Promise((r) => hung.listen(0, "127.0.0.1", r));
  process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${hung.address().port}/v1`;
  const provider = createOpenRouterProvider();

  const BUDGET_MS = 3_000;
  const started = Date.now();
  let err = null;
  try {
    await provider.chat({
      messages: [{ role: "user", content: "ping" }],
      tier: "cheap",
      deadlineAt: started + BUDGET_MS,
    });
  } catch (e) {
    err = e;
  }
  const elapsed = Date.now() - started;

  check("a hung provider is abandoned, not waited on", err !== null, `threw after ${elapsed}ms`);
  check(
    "it gives up close to the deadline, not at the platform kill",
    elapsed < BUDGET_MS + 2_000,
    `${elapsed}ms against a ${BUDGET_MS}ms budget`
  );
  check("and not absurdly early, which would mean it never dialled", elapsed >= BUDGET_MS - 500, `${elapsed}ms`);
  check(
    "the retry loop did not multiply the timeout",
    elapsed < BUDGET_MS * 2,
    `three retries of this budget would be ${BUDGET_MS * 3}ms plus backoff`
  );
  check(
    "the failure is an LlmError naming this provider, not a crash inside the adapter",
    err?.constructor?.name === "LlmError" && /\[openrouter\]/.test(String(err?.message ?? "")),
    `${err?.constructor?.name}: ${String(err?.message ?? "").slice(0, 70)}`
  );
  check(
    "it says the budget ran out and names a real number",
    /timed out after [0-9]+ms/i.test(String(err?.message ?? "")) &&
      !/is not defined|undefined|NaN/i.test(String(err?.message ?? "")),
    String(err?.message ?? "").slice(0, 90)
  );
  check("…and marks itself NOT retryable, so a caller cannot loop on it", err?.retryable !== true, `retryable=${String(err?.retryable)}`);

  let err2 = null;
  const t0 = Date.now();
  try {
    await provider.chat({ messages: [{ role: "user", content: "ping" }], tier: "cheap", deadlineAt: Date.now() - 1 });
  } catch (e) {
    err2 = e;
  }
  check(
    "an already-spent budget is refused without dialling",
    err2 !== null && Date.now() - t0 < 500 && /deadline exceeded/i.test(String(err2?.message ?? "")),
    `${Date.now() - t0}ms · ${String(err2?.message ?? "").slice(0, 60)}`
  );

  hung.close();
}

brokenMoonshot.close();
process.env.MOONSHOT_BASE_URL = REAL_MOONSHOT_BASE;

/* ── verdict ─────────────────────────────────────────────────────────────── */
console.log(
  `\n${failed === 0 ? `All ${passed} checks passed` : `${failed} FAILED of ${passed + failed}`}` +
    (notExercised.length ? ` · ${notExercised.length} not exercised` : "")
);
console.log(`Measured spend this run: $${totalCostUsd.toFixed(6)}`);
if (notExercised.length) {
  console.log(
    "A check the configuration cannot exercise is not a check that passed. It is listed\n" +
      "so nobody reads this run as covering it."
  );
}
// process.exitCode, never process.exit(), because a Supabase client is open:
// tearing the loop down under libuv crashes with 0xC0000409 on Windows. Same
// convention as scripts/check-reasoners.mjs.
process.exitCode = failed === 0 ? 0 : 1;
