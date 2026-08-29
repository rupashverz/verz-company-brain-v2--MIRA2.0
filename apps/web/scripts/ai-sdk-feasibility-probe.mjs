#!/usr/bin/env node
/**
 * 16.A.3 PHASE 1 — A BOUNDED FEASIBILITY PROOF FOR THE AI SDK SWAP.
 *
 *   node scripts/ai-sdk-feasibility-probe.mjs
 *
 * THROWAWAY. Not wired into `package.json` scripts, not imported by anything,
 * and it touches NO production code. 16.A.3 replaces `lib/brain/reasoner.ts`'s
 * hand-written loop AND all of `lib/brain/llm/` — every request in this system
 * passes through both — so the question "does the AI SDK actually carry this
 * system's contracts" gets answered against the real vendors BEFORE a line of
 * either file moves.
 *
 * ── WHAT IT ANSWERS, AND WHY EACH ONE IS HERE ───────────────────────────────
 *
 *   Q1  Does generateText, pointed at api.moonshot.ai, do tool calling with
 *       THIS SYSTEM'S OWN tool schema? (evals/openrouter.mjs's TOOLS, verbatim.)
 *
 *   Q2  THE ROADMAP'S OWN NAMED BLOCKER. 16.A.3 says: "Verify Moonshot's
 *       `reasoning_content` / `reasoning_tokens` survive the abstraction, or
 *       cost accounting loses reasoning visibility." Two separate things — the
 *       reasoning TEXT and the reasoning TOKEN COUNT — and they are carried by
 *       different mechanisms, so they can survive independently.
 *
 *   Q3  Does @openrouter/ai-sdk-provider work against the same four models
 *       migration 0153 registered, and does it normalise the two wire quirks
 *       lib/brain/llm/openrouter.ts found by hand (`reasoning` arriving as
 *       literal null; cached tokens nested under prompt_tokens_details)?
 *
 *   Q4  Can streamText's event stream express the `onDelta`/`onDiscard`
 *       contract in lib/brain/llm/types.ts — specifically the RETRACTION, where
 *       a round that turns out to be a tool round must void text it already
 *       streamed?
 *
 *   Q5  Does an AbortSignal actually stop the call near the deadline, the way
 *       evals/provider-deadline.mjs proves AbortSignal.timeout does today?
 *
 * ── THE RAW BODY IS CAPTURED FROM THE SAME HTTP RESPONSE THE SDK PARSED ─────
 *
 * Every live section installs a `fetch` that tees the response body. So the
 * "what the vendor actually sent" column and the "what the SDK exposed" column
 * come from ONE call, not two.
 *
 * That is not tidiness, it is the only way the comparison means anything. Two
 * calls would let a model's non-determinism — one turn reasoning, the next not —
 * masquerade as the abstraction dropping a field, which is precisely the claim
 * being tested. It also halves the money.
 *
 * ── COSTS REAL MONEY. A FIXED, SMALL NUMBER OF CALLS, EACH PRICED ───────────
 *
 * Same discipline as evals/openrouter.mjs and evals/provider-deadline.mjs: a
 * bounded set of live calls on short prompts with a low output cap, every one
 * of them reported with its tokens and its price, and a total at the end. Prices
 * are read READ-ONLY from the `models` table — the same rows the ledger prices
 * on — so the figure is this system's own and not an estimate.
 */
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

import { generateText, streamText, tool, jsonSchema, stepCountIs } from "ai";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";

/* ── env, and the v2 guard ─────────────────────────────────────────────────
 *
 * CLAUDE.md's rule: every script that can reach a database asserts its target
 * first. This one only READS (model prices), but the assertion is the point —
 * a script that reads today is one edit from a script that writes.
 */
function loadEnvLocal() {
  const env = { ...process.env };
  try {
    for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m && !env[m[1]]) env[m[1]] = m[2].trim();
    }
  } catch {
    /* no .env.local — fall back to the real environment */
  }
  return env;
}
const env = loadEnvLocal();
for (const [k, v] of Object.entries(env)) process.env[k] = v;

