#!/usr/bin/env node
/**
 * 16.A.8 — WHERE DOES THE CACHEABLE PREFIX ACTUALLY END?
 *
 * `prefix-measure.mjs` re-derives what the ledger says. This one asks the
 * provider directly, because the ledger cannot answer the question the roadmap
 * item is really about: **which byte is the first one that varies**, and what
 * it costs when it does.
 *
 * READ-ONLY against the database. It DOES spend money at the provider — a few
 * tenths of a cent per run, `max_tokens: 1` on every probe so nothing is
 * generated.
 *
 *   node scripts/prefix-probe.mjs             # the token census + cache probes
 *   node scripts/prefix-probe.mjs --census    # token census only, no chat calls
 *   node scripts/prefix-probe.mjs --json
 *
 * ── WHY PROBE RATHER THAN REASON ────────────────────────────────────────────
 *
 * Moonshot caches automatically and documents neither the block size nor
 * whether `tools` participates in the prefix. Both matter here, and both turned
 * out to be true:
 *
 *   * The tool array is 1,855 tokens against the system prompt's 1,568 — 54% of
 *     the fixed prefix. If it serialises BEFORE the system message, then
 *     `allowedToolNames()`, which returns a different set per capability, moves
 *     the first varying byte ahead of every byte of the prompt, and no amount
 *     of tidying the prompt helps. `prefix-order-probe.mjs` proves it does.
 *   * The cache is block-aligned at 256 tokens, so every `cached_tokens`
 *     reading here is a FLOOR, not the exact shared length. A 3,423-token
 *     prefix reports 3,328.
 *
 * Neither is knowable from the source. Both are one request away.
 */
import { createHash } from "node:crypto";
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";
import {
  buildEscalationBlock,
  readSystemPromptSource,
  readBrainToolsSource,
} from "./prefix-measure.mjs";

const args = new Set(process.argv.slice(2));
const JSON_OUT = args.has("--json");
const CENSUS_ONLY = args.has("--census");

const env = loadEnvLocal();
const KEY = env.MOONSHOT_API_KEY;
const BASE = env.MOONSHOT_BASE_URL || "https://api.moonshot.ai/v1";
// The model the `cheap` tier resolves to in the registry, which is what served
// 367 of 588 billed conversations. Overridable, and worth overriding: the two
// live models do NOT cache alike — pooled over the ledger, kimi-k2.6 is at
// 42.4% and kimi-k3 at 34.2% — so a reading taken here is a claim about k2.6
// until it has been re-run with PREFIX_PROBE_MODEL=kimi-k3.
const MODEL = env.PREFIX_PROBE_MODEL || "kimi-k2.6";

// ---------------------------------------------------------------------------
// Source extraction lives in `prefix-measure.mjs` and is re-exported here so the
// two probe scripts can import it from either place without a second copy
// appearing — the failure this repo keeps re-learning (`readFixtureDates`).
// `reasoner.ts` and `tools.ts` both sit behind path aliases, so raw Node cannot
// import them; both are read out of the source file, so a prompt edit needs no
// action here.
// ---------------------------------------------------------------------------
export const readSystemPrompt = () => readSystemPromptSource(env);
export const readBrainTools = readBrainToolsSource;

