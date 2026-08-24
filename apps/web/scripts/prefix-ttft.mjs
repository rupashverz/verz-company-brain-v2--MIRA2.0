#!/usr/bin/env node
/**
 * 16.A.8 — WHAT DOES A COLD PREFIX ACTUALLY COST IN TIME-TO-FIRST-TOKEN?
 *
 * The roadmap item's premise is that the prefix "is paid in time-to-first-token
 * on every call". That is a latency claim, and `ai_conversations.latency_ms` is
 * end-to-end wall time for a whole multi-round question, so it cannot test it.
 * This can: it streams, and records the interval from request to the first
 * content chunk.
 *
 * ── THE COMPARISON ──────────────────────────────────────────────────────────
 *
 * Three arms, each repeated, interleaved rather than run in blocks so provider
 * load drifts across all three equally instead of landing on one:
 *
 *   WARM   the real 3,423-token prefix, already cached
 *   COLD   the same size, uncached (a run-unique prefix of matched length)
 *   TINY   a ~40-token prefix — the floor, i.e. what a PERFECT restructure that
 *          removed the prompt entirely would buy
 *
 * WARM − TINY is the residue a perfect prompt restructure could still remove.
 * COLD − WARM is what caching is already saving. If WARM is close to TINY, the
 * prefix is not where the wait is, and the item is closed by measurement.
 *
 * Both are reported as PAIRED medians over interleaved reps, with the
 * within-arm spread beside them as a noise floor — see the block at the bottom
 * for why a bare median of medians was the wrong statistic here.
 *
 * READ-ONLY. Streams with a tiny max_tokens, so cost is a fraction of a cent.
 *
 *   node scripts/prefix-ttft.mjs [--reps 10]
 *   PREFIX_PROBE_MODEL=kimi-k3 node scripts/prefix-ttft.mjs --reps 5
 *
 * ── MEASURED (2026-08-24) ───────────────────────────────────────────────────
 *
 * kimi-k2.6, three runs: WARM − TINY = 54ms, 51ms, 32ms. The ENTIRE
 * 3,423-token prefix is worth about 40ms, below the run-to-run noise floor and
 * ~0.15% of the 28.2s routed-question median. Caching is already saving 259ms.
 * kimi-k3 could not resolve the effect at all — its first token waits on a
 * reasoning pass measured at 3.4–9.3s, which swamps anything the prompt does.
 */
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";
import { readSystemPrompt, readBrainTools } from "./prefix-probe.mjs";
import { buildEscalationBlock } from "./prefix-measure.mjs";

const env = loadEnvLocal();
const KEY = env.MOONSHOT_API_KEY;
const BASE = env.MOONSHOT_BASE_URL || "https://api.moonshot.ai/v1";
const MODEL = env.PREFIX_PROBE_MODEL || "kimi-k2.6";
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
const REPS = Number(process.argv.includes("--reps") ? process.argv[process.argv.indexOf("--reps") + 1] : 6);

const sys = (t) => ({ role: "system", content: t });
const usr = (t) => ({ role: "user", content: t });