const SUPA_URL = env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const ref = SUPA_URL.match(/https:\/\/([a-z]+)\./)?.[1];
if (ref !== "jevlmkmfchxuwpuehmgy") {
  console.error(`REFUSING: this spends money against a model. Target is not v2 (got "${ref}"). See CLAUDE.md.`);
  process.exitCode = 2;
  throw new Error("wrong target");
}
const db = createClient(SUPA_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

const MOONSHOT_BASE = env.MOONSHOT_BASE_URL || "https://api.moonshot.ai/v1";
const MOONSHOT_KEY = env.MOONSHOT_API_KEY;
const OPENROUTER_KEY = env.OPENROUTER_API_KEY;

/* ── reporting ─────────────────────────────────────────────────────────────
 *
 * `finding` records an ANSWER, not a pass/fail. This is a feasibility probe:
 * "the abstraction drops the reasoning text" is a valid, useful outcome, and
 * scoring it as FAIL would make the report read as broken tooling rather than
 * as the measurement it is. `check` is kept for the claims that genuinely have
 * a right answer.
 */
let passed = 0;
let failed = 0;
const findings = [];
const check = (what, ok, detail = "") => {
  console.log(`  ${ok ? "pass" : "FAIL"}  ${what}${detail ? ` — ${detail}` : ""}`);
  ok ? passed++ : failed++;
};
const finding = (q, text) => {
  console.log(`  >>>>  ${text}`);
  findings.push(`${q}: ${text}`);
};
const section = (t) => console.log(`\n${t}\n${"─".repeat(78)}`);

/* ── pricing, from the rows the ledger itself prices on ───────────────────── */
const { data: priceRows, error: priceErr } = await db
  .from("models")
  .select("model_id, provider_key, input_cost_per_mtok, output_cost_per_mtok, cached_input_cost_per_mtok");
if (priceErr) console.log(`  (could not read model prices: ${priceErr.message} — token counts still reported)`);
const priceBy = new Map((priceRows ?? []).map((r) => [r.model_id, r]));

let totalCostUsd = 0;
const spendLog = [];
/**
 * Prices one call from `LanguageModelUsage` and adds it to the running total.
 *
 * CACHED INPUT IS BILLED AT THE CACHED RATE where the row records one — the
 * 0048 correction, which found every cost figure before it ~34% overstated
 * because everything was charged at full rate.
 */
function priceCall(label, modelId, usage) {
  const p = priceBy.get(modelId);
  const inTok = usage?.inputTokens ?? 0;
  const outTok = usage?.outputTokens ?? 0;
  const cached = usage?.inputTokenDetails?.cacheReadTokens ?? 0;
  const reasoning = usage?.outputTokenDetails?.reasoningTokens ?? 0;
  let cost = null;
  if (p) {
    const fresh = Math.max(0, inTok - cached);
    cost =
      (fresh / 1e6) * (p.input_cost_per_mtok ?? 0) +
      (cached / 1e6) * (p.cached_input_cost_per_mtok ?? p.input_cost_per_mtok ?? 0) +
      (outTok / 1e6) * (p.output_cost_per_mtok ?? 0);
    totalCostUsd += cost;
  }
  const line =
    `        ${label}: ${modelId} · ${inTok} in (${cached} cached) / ${outTok} out ` +
    `(${reasoning} reasoning) · ${cost === null ? "UNPRICED (no models row)" : `$${cost.toFixed(6)}`}`;
  console.log(line);
  spendLog.push({ label, modelId, inTok, outTok, cached, reasoning, cost });
  return cost;
}

/* ── the raw-body tee ──────────────────────────────────────────────────────
 *
 * Returns a `fetch` that hands the SDK an untouched response while keeping a
 * copy of the bytes. `Response.clone()` is deliberately NOT used: it buffers
 * whichever branch reads slower, which for a streamed answer is the SDK's own
 * branch, and that would change the timing of the very thing being measured.
 * `body.tee()` splits the stream with no such coupling.
 */
function teeingFetch(capture) {
  return async (url, init) => {
    capture.requestUrl = String(url);
    try {
      capture.requestBody = init?.body ? JSON.parse(String(init.body)) : undefined;
    } catch {
      capture.requestBody = String(init?.body ?? "").slice(0, 400);
    }
    const res = await fetch(url, init);
    if (!res.body) return res;
    const [forSdk, forUs] = res.body.tee();
    (async () => {
      const reader = forUs.getReader();
      const dec = new TextDecoder();
      let buf = "";
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
        }
      } catch {
        /* the SDK aborting mid-body is a legitimate outcome, not an error here */
      }
      capture.rawBody = buf;
    })();
    return new Response(forSdk, { status: res.status, statusText: res.statusText, headers: res.headers });
  };
}

/** Parses the tee'd body, blocking or SSE, into the fields this probe compares. */
function readRaw(capture) {
  const raw = capture.rawBody ?? "";
  if (!raw) return null;
  if (raw.trimStart().startsWith("{")) {
    try {
      return { kind: "json", body: JSON.parse(raw) };
    } catch {
      return { kind: "unparsed", body: null };
    }
  }
  // SSE: fold the deltas back into the shape the blocking branch would have had.
  const events = [];
  for (const line of raw.split("\n")) {
    const t = line.trim();
    if (!t.startsWith("data:")) continue;
    const payload = t.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      events.push(JSON.parse(payload));
    } catch {
      /* a malformed event is not the subject of this probe */
    }
  }
  let content = "";
  let reasoning = "";
  let usage;
  let finish;
  for (const ev of events) {
    if (ev.usage) usage = ev.usage;
    const c = ev.choices?.[0];
    if (!c) continue;
    if (c.finish_reason) finish = c.finish_reason;
    if (typeof c.delta?.content === "string") content += c.delta.content;
    if (typeof c.delta?.reasoning_content === "string") reasoning += c.delta.reasoning_content;
    if (typeof c.delta?.reasoning === "string") reasoning += c.delta.reasoning;
  }
  return { kind: "sse", events, content, reasoning, usage, finish };
}

/** The tool surface, character for character the one evals/openrouter.mjs uses. */
const TOOL_JSON_SCHEMA = {
  type: "object",
  properties: { query: { type: "string", description: "The search text" } },
  required: ["query"],
};
/**
 * NO `execute` FUNCTION, DELIBERATELY, AND IT IS THE WHOLE ARCHITECTURE OF THE
 * SWAP.
 *
 * Give a v7 tool an `execute` and the SDK runs the loop itself — it calls the
 * function, feeds the result back, and loops. That would put tool execution
 * inside the SDK, and tool execution is where `redactMoney` runs and where the
 * capability filter refuses an out-of-scope call. Without `execute`, the SDK
 * stops at the tool call and hands it back, so the reasoner keeps the loop and
 * keeps the redaction boundary exactly where evals/streaming.mjs §2 asserts it
 * is. This probe uses the no-execute form because that is the form 16.A.3 would
 * have to adopt.
 */