// ---------------------------------------------------------------------------
async function estimate(messages, tools) {
  const res = await fetch(`${BASE}/tokenizers/estimate-token-count`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ model: MODEL, messages, ...(tools ? { tools } : {}) }),
  });
  if (!res.ok) throw new Error(`estimate ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const body = await res.json();
  return body?.data?.total_tokens ?? body?.total_tokens ?? null;
}

/**
 * THE SETTLE INTERVAL, AND WHY THE FIRST VERSION OF THIS SCRIPT WAS WRONG.
 *
 * Moonshot's cache WRITE is not synchronous with the response. Run back to
 * back, a warm call and its repeat reported `cached_tokens: 0` on a prefix that
 * measured 96% cached moments later — so the first run of this probe concluded
 * that sending `tools` disables caching, which is false. Every variant is now
 * warmed, allowed to settle, and only then measured.
 *
 * A probe whose result depends on how fast the loop runs is measuring the loop.
 */
const SETTLE_MS = Number(env.PREFIX_PROBE_SETTLE_MS ?? 6000);
const settle = () => new Promise((r) => setTimeout(r, SETTLE_MS));

/** One real call, `max_tokens: 1`. Returns prompt/cached counts. */
async function probe(messages, tools, label) {
  const res = await fetch(`${BASE}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ model: MODEL, messages, ...(tools ? { tools } : {}), max_tokens: 1 }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`chat ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
  const u = body.usage ?? {};
  return {
    label,
    prompt: u.prompt_tokens ?? 0,
    cached: u.cached_tokens ?? 0,
    ratio: (u.cached_tokens ?? 0) / Math.max(1, u.prompt_tokens ?? 1),
  };
}

const sys = (t) => ({ role: "system", content: t });
const usr = (t) => ({ role: "user", content: t });

async function main() {
  if (!KEY) throw new Error("MOONSHOT_API_KEY not set");
  const sb = v2Client(env);

  const base = readSystemPrompt();
  const tools = readBrainTools();
  const escalation = await buildEscalationBlock(sb, "mira");

  const { data: channels, error } = await sb
    .from("channels")
    .select("key, config")
    .eq("assistant_key", "mira")
    .order("key");
  if (error) throw new Error(error.message);
  const fmt = Object.fromEntries(
    (channels ?? []).map((c) => [c.key, String(c.config?.formatting_rules ?? "").trim()])
  );

  const assembled = Object.fromEntries(
    Object.entries(fmt).map(([k, v]) => [k, `${base}${escalation}${v ? `\n\n${v}` : ""}`])
  );

  // ── census ───────────────────────────────────────────────────────────────
  const census = {
    bytes: {
      base: base.length,
      escalation: escalation.length,
      formatting: Object.fromEntries(Object.entries(fmt).map(([k, v]) => [k, v.length])),
      assembled: Object.fromEntries(Object.entries(assembled).map(([k, v]) => [k, v.length])),
      toolsJson: JSON.stringify(tools).length,
    },
    tokens: {
      base: await estimate([sys(base)]),
      baseAndEscalation: await estimate([sys(base + escalation)]),
      assembledLark: await estimate([sys(assembled["mira-lark"])]),
      assembledWeb: await estimate([sys(assembled["mira-web"])]),
      assembledLarkPlusTools: await estimate([sys(assembled["mira-lark"])], tools),
      toolsOnly: null,
    },
    toolCount: tools.length,
  };
  census.tokens.toolsOnly =
    census.tokens.assembledLarkPlusTools - census.tokens.assembledLark;

  // First byte at which the three channels' assembled prompts diverge.
  const texts = Object.values(assembled);
  let diverge = texts[0].length;
  for (const t of texts.slice(1)) {
    let i = 0;
    while (i < Math.min(texts[0].length, t.length) && texts[0][i] === t[i]) i++;
    if (i < diverge) diverge = i;
  }
  census.firstDivergenceByte = diverge;
  census.sharedPrefixTokens = await estimate([sys(texts[0].slice(0, diverge))]);

  // ── THE PROOF THAT A COMMENT-ONLY CHANGE IS A COMMENT-ONLY CHANGE ─────────
  //
  // Same algorithm as `lib/brain/prompt-digest.ts` (sha256 over the utf8
  // prompt), so this number is directly comparable to the `eval_prompt_digest`
  // column 0103 added — and a change here is exactly what marks a prompt
  // version's verdict stale.
  //
  // Recorded because the deliverable of this item may well be "nothing about
  // the prompt changed", and for a byte-identical prompt a digest is a PROOF
  // where a corpus run is only a sample. The corpus gate answers "did answers
  // get worse"; it cannot answer "were the bytes the same", and that is the
  // claim being made.
  census.digests = {
    systemPromptConstant: createHash("sha256").update(base, "utf8").digest("hex"),
    ...Object.fromEntries(
      Object.entries(assembled).map(([k, v]) => [k, createHash("sha256").update(v, "utf8").digest("hex")])
    ),
    toolsWire: createHash("sha256").update(JSON.stringify(tools), "utf8").digest("hex"),
  };

  if (CENSUS_ONLY) {
    console.log(JSON.stringify(census, null, 2));
    return;
  }

  // ── probes ───────────────────────────────────────────────────────────────
  //
  // Each probe is run TWICE with a unique nonce in the user turn, because the
  // question is whether the SYSTEM PREFIX caches across different questions,
  // not whether an identical request caches (which is a different feature and
  // would flatter every result). The nonce guarantees the suffix is new.
  const nonce = () => `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const results = [];

  /**
   * Warm a variant, let the write land, then measure it with a DIFFERENT
   * question. The measured call is the one reported: what we care about is
   * whether the prefix survives a new question, not whether an identical
   * request replays.
   */
  const measure = async (label, systemText, toolSet, warmToolSet = toolSet) => {
    await probe([sys(systemText), usr(`when does example.com expire? ${nonce()}`)], warmToolSet, `${label} (warm)`);
    await settle();
    const r = await probe([sys(systemText), usr(`who is the contact at acme? ${nonce()}`)], toolSet, label);
    results.push(r);
    console.error(`  ${label}: prompt ${r.prompt} cached ${r.cached}`);
    return r;
  };

  const L = assembled["mira-lark"];
  const W = assembled["mira-web"];
  const fewer = tools.slice(0, Math.max(1, tools.length - 3));
  // A DIFFERENT system prompt of similar size, used only to prove where the
  // tool array sits in the wire prompt.
  const OTHER = `You are a scheduling assistant for a logistics company.\n${"Rule: be terse. ".repeat(120)}`;

  // 1. The system prompt alone, across two different questions. The baseline
  //    the 1,713-token figure in CLAUDE.md came from.
  await measure("1  system only, no tools", L, undefined);

  // 2. The shape the reasoner ACTUALLY sends: system + the full tool array.
  await measure("2  system + full tools  [CURRENT]", L, tools);

  // 3. WHERE DOES THE TOOL ARRAY SIT? Same tools, a completely different
  //    system message. A hit here of roughly the tool-token count proves tools
  //    serialise BEFORE the system message; ~0 proves they come after.
  await measure("3  same tools, DIFFERENT system", OTHER, tools);

  // 4. DOES A REDUCED TOOL SET POISON THE PREFIX? `allowedToolNames()` hands a
  //    per-capability subset, so this is the shape a Staff user gets.
  await measure("4  same system, FEWER tools", L, fewer);

  // 5. THE PER-CHANNEL TAIL. web differs from lark only inside the formatting
  //    block, i.e. after byte `firstDivergenceByte`.
  await measure("5  web channel prefix", W, tools);

  // 6. THE COUNTERFACTUAL THE ROADMAP ITEM PROPOSES: escalation + formatting
  //    moved to the FRONT of the system message. If the current order is
  //    already optimal this caches no better, and 0101's argument stands.
  const FRONT = `${escalation.trim()}\n\n${fmt["mira-lark"]}\n\n${base}`;
  await measure("6  FRONT-loaded variant", FRONT, tools);

  // 7. `clientIdHint` appends to the USER turn, already after the whole system
  //    prefix. Measured rather than assumed.
  await probe([sys(L), usr(`when does example.com expire? ${nonce()}`)], tools, "7 warm");
  await settle();
  results.push(
    await probe(
      [sys(L), usr(`who is the contact at acme? ${nonce()}\n\n(Context: the asker is currently looking at client id 42.)`)],
      tools,
      "7  clientIdHint on the user turn"
    )
  );

  const out = { census, results };
  if (JSON_OUT) {
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  console.log("── token census ─────────────────────────────────────────────");
  console.log(`base SYSTEM_PROMPT      ${String(census.bytes.base).padStart(6)}B  ${census.tokens.base} tok`);
  console.log(`+ escalation (0054)     ${String(census.bytes.escalation).padStart(6)}B  ${census.tokens.baseAndEscalation} tok`);
  for (const [k, v] of Object.entries(census.bytes.formatting)) {
    console.log(`  formatting ${k.padEnd(11)}${String(v).padStart(6)}B`);
  }
  console.log(`assembled (lark)        ${String(census.bytes.assembled["mira-lark"]).padStart(6)}B  ${census.tokens.assembledLark} tok`);
  console.log(`assembled (web)         ${String(census.bytes.assembled["mira-web"]).padStart(6)}B  ${census.tokens.assembledWeb} tok`);
  console.log(`tools (${census.toolCount})              ${String(census.bytes.toolsJson).padStart(6)}B  ${census.tokens.toolsOnly} tok`);
  console.log(`SYSTEM+TOOLS TOTAL                    ${census.tokens.assembledLarkPlusTools} tok  ← the real fixed prefix`);
  console.log(
    `channels diverge at byte ${census.firstDivergenceByte} (${census.sharedPrefixTokens} shared tokens)`
  );

  console.log("\n── live cache probes ────────────────────────────────────────");
  for (const r of results) {
    console.log(
      `${r.label.padEnd(38)} prompt ${String(r.prompt).padStart(6)}  cached ${String(r.cached).padStart(6)}  ${(r.ratio * 100).toFixed(1)}%`
    );
  }
}

// `prefix-order-probe.mjs` imports `readSystemPrompt`/`readBrainTools` from
// here rather than keeping a second copy of the extraction. An unguarded
// `main()` therefore ran the whole probe suite as a side effect of that import
// — which it did once, spending money and interleaving two experiments into one
// set of numbers. Entry-point guard, same shape as corpus-measure.mjs.
if (process.argv[1]?.endsWith("prefix-probe.mjs")) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