/** Streamed call. Returns ms to the first chunk carrying any content. */
async function ttft(messages, tools, label) {
  const startedAt = Date.now();
  const res = await fetch(`${BASE}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
    body: JSON.stringify({
      model: MODEL,
      messages,
      ...(tools ? { tools } : {}),
      max_tokens: 16,
      stream: true,
      stream_options: { include_usage: true },
    }),
  });
  if (!res.ok) throw new Error(`stream ${res.status}: ${(await res.text()).slice(0, 200)}`);

  let first = null;
  let usage = null;
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (payload === "[DONE]") continue;
      let ev;
      try {
        ev = JSON.parse(payload);
      } catch {
        continue;
      }
      if (ev.usage) usage = ev.usage;
      const d = ev.choices?.[0]?.delta;
      // A reasoning model emits `reasoning_content` before `content`. FIRST
      // TOKEN means the first token of ANY kind — that is when the wait ends
      // from the caller's point of view, and counting only `content` would
      // report the model's whole thinking pass as time-to-first-token.
      if (first == null && (d?.content || d?.reasoning_content || d?.tool_calls)) {
        first = Date.now() - startedAt;
      }
    }
  }
  return { label, ttftMs: first ?? Date.now() - startedAt, prompt: usage?.prompt_tokens ?? 0, cached: usage?.cached_tokens ?? 0 };
}

const median = (xs) => {
  const s = xs.slice().sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

async function main() {
  const sb = v2Client(env);
  const base = readSystemPrompt();
  const tools = readBrainTools();
  const escalation = await buildEscalationBlock(sb, "mira");
  const { data: ch } = await sb.from("channels").select("config").eq("key", "mira-lark").maybeSingle();
  const REAL = `${base}${escalation}\n\n${String(ch?.config?.formatting_rules ?? "").trim()}`;

  // A cold prefix of MATCHED SIZE. Same token budget, none of it ever sent, so
  // the only difference from WARM is the cache state — a shorter cold prefix
  // would confound "uncached" with "smaller".
  //
  // SIZE-MATCHED BY MEASUREMENT, not by eye. The first run of this used a
  // hardcoded 150 directives and produced a 5,972-token COLD arm against a
  // 3,448-token WARM one, so "COLD − WARM" was reporting 2,500 extra tokens as
  // if it were the cost of being uncached. The line count is now solved for
  // against the real prefix through the same tokenizer.
  const DIRECTIVE = (i, k) =>
    `Directive ${RUN}-${i}-${k}: verify the record before quoting any figure to a colleague.`;
  const est = async (text) => {
    const r = await fetch(`${BASE}/tokenizers/estimate-token-count`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
      body: JSON.stringify({ model: MODEL, messages: [sys(text)] }),
    });
    const b = await r.json();
    return b?.data?.total_tokens ?? b?.total_tokens ?? 0;
  };
  const perLine = (await est(Array.from({ length: 40 }, (_, k) => DIRECTIVE(0, k)).join("\n"))) / 40;
  const targetSystem = await est(REAL);
  const LINES = Math.max(1, Math.round(targetSystem / perLine));

  const coldPrefix = (i) =>
    `You are an internal operations assistant. Run ${RUN}-${i}.\n` +
    Array.from({ length: LINES }, (_, k) => DIRECTIVE(i, k)).join("\n");
  const coldTools = (i) =>
    tools.map((t, k) => ({
      type: "function",
      function: {
        ...t.function,
        name: `probe_${i}_${k}`,
        description: `Run ${RUN}-${i} probe ${k}. ${t.function.description}`,
      },
    }));

  const TINY = "You are a helpful assistant.";

  console.log(`model ${MODEL}  reps ${REPS}  run ${RUN}  cold system sized to ${LINES} lines ≈ ${targetSystem} tok`);
  console.log("warming the real prefix…");
  await ttft([sys(REAL), usr("warm up")], tools, "warm");
  await new Promise((r) => setTimeout(r, 8000));

  const arms = { WARM: [], COLD: [], TINY: [] };
  const seen = { WARM: [], COLD: [], TINY: [] };
  for (let i = 0; i < REPS; i++) {
    // Interleaved, not blocked: provider latency drifts over a run, and three
    // consecutive blocks would hand each arm a different slice of that drift.
    const w = await ttft([sys(REAL), usr(`q ${RUN}-${i}: who is the contact at acme?`)], tools, "WARM");
    const c = await ttft([sys(coldPrefix(i)), usr(`q ${RUN}-${i}: who is the contact at acme?`)], coldTools(i), "COLD");
    const t = await ttft([sys(TINY), usr(`q ${RUN}-${i}: who is the contact at acme?`)], undefined, "TINY");
    for (const r of [w, c, t]) {
      arms[r.label].push(r.ttftMs);
      seen[r.label].push(`${r.prompt}/${r.cached}`);
    }
    console.log(
      `  rep ${i}  WARM ${String(w.ttftMs).padStart(5)}ms (${w.prompt} tok, ${w.cached} cached)   ` +
        `COLD ${String(c.ttftMs).padStart(5)}ms (${c.prompt} tok, ${c.cached} cached)   ` +
        `TINY ${String(t.ttftMs).padStart(5)}ms (${t.prompt} tok)`
    );
  }

  console.log("\n── time to first token, median of " + REPS + " ────────────────────");
  for (const k of ["WARM", "COLD", "TINY"]) {
    console.log(`${k.padEnd(6)} ${String(median(arms[k])).padStart(6)}ms   (min ${Math.min(...arms[k])}, max ${Math.max(...arms[k])})`);
  }
  const w = median(arms.WARM);
  const c = median(arms.COLD);
  const t = median(arms.TINY);

  // PAIRED DIFFERENCES, AND A NOISE FLOOR TAKEN FROM THE RIGHT ARMS.
  //
  // Two corrections to a first version that reported "0.19% of the wait" with
  // nothing beside it:
  //
  //   1. The arms are INTERLEAVED, so rep i of each ran seconds apart under the
  //      same provider load. Differencing within a rep cancels the drift that
  //      differencing two medians does not. The median of the per-rep
  //      differences is the estimate; the range of them is its own error bar.
  //   2. The floor must come from the arms being compared. Taking the widest
  //      spread of ALL THREE let COLD — the noisiest, and not part of this
  //      difference — set the bar for WARM vs TINY.
  //
  // The sign matters here. On `kimi-k3` a run produced WARM − TINY = −448ms: a
  // 3,731-token prompt reaching first token FASTER than a 122-token one. That
  // is not a saving with the sign flipped, it is an effect smaller than the
  // spread — k3 is a reasoning model whose first token waits on a thinking pass
  // that swamps anything the prompt does. Printing a percentage for it would
  // invite somebody to quote it.
  const pairs = (a, b) => arms[a].map((x, i) => x - arms[b][i]);
  const dPrompt = pairs("WARM", "TINY");
  const dCache = pairs("COLD", "WARM");
  const range = (xs) => Math.max(...xs) - Math.min(...xs);
  const armSpread = Math.max(range(arms.WARM), range(arms.TINY));

  console.log(`\ncaching already saves      COLD − WARM  paired median ${median(dCache)}ms  (range ${Math.min(...dCache)}…${Math.max(...dCache)})`);
  console.log(`the whole prompt is worth  WARM − TINY  paired median ${median(dPrompt)}ms  (range ${Math.min(...dPrompt)}…${Math.max(...dPrompt)})`);
  console.log(`noise floor: widest spread within WARM or TINY = ${armSpread}ms`);

  const promptEffect = median(dPrompt);
  if (Math.abs(promptEffect) < armSpread) {
    console.log(
      `\nBELOW THE NOISE FLOOR. |WARM − TINY| = ${Math.abs(promptEffect)}ms is smaller than the ${armSpread}ms\n` +
        `spread within a single arm, so this run has not resolved a prompt-size effect.\n` +
        `That still answers 16.A.8 — the ENTIRE 3,423-token prefix is worth less than the\n` +
        `run-to-run variance of one call, against a 28,200ms routed-question median. It\n` +
        `bounds the prize; it just does not bound it at a positive number.`
    );
  } else {
    console.log(
      `\nagainst the 28,200ms routed-question median in CLAUDE.md that is ${((promptEffect / 28200) * 100).toFixed(2)}% of the wait.`
    );
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