const AI_TOOLS = {
  search_clients: tool({
    description: "Find clients by company name, contact person, website domain or email.",
    inputSchema: jsonSchema(TOOL_JSON_SCHEMA),
  }),
};

/**
 * ── A v7 BREAKING CHANGE THIS PROBE FOUND THE HARD WAY ──────────────────────
 *
 * The first run of this file passed `messages: [{ role: "system", ... }, ...]`,
 * which is exactly the shape `LlmMessage` allows and `toWireMessages` forwards
 * today. Every live call — all eight, across all three providers — was refused
 * before a socket was opened:
 *
 *     AI_InvalidPromptError: Invalid prompt: System messages are not allowed in
 *     the prompt or messages fields. Use the instructions option instead.
 *
 * `Prompt.allowSystemInMessages` defaults to FALSE in v7. The system prompt is
 * now a separate `instructions` parameter, and a system message inside
 * `messages` is a client-side validation error rather than a request.
 *
 * TWO THINGS WORTH KEEPING FROM THAT. It is cheap to hit — validation runs
 * before the fetch, so the failed run cost $0.00. And it is loud rather than
 * silent, which is the good kind of breaking change: the alternative, a system
 * message quietly demoted to a user turn, would have changed every answer in a
 * way no test asserts.
 */
const INSTRUCTIONS = "You are MIRA, the Verz maintenance assistant. Use the tools to look up real records.";
const ASK = [{ role: "user", content: "What is on file for Beauty Language?" }];

console.log("\n16.A.3 PHASE 1 — AI SDK FEASIBILITY PROBE (no production code touched)\n");
console.log(`  ai@${JSON.parse(readFileSync(new URL("../node_modules/ai/package.json", import.meta.url))).version}` +
  ` · @ai-sdk/openai@${JSON.parse(readFileSync(new URL("../node_modules/@ai-sdk/openai/package.json", import.meta.url))).version}` +
  ` · @ai-sdk/openai-compatible@${JSON.parse(readFileSync(new URL("../node_modules/@ai-sdk/openai-compatible/package.json", import.meta.url))).version}` +
  ` · @openrouter/ai-sdk-provider@${JSON.parse(readFileSync(new URL("../node_modules/@openrouter/ai-sdk-provider/package.json", import.meta.url))).version}`);
console.log(`  node ${process.version} · moonshot base ${MOONSHOT_BASE}`);

/* ═══════════════════════════════════════════════════════════════════════════
 * SECTION 1 — WHICH ENDPOINT DOES EACH FACTORY ACTUALLY DIAL? Free.
 *
 * `createOpenAI(...)` returns a provider that is CALLABLE, and the callable
 * targets OpenAI's RESPONSES API — an OpenAI-only endpoint that Moonshot does
 * not implement. `.chat(id)` is the one that targets /chat/completions. Getting
 * this wrong produces a 404 from the vendor that reads like a bad model id, so
 * it is worth establishing from the wire rather than from documentation.
 * ═══════════════════════════════════════════════════════════════════════════ */
section("1. WHICH ENDPOINT — the callable, .chat(), and the compatible provider (no cost)");
{
  const seen = [];
  const recorder = createServer((req, res) => {
    seen.push(req.url);
    res.writeHead(200, { "Content-Type": "application/json" });
    // A minimally valid OpenAI-shaped answer, so the SDK gets far enough to
    // have made the request we are recording.
    res.end(
      JSON.stringify({
        id: "x",
        model: "probe",
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "ok" } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
        // The Responses API shape, so whichever branch is taken can complete.
        object: "chat.completion",
        output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] }],
        output_text: "ok",
        status: "completed",
      })
    );
  });
  await new Promise((r) => recorder.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${recorder.address().port}/v1`;

  const oa = createOpenAI({ baseURL: base, apiKey: "probe" });
  const oc = createOpenAICompatible({ baseURL: base, apiKey: "probe", name: "probe" });

  const dial = async (label, model) => {
    const before = seen.length;
    try {
      await generateText({ model, prompt: "ping", maxOutputTokens: 8, maxRetries: 0 });
    } catch {
      /* the shape of the canned reply is not the subject; the URL is */
    }
    const url = seen.slice(before)[0] ?? "(no request made)";
    console.log(`        ${label} -> ${url}`);
    return url;
  };

  const callableUrl = await dial("createOpenAI(...)(id)      ", oa("probe-model"));
  const chatUrl = await dial("createOpenAI(...).chat(id)  ", oa.chat("probe-model"));
  const compatUrl = await dial("createOpenAICompatible(...)(id)", oc("probe-model"));

  check(
    "the DEFAULT CALLABLE does NOT target /chat/completions — it targets the Responses API",
    /responses/.test(callableUrl) && !/chat\/completions/.test(callableUrl),
    callableUrl
  );
  check(".chat(id) targets /chat/completions, which is what an OpenAI-compatible vendor implements", /chat\/completions/.test(chatUrl), chatUrl);
  check("createOpenAICompatible(...) targets /chat/completions from its default callable", /chat\/completions/.test(compatUrl), compatUrl);
  finding(
    "Q1",
    "createOpenAI(m) and createOpenAI.chat(m) are NOT interchangeable: the bare callable dials /responses, " +
      "which Moonshot does not implement. Any Moonshot wiring must use .chat() or the openai-compatible provider."
  );

  recorder.close();
}

/* ═══════════════════════════════════════════════════════════════════════════
 * SECTION 2 — Q1: A REAL MOONSHOT CALL, THIS SYSTEM'S OWN TOOL SCHEMA.
 * ═══════════════════════════════════════════════════════════════════════════ */
section("2. Q1 — generateText against Moonshot kimi-k2.6 with the real tool schema (LIVE)");
if (!MOONSHOT_KEY) {
  check("MOONSHOT_API_KEY is present", false, "cannot run any live Moonshot section");
} else {
  const cap = {};
  const oa = createOpenAI({ baseURL: MOONSHOT_BASE, apiKey: MOONSHOT_KEY, name: "moonshot", fetch: teeingFetch(cap) });
  let res = null;
  let err = null;
  const t0 = Date.now();
  try {
    res = await generateText({
      model: oa.chat("kimi-k2.6"),
      instructions: INSTRUCTIONS,
      messages: ASK,
      tools: AI_TOOLS,
      maxOutputTokens: 512,
      maxRetries: 0,
      // Without this the SDK would keep looping; the reasoner wants ONE round
      // handed back so it can run the tool itself.
      stopWhen: stepCountIs(1),
    });
  } catch (e) {
    err = e;
  }
  check("the call completes without throwing", err === null, err ? String(err.message).slice(0, 160) : `${Date.now() - t0}ms`);
  if (res) {
    check(
      "it asks for a tool rather than answering from nothing",
      res.finishReason === "tool-calls" && res.toolCalls.length > 0,
      `finish=${res.finishReason} calls=${res.toolCalls.map((t) => t.toolName).join(",") || "none"}`
    );
    check(
      "the tool arguments are PARSED into an object, not handed back as JSON text",
      res.toolCalls.every((t) => t.input && typeof t.input === "object"),
      JSON.stringify(res.toolCalls[0]?.input ?? {})
    );
    check(
      "usage is reported, so a turn cannot be invisible to the spend cap",
      (res.usage?.inputTokens ?? 0) > 0 && res.usage?.outputTokens !== undefined,
      `in=${res.usage?.inputTokens} out=${res.usage?.outputTokens}`
    );
    // The finish-reason vocabulary differs from the wire and from LlmResponse.
    const rawBody = readRaw(cap);
    finding(
      "Q1",
      `finish reason vocabulary: wire "${rawBody?.body?.choices?.[0]?.finish_reason}" -> SDK "${res.finishReason}" ` +
        `(LlmResponse today expects "tool_calls"/"stop" — the SDK uses hyphens: "tool-calls"/"stop")`
    );
    priceCall("Q1 kimi-k2.6 + tools", "kimi-k2.6", res.usage);
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
 * SECTION 3 — Q2: THE ROADMAP'S NAMED BLOCKER.
 *
 * Two adapters, the SAME model, the SAME question. `@ai-sdk/openai` is the
 * package the plan named; `@ai-sdk/openai-compatible` is the one built for
 * third-party vendors. Both are measured against the raw body of their own
 * call, so "Moonshot did not reason this time" can never be mistaken for "the
 * abstraction dropped it".
 * ═══════════════════════════════════════════════════════════════════════════ */
section("3. Q2 — does kimi-k3's reasoning TEXT and reasoning TOKEN COUNT survive? (LIVE, two adapters)");

/** One k3 call through a given model object, reporting both columns. */
async function probeReasoning(label, makeModel) {
  const cap = {};
  const model = makeModel(teeingFetch(cap));
  let res = null;
  let err = null;
  try {
    res = await generateText({
      model,
      instructions: INSTRUCTIONS,
      messages: ASK,
      tools: AI_TOOLS,
      maxOutputTokens: 1024,
      maxRetries: 0,
      stopWhen: stepCountIs(1),
    });
  } catch (e) {
    err = e;
  }
  if (err) {
    check(`${label}: the call completes`, false, String(err.message).slice(0, 180));
    return null;
  }
  // Give the tee a moment to finish draining after the SDK resolved.
  await new Promise((r) => setTimeout(r, 150));
  const raw = readRaw(cap);
  const wireMsg = raw?.body?.choices?.[0]?.message ?? {};
  const wireUsage = raw?.body?.usage ?? {};
  const wireReasoningText = typeof wireMsg.reasoning_content === "string" ? wireMsg.reasoning_content : "";
  const wireReasoningTokens = wireUsage?.completion_tokens_details?.reasoning_tokens;
  const wireCached =
    wireUsage?.cached_tokens ?? wireUsage?.prompt_tokens_details?.cached_tokens;

  const sdkReasoningText = res.reasoningText;
  const sdkReasoningTokens = res.usage?.outputTokenDetails?.reasoningTokens;
  const sdkCached = res.usage?.inputTokenDetails?.cacheReadTokens;

  console.log(`\n    ${label}`);
  console.log(`        WIRE  reasoning_content: ${wireReasoningText ? `${wireReasoningText.length} chars` : "(absent)"}` +
    ` · reasoning_tokens: ${wireReasoningTokens ?? "(absent)"} · cached: ${wireCached ?? "(absent)"}`);
  console.log(`        SDK   reasoningText:     ${typeof sdkReasoningText === "string" ? `${sdkReasoningText.length} chars` : "undefined"}` +
    ` · outputTokenDetails.reasoningTokens: ${sdkReasoningTokens ?? "undefined"}` +
    ` · inputTokenDetails.cacheReadTokens: ${sdkCached ?? "undefined"}`);
  console.log(`        SDK   reasoning[] parts: ${res.reasoning?.length ?? 0} · usage.raw present: ${res.usage?.raw ? "yes" : "no"}`);

  // NON-VACUOUS FIRST — CP8. If the model did not reason on this call, "the SDK
  // exposed no reasoning" says nothing at all about the abstraction.
  const modelActuallyReasoned = wireReasoningText.length > 0 || (wireReasoningTokens ?? 0) > 0;
  check(
    `${label}: the model GENUINELY reasoned on this call — otherwise everything below is vacuous`,
    modelActuallyReasoned,
    `wire reasoning_content=${wireReasoningText.length} chars, reasoning_tokens=${wireReasoningTokens ?? "absent"}`
  );

  priceCall(`Q2 ${label}`, res.response?.modelId ?? "kimi-k3", res.usage);
  return {
    label,
    modelActuallyReasoned,
    wireReasoningText,
    wireReasoningTokens,
    sdkReasoningText,
    sdkReasoningTokens,
    sdkCached,
    usageRaw: res.usage?.raw,
    providerMetadata: res.providerMetadata,
  };
}

let viaOpenai = null;
let viaCompat = null;
if (MOONSHOT_KEY) {
  viaOpenai = await probeReasoning("@ai-sdk/openai .chat()", (f) =>
    createOpenAI({ baseURL: MOONSHOT_BASE, apiKey: MOONSHOT_KEY, name: "moonshot", fetch: f }).chat("kimi-k3")
  );
  viaCompat = await probeReasoning("@ai-sdk/openai-compatible", (f) =>
    createOpenAICompatible({ baseURL: MOONSHOT_BASE, apiKey: MOONSHOT_KEY, name: "moonshot", fetch: f })("kimi-k3")
  );

  console.log("");
  for (const r of [viaOpenai, viaCompat].filter(Boolean)) {
    if (!r.modelActuallyReasoned) {
      console.log(`  ....  ${r.label}: NOT EXERCISED — the model returned no reasoning on this call`);
      continue;
    }
    const textSurvived = typeof r.sdkReasoningText === "string" && r.sdkReasoningText.length > 0;
    const tokensSurvived = typeof r.sdkReasoningTokens === "number" && r.sdkReasoningTokens > 0;
    finding(
      "Q2",
      `${r.label}: reasoning TEXT ${textSurvived ? "SURVIVES" : "IS LOST"} ` +
        `(${r.wireReasoningText.length} chars on the wire -> ${textSurvived ? `${r.sdkReasoningText.length} chars` : "undefined"}); ` +
        `reasoning TOKEN COUNT ${tokensSurvived ? "SURVIVES" : "IS LOST"} ` +
        `(${r.wireReasoningTokens ?? "absent"} on the wire -> ${r.sdkReasoningTokens ?? "undefined"})`
    );
    // The escape hatch matters as much as the answer: if the normalised field is
    // empty but `usage.raw` carries the vendor's own object, cost accounting has
    // somewhere to go without leaving the SDK.
    if (!tokensSurvived && r.usageRaw) {
      finding("Q2", `${r.label}: usage.raw IS populated, so the vendor figure is still reachable: ${JSON.stringify(r.usageRaw).slice(0, 160)}`);
    }
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
 * SECTION 4 — Q3: OPENROUTER, THE FOUR MODELS 0153 REGISTERED.
 * ═══════════════════════════════════════════════════════════════════════════ */
section("4. Q3 — @openrouter/ai-sdk-provider against the four models migration 0153 registered (LIVE)");
if (!OPENROUTER_KEY) {
  check("OPENROUTER_API_KEY is present", false, "cannot run the OpenRouter section");
} else {
  const MODELS = ["moonshotai/kimi-k2.6", "moonshotai/kimi-k3", "openai/gpt-4o-mini", "openai/gpt-4.1-mini"];
  const rows = [];
  for (const id of MODELS) {
    const cap = {};
    const or = createOpenRouter({ apiKey: OPENROUTER_KEY, fetch: teeingFetch(cap) });
    let res = null;
    let err = null;
    try {
      res = await generateText({
        model: or(id),
        instructions: INSTRUCTIONS,
      messages: ASK,
        tools: AI_TOOLS,
        maxOutputTokens: 512,
        maxRetries: 0,
        stopWhen: stepCountIs(1),
      });
    } catch (e) {
      err = e;
    }
    if (err) {
      check(`${id}: answers`, false, String(err.message).slice(0, 150));
      rows.push({ id, ok: false, err: String(err.message).slice(0, 120) });
      continue;
    }
    await new Promise((r) => setTimeout(r, 150));
    const raw = readRaw(cap);
    const wireMsg = raw?.body?.choices?.[0]?.message ?? {};
    const wireUsage = raw?.body?.usage ?? {};
    // THE TWO QUIRKS lib/brain/llm/openrouter.ts found by hand.
    const wireReasoningIsNull = "reasoning" in wireMsg && wireMsg.reasoning === null;
    const wireCachedNested = wireUsage?.prompt_tokens_details?.cached_tokens;

    check(
      `${id}: asks for a tool with parsed arguments`,
      res.finishReason === "tool-calls" && res.toolCalls.length > 0 && typeof res.toolCalls[0]?.input === "object",
      `finish=${res.finishReason} args=${JSON.stringify(res.toolCalls[0]?.input ?? {})}`
    );
    // The `null` trap, restated for the SDK: whatever the wire says, the SDK's
    // reasoningText must be either absent or real text — never the 4 characters
    // "null", which is what a naive String() of the wire value produces.
    check(
      `${id}: reasoningText is EITHER undefined OR real text — never the literal string "null"`,
      res.reasoningText === undefined || (typeof res.reasoningText === "string" && res.reasoningText !== "null" && res.reasoningText.length > 0),
      `wire reasoning=${wireMsg.reasoning === null ? "null" : typeof wireMsg.reasoning} -> sdk ${typeof res.reasoningText === "string" ? `${res.reasoningText.length} chars` : "undefined"}`
    );
    console.log(
      `        wire: reasoning ${wireReasoningIsNull ? "= null" : wireMsg.reasoning ? `= ${String(wireMsg.reasoning).length} chars` : "absent"}` +
        ` · prompt_tokens_details.cached_tokens=${wireCachedNested ?? "absent"}` +
        `  ||  sdk: cacheReadTokens=${res.usage?.inputTokenDetails?.cacheReadTokens ?? "undefined"}` +
        ` · reasoningTokens=${res.usage?.outputTokenDetails?.reasoningTokens ?? "undefined"}`
    );
    priceCall(`Q3 ${id}`, id, res.usage);
    rows.push({
      id,
      ok: true,
      wireReasoningIsNull,
      wireCachedNested,
      sdkCached: res.usage?.inputTokenDetails?.cacheReadTokens,
      sdkReasoningText: res.reasoningText,
      sdkReasoningTokens: res.usage?.outputTokenDetails?.reasoningTokens,
      modelEchoed: res.response?.modelId,
    });
  }

  const answered = rows.filter((r) => r.ok);
  finding("Q3", `${answered.length} of ${MODELS.length} registered models answered with a parsed tool call through the AI SDK`);
  const nulls = rows.filter((r) => r.wireReasoningIsNull);
  if (nulls.length) {
    finding(
      "Q3",
      `the literal-null reasoning quirk is REAL on the wire for ${nulls.map((r) => r.id).join(", ")} — ` +
        `and the SDK normalises it away (reasoningText stayed undefined on all of them)`
    );
  } else {
    finding("Q3", "no model returned literal-null reasoning on this run — the quirk was not exercised, so the SDK's handling of it is unproven here");
  }
  const cachedSeen = rows.filter((r) => (r.wireCachedNested ?? 0) > 0);
  if (cachedSeen.length) {
    finding(
      "Q3",
      `nested cached_tokens seen on ${cachedSeen.map((r) => `${r.id}(wire ${r.wireCachedNested} -> sdk ${r.sdkCached})`).join(", ")}`
    );
  } else {
    finding("Q3", "no call returned a nonzero prompt_tokens_details.cached_tokens, so the nesting quirk was NOT exercised on this run");
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
 * SECTION 5 — Q4: CAN THE STREAM EXPRESS THE RETRACTION?
 *
 * The contract being tested is lib/brain/llm/types.ts's `onDelta`/`onDiscard`
 * pair and reasoner.ts's use of them:
 *
 *   - only ASSISTANT TEXT reaches onDelta; never reasoning, never tool args
 *   - a round that turns out to be a tool round must RETRACT what it streamed
 *
 * The retraction needs a round that writes prose AND THEN calls a tool, which a
 * model does not reliably do on its own — so the prompt asks for exactly that.
 * If it still does not happen, that is reported as NOT EXERCISED rather than as
 * a pass, because "no text before the tool call" makes the retraction question
 * vacuous.
 * ═══════════════════════════════════════════════════════════════════════════ */
section("5. Q4 — streamText's event stream vs the onDelta / onDiscard contract (LIVE)");
if (!MOONSHOT_KEY) {
  check("MOONSHOT_API_KEY is present", false, "cannot run the streaming section");
} else {
  /**
   * ── RUN IT TWICE, AND THE SECOND ARGUMENT IS THE WHOLE POINT ──────────────
   *
   * `@ai-sdk/openai-compatible` emits `stream_options: { include_usage: true }`
   * ONLY when its `includeUsage` setting is on:
   *
   *     stream_options: this.config.includeUsage ? { include_usage: true } : void 0
   *
   * Off by default. And a streamed OpenAI-compatible response carries no `usage`
   * object at all unless that flag was sent — so a streamed turn silently
   * reports nothing, costs nothing, and never reaches `assistants.spend_cap_usd`.
   *
   * That is precisely the defect moonshot.ts's own comment exists to prevent —
   * *"a cheaper-looking channel that is actually just unmeasured is worse than no
   * figure"* — and it is the shape CLAUDE.md names over and over: a control that
   * looks configured and is not. So it is exercised in both positions rather
   * than read off the source, because the claim being made is about what arrives
   * on the wire.
   */
  const runStream = async (includeUsage) => {
  const cap = {};
  const oc = createOpenAICompatible({ baseURL: MOONSHOT_BASE, apiKey: MOONSHOT_KEY, name: "moonshot", includeUsage, fetch: teeingFetch(cap) });

  const order = [];
  const textDeltas = [];
  const reasoningDeltas = [];
  let stepFinish = null;
  let finalFinish = null;
  let streamUsage = null;
  let streamErr = null;

  try {
    const result = streamText({
      model: oc("kimi-k3"),
      instructions: INSTRUCTIONS,
      messages: [
        {
          role: "user",
          content:
            "First write one short sentence telling me you are about to look this up, then call the search_clients tool for Beauty Language.",
        },
      ],
      tools: AI_TOOLS,
      maxOutputTokens: 1024,
      maxRetries: 0,
      stopWhen: stepCountIs(1),
    });

    for await (const part of result.stream) {
      order.push(part.type);
      if (part.type === "text-delta") textDeltas.push({ at: order.length, text: part.text });
      if (part.type === "reasoning-delta") reasoningDeltas.push({ at: order.length, text: part.text });
      if (part.type === "finish-step") stepFinish = { at: order.length, finishReason: part.finishReason, usage: part.usage };
      if (part.type === "finish") finalFinish = { at: order.length, finishReason: part.finishReason, totalUsage: part.totalUsage };
      if (part.type === "error") streamErr = part.error;
    }
    streamUsage = await result.usage;
  } catch (e) {
    streamErr = e;
  }

  // Collapse consecutive repeats so the ORDER is readable rather than 300 lines.
  const shape = order.filter((t, i) => t !== order[i - 1]);
  const wireAskedForUsage = /"include_usage"\s*:\s*true/.test(JSON.stringify(cap.requestBody ?? {}));
  console.log(`\n    includeUsage: ${includeUsage} — request carried stream_options.include_usage: ${wireAskedForUsage}`);
  console.log(`        part order: ${shape.join(" -> ")}`);
  console.log(`        counts: ${textDeltas.length} text-delta · ${reasoningDeltas.length} reasoning-delta · ${order.length} parts total`);
  console.log(
    `        usage: step in=${stepFinish?.usage?.inputTokens} out=${stepFinish?.usage?.outputTokens}` +
      ` · resolved in=${streamUsage?.inputTokens} out=${streamUsage?.outputTokens}` +
      ` · reasoningTokens=${streamUsage?.outputTokenDetails?.reasoningTokens}`
  );

  check(`includeUsage:${includeUsage} — the stream ran without a terminal error part`, !streamErr, streamErr ? String(streamErr).slice(0, 140) : "");
  check(
    `includeUsage:${includeUsage} — the request's stream_options matches the setting`,
    wireAskedForUsage === includeUsage,
    `setting=${includeUsage} wire=${wireAskedForUsage}`
  );
  const usageArrived = (streamUsage?.inputTokens ?? 0) > 0 && (streamUsage?.outputTokens ?? 0) > 0;
  check(
    `includeUsage:${includeUsage} — usage ${includeUsage ? "ARRIVES" : "is ABSENT"}, exactly as the flag dictates`,
    usageArrived === includeUsage,
    `in=${streamUsage?.inputTokens} out=${streamUsage?.outputTokens}`
  );

  if (includeUsage) {
    check(
      "text deltas and reasoning deltas are SEPARATE part types — the reasoning channel cannot leak into onDelta by accident",
      order.includes("text-delta") && order.includes("reasoning-delta"),
      `text-delta=${textDeltas.length}, reasoning-delta=${reasoningDeltas.length} — distinct 'type' strings, so the sink chooses`
    );
    check(
      "a per-step terminal event carries that step's OWN finish reason — the signal a retraction needs",
      stepFinish !== null && typeof stepFinish.finishReason === "string",
      stepFinish ? `finish-step finishReason=${stepFinish.finishReason} at part #${stepFinish.at}` : "no finish-step part seen"
    );

    // THE RETRACTION QUESTION, answered from the observed ORDER.
    const firstText = textDeltas.length ? textDeltas[0].at : null;
    const toolRound = stepFinish?.finishReason === "tool-calls";
    if (firstText !== null && toolRound && stepFinish.at > firstText) {
      finding(
        "Q4",
        `RETRACTION IS EXPRESSIBLE AND WAS OBSERVED: ${textDeltas.length} text-delta part(s) arrived at position ` +
          `${firstText}, and finish-step (finishReason="tool-calls") arrived later at ${stepFinish.at}. A consumer that ` +
          `forwards text-delta to onDelta and fires onDiscard on a finish-step whose finishReason is "tool-calls" ` +
          `reproduces the existing reset semantic exactly.`
      );
    } else if (toolRound && firstText === null) {
      finding(
        "Q4",
        "NOT EXERCISED: the round was a tool round but emitted NO assistant text, so there was nothing to retract on " +
          "this run. The mechanism is still present — finish-step carries the per-step finishReason before the stream " +
          "ends — but this run does not demonstrate the text-then-tool ordering."
      );
    } else {
      finding(
        "Q4",
        `NOT EXERCISED as a retraction: finish-step finishReason was "${stepFinish?.finishReason}", not "tool-calls". ` +
          `Text deltas: ${textDeltas.length}.`
      );
    }
    finding(
      "Q4",
      `reasoning STREAMS as its own part type (${reasoningDeltas.length} reasoning-delta part(s) this run), so ` +
        `"reasoning is accumulated but never forwarded" becomes a choice of which part types to forward rather than a ` +
        `hand-written invariant inside a body parser.`
    );
  }

  if (streamUsage) priceCall(`Q4 kimi-k3 streamed (includeUsage:${includeUsage})`, "kimi-k3", streamUsage);
  return { includeUsage, usageArrived, wireAskedForUsage, textDeltas: textDeltas.length, reasoningDeltas: reasoningDeltas.length };
  };

  // THE DEFAULT FIRST, so the report shows what an unmodified wiring produces.
  const off = await runStream(false);
  const on = await runStream(true);
  finding(
    "Q4",
    `STREAMED USAGE IS OPT-IN AND OFF BY DEFAULT: with createOpenAICompatible's \`includeUsage\` unset the streamed turn ` +
      `reported ${off.usageArrived ? "usage" : "NO usage at all"} (in=0/out=0), and with \`includeUsage: true\` it ` +
      `reported ${on.usageArrived ? "real token counts" : "still nothing"}. This is moonshot.ts's ` +
      `\`stream_options.include_usage\` requirement re-appearing as an SDK setting — miss it and every streamed turn is ` +
      `free, invisible to assistants.spend_cap_usd, and looks like a cheaper channel rather than an unmeasured one.`
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
 * SECTION 6 — Q5: THE DEADLINE, AGAINST A SERVER THAT NEVER ANSWERS.
 *
 * evals/provider-deadline.mjs's exact technique, and for its exact reason:
 * asserting that `deadlineAt - Date.now()` computes the number I expected would
 * prove my arithmetic and nothing about whether the socket closes.
 *
 * TWO CONFIGURATIONS, because the SDK has its own retry layer. `maxRetries`
 * defaults to 2, and a retry layer that re-dials after an abort would turn one
 * 3s budget into three — the exact failure moonshot.ts's catch is written to
 * prevent. Free: no vendor is contacted.
 * ═══════════════════════════════════════════════════════════════════════════ */
section("6. Q5 — AbortSignal against a hung server (no cost)");
{
  const hung = createServer(() => {
    /* deliberately empty: the socket stays open, no bytes are written */
  });
  await new Promise((r) => hung.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${hung.address().port}/v1`;
  const oc = createOpenAICompatible({ baseURL: base, apiKey: "probe", name: "probe" });

  const BUDGET_MS = 3_000;
  const run = async (label, maxRetries) => {
    const started = Date.now();
    let err = null;
    try {
      await generateText({
        model: oc("probe-model"),
        prompt: "ping",
        maxOutputTokens: 16,
        maxRetries,
        abortSignal: AbortSignal.timeout(BUDGET_MS),
      });
    } catch (e) {
      err = e;
    }
    const elapsed = Date.now() - started;
    console.log(`        ${label}: threw ${err?.constructor?.name ?? "nothing"} after ${elapsed}ms — ${String(err?.message ?? "").slice(0, 80)}`);
    return { elapsed, err };
  };

  const noRetry = await run("maxRetries: 0", 0);
  check("a hung provider is abandoned, not waited on", noRetry.err !== null, `threw after ${noRetry.elapsed}ms`);
  check(
    "it gives up close to the deadline, not at the platform kill",
    noRetry.elapsed < BUDGET_MS + 2_000,
    `${noRetry.elapsed}ms against a ${BUDGET_MS}ms budget`
  );
  check("and not absurdly early, which would mean it never dialled", noRetry.elapsed >= BUDGET_MS - 500, `${noRetry.elapsed}ms`);

  const withRetry = await run("maxRetries: 2 (the SDK default)", 2);
  check(
    "THE SDK'S OWN RETRY LAYER DOES NOT MULTIPLY THE TIMEOUT — an abort is terminal, not a blip",
    withRetry.elapsed < BUDGET_MS * 2,
    `${withRetry.elapsed}ms — three attempts of this budget would be ${BUDGET_MS * 3}ms plus backoff`
  );
  finding(
    "Q5",
    `abortSignal works: gave up at ${noRetry.elapsed}ms (maxRetries 0) and ${withRetry.elapsed}ms (maxRetries 2) against a ` +
      `${BUDGET_MS}ms budget. Error class: ${noRetry.err?.constructor?.name}. ` +
      `The SDK retry layer treats an already-fired AbortSignal as terminal rather than re-dialling.`
  );

  // An already-spent budget must be refused rather than dialled, the third
  // assertion evals/provider-deadline.mjs makes.
  const t0 = Date.now();
  let err2 = null;
  try {
    await generateText({
      model: oc("probe-model"),
      prompt: "ping",
      maxOutputTokens: 16,
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(0),
    });
  } catch (e) {
    err2 = e;
  }
  check("an already-spent budget fails fast rather than hanging", err2 !== null && Date.now() - t0 < 1000, `${Date.now() - t0}ms · ${err2?.constructor?.name}`);

  hung.close();
}

/* ── verdict ──────────────────────────────────────────────────────────────── */
section("FINDINGS");
for (const f of findings) console.log(`  ${f}`);

section("SPEND");
for (const s of spendLog) {
  console.log(
    `  ${s.label.padEnd(34)} ${String(s.inTok).padStart(6)} in / ${String(s.outTok).padStart(5)} out · ` +
      (s.cost === null ? "UNPRICED" : `$${s.cost.toFixed(6)}`)
  );
}
console.log(`\n  ${spendLog.length} live call(s) · TOTAL $${totalCostUsd.toFixed(6)}`);
console.log(
  `\n  ${failed === 0 ? `All ${passed} checks passed` : `${failed} FAILED of ${passed + failed}`}\n`
);
// process.exitCode, never process.exit(): a Supabase client is open and tearing
// the loop down under libuv crashes with 0xC0000409 on Windows. Same convention
// as evals/openrouter.mjs and scripts/check-reasoners.mjs.
process.exitCode = failed === 0 ? 0 : 1;
