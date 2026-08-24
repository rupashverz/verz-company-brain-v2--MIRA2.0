#!/usr/bin/env node
/**
 * 16.A.8 — MEASURE THE PROMPT PREFIX BEFORE RESTRUCTURING IT.
 *
 * The roadmap item is written around a figure: *"12,857 tokens at 48% cached is
 * paid in time-to-first-token on every call"*. Five quoted figures in this repo
 * have failed re-measurement in three days, so this script re-derives both
 * numbers from `ai_conversations` rather than trusting them, and then measures
 * the thing they are supposed to be about — where the stable/variable boundary
 * in the assembled prompt actually falls.
 *
 * READ-ONLY against the database. It writes nothing.
 *
 *   node scripts/prefix-measure.mjs                             # human-readable
 *   node scripts/prefix-measure.mjs --json                      # machine-readable
 *   node scripts/prefix-measure.mjs --asof 2026-08-24T02:50:00Z # the 16.A.8 window
 *
 * ── THE UNIT TRAP THIS SCRIPT EXISTS TO EXPOSE ──────────────────────────────
 *
 * `ai_conversations.input_tokens` is NOT the size of the prompt. `reasoner.ts`
 * accumulates `totalUsage.inputTokens += response.usage.inputTokens` once per
 * tool round, and a round resends everything before it. A 2-round question —
 * the median — therefore books the whole fixed prefix twice plus a set of tool
 * results. So "12,857 tokens" is a per-QUESTION sum across rounds, and the
 * fixed prefix is 3,423 of it (`prefix-probe.mjs --census`): 1,855 for the tool
 * array, 1,568 for the assembled system prompt. Any claim that "the prompt is
 * 12,857 tokens" is a unit error, and restructuring a 3.4k prefix cannot move a
 * 13k total by much. This script prints both, and the per-round figure beside
 * them.
 *
 * ── WHY MEDIAN AND SPREAD, NOT A MEAN ───────────────────────────────────────
 *
 * Round count is the dominant term and it is bimodal: a cached/refused answer
 * is one round, a real client lookup is three or four. A mean over that
 * distribution describes no question that was ever asked.
 */
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { loadEnvLocal, v2Client, selectAll } from "./corpus-measure.mjs";

const argv = process.argv.slice(2);
const args = new Set(argv);
const JSON_OUT = args.has("--json");
const PROBE_TOKENS = args.has("--tokens");

/**
 * `--asof 2026-08-24T09:00:00Z` — report only rows created before an instant.
 *
 * NOT A CONVENIENCE. `ai_conversations` is a LIVE table and every eval run
 * appends to it, so the figure this script prints changes while the person
 * reading it is still reading. That is precisely how the numbers this item was
 * written around went stale, and running `eval:corpus` as part of investigating
 * them moved them again mid-investigation — 594 billed rows became 587-before-
 * cutoff and climbing, in the same session.
 *
 * A figure worth quoting has to name the window it was taken over. Every number
 * in the 16.A.8 report was taken with `--asof 2026-08-24T02:50:00Z`, the instant
 * before this session's own corpus runs began, and re-running with that flag
 * reproduces them.
 */
const ASOF = argv.includes("--asof") ? argv[argv.indexOf("--asof") + 1] : null;

// ---------------------------------------------------------------------------
// Small stats helpers. Kept local — this is the only caller.
// ---------------------------------------------------------------------------
const num = (xs) => xs.filter((x) => typeof x === "number" && Number.isFinite(x));
function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
function describe(values) {
  const s = num(values).slice().sort((a, b) => a - b);
  if (!s.length) return null;
  return {
    n: s.length,
    min: s[0],
    p25: Math.round(quantile(s, 0.25)),
    median: Math.round(quantile(s, 0.5)),
    p75: Math.round(quantile(s, 0.75)),
    p90: Math.round(quantile(s, 0.9)),
    max: s[s.length - 1],
    mean: Math.round(s.reduce((a, b) => a + b, 0) / s.length),
  };
}
const pct = (x) => (x == null ? "—" : `${(x * 100).toFixed(1)}%`);

// ---------------------------------------------------------------------------
// 1. The conversation ledger.
// ---------------------------------------------------------------------------
export async function measureConversations(sb, asof = ASOF) {
  const all = await selectAll(
    sb,
    "ai_conversations",
    "id, created_at, channel_key, source, tier, model_used, latency_ms, input_tokens, output_tokens, cached_input_tokens, reasoning_tokens"
  );
  const rows = asof ? all.filter((r) => Date.parse(r.created_at) < Date.parse(asof)) : all;

  // A row with no input_tokens never reached a model (a refusal, a cache hit,
  // a pre-instrumentation row). Counting it as "0 tokens, 0% cached" would drag
  // both figures down while describing a call that never happened — the same
  // shape as folding unrated feedback into neutral.
  const billed = rows.filter((r) => (r.input_tokens ?? 0) > 0);
  const zero = rows.length - billed.length;

  const ratio = (r) => (r.cached_input_tokens ?? 0) / r.input_tokens;

  const group = (keyFn) => {
    const m = new Map();
    for (const r of billed) {
      const k = keyFn(r) ?? "(null)";
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(r);
    }
    return [...m.entries()]
      .map(([k, rs]) => ({
        key: k,
        n: rs.length,
        inputTokens: describe(rs.map((r) => r.input_tokens)),
        cachedRatioMedian: quantile(rs.map(ratio).sort((a, b) => a - b), 0.5),
        pooledRatio:
          rs.reduce((a, r) => a + (r.cached_input_tokens ?? 0), 0) /
          rs.reduce((a, r) => a + r.input_tokens, 0),
        latencyMedian: describe(rs.map((r) => r.latency_ms))?.median ?? null,
      }))
      .sort((a, b) => b.n - a.n);
  };

  const day = (r) => String(r.created_at).slice(0, 10);

  return {
    asof: asof ?? null,
    rowsExcludedByAsof: all.length - rows.length,
    totalRows: rows.length,
    billedRows: billed.length,
    unbilledRows: zero,
    firstAt: rows[0]?.created_at ?? null,
    lastAt: rows[rows.length - 1]?.created_at ?? null,
    inputTokens: describe(billed.map((r) => r.input_tokens)),
    outputTokens: describe(billed.map((r) => r.output_tokens)),
    cachedTokens: describe(billed.map((r) => r.cached_input_tokens ?? 0)),
    // TWO ratios, deliberately. The per-row median answers "what does a typical
    // question get"; the pooled sum answers "what fraction of all input tokens
    // we paid for were cached". They differ when a few huge questions dominate,
    // and quoting one as the other is how a figure goes stale without anyone
    // editing it.
    cachedRatioPerRow: describe(billed.map((r) => ratio(r) * 100)),
    cachedRatioPooled:
      billed.reduce((a, r) => a + (r.cached_input_tokens ?? 0), 0) /
      billed.reduce((a, r) => a + r.input_tokens, 0),
    zeroCacheRows: billed.filter((r) => (r.cached_input_tokens ?? 0) === 0).length,
    // ── IS THE SHORTFALL A COLD CACHE RATHER THAN A BAD PREFIX? ─────────────
    //
    // A prefix cache has a TTL. Traffic here is bursty — an eval suite, then
    // hours of nothing — so the interesting question is not "is the prefix
    // shared" but "was anyone here recently enough for it to still be warm".
    // Bucketed by the gap since the previous billed conversation, because a
    // restructure cannot fix an expiry and a keep-warm ping cannot fix a bad
    // prefix. Telling them apart decides which item this is.
    byIdleGap: (() => {
      const BUCKETS = [
        [0, 60, "< 1 min"],
        [60, 300, "1–5 min"],
        [300, 1800, "5–30 min"],
        [1800, 7200, "30 min – 2 h"],
        [7200, Infinity, "> 2 h (or first)"],
      ];
      const acc = BUCKETS.map(([lo, hi, label]) => ({ lo, hi, label, rows: [] }));
      let prev = null;
      for (const r of billed) {
        const t = Date.parse(r.created_at);
        // Number.MAX_VALUE, not Infinity: the top bucket's `hi` IS Infinity and
        // `Infinity < Infinity` is false, so the very first row fell through
        // every bucket and crashed on `undefined.rows`. An off-by-one at the
        // open end of a range, which is where they always are.
        const gap = prev == null ? Number.MAX_VALUE : (t - prev) / 1000;
        acc.find((b) => gap >= b.lo && gap < b.hi).rows.push(r);
        prev = t;
      }
      return acc.map((b) => ({
        label: b.label,
        n: b.rows.length,
        zeroCache: b.rows.filter((r) => (r.cached_input_tokens ?? 0) === 0).length,
        pooledRatio: b.rows.length
          ? b.rows.reduce((a, r) => a + (r.cached_input_tokens ?? 0), 0) /
            b.rows.reduce((a, r) => a + r.input_tokens, 0)
          : null,
      }));
    })(),
    byDay: group(day),
    bySource: group((r) => r.source),
    byTier: group((r) => r.tier),
    byChannel: group((r) => r.channel_key),
    byModel: group((r) => r.model_used),
    billed,
  };
}

// ---------------------------------------------------------------------------
// 2. Rounds — the term that actually sets input_tokens.
// ---------------------------------------------------------------------------
export async function measureRounds(sb, billed) {
  // tool_calls has no FK to ai_conversations (deliberate — see 0049), so this
  // joins on the id the reasoner used, and rows with no trace are counted as
  // the single-round questions they are.
  const calls = await selectAll(sb, "tool_calls", "conversation_id, round, tool_name", "created_at");
  const maxRound = new Map();
  for (const c of calls) {
    const prev = maxRound.get(c.conversation_id) ?? 0;
    if (c.round > prev) maxRound.set(c.conversation_id, c.round);
  }
  // rounds = tool rounds + 1 final answering round.
  const withRounds = billed.map((r) => ({ ...r, rounds: (maxRound.get(r.id) ?? 0) + 1 }));
  const traced = withRounds.filter((r) => maxRound.has(r.id));

  const byRounds = new Map();
  for (const r of traced) {
    if (!byRounds.has(r.rounds)) byRounds.set(r.rounds, []);
    byRounds.get(r.rounds).push(r);
  }

  // ── THE GUARANTEED-CACHEABLE FLOOR (NOT A CEILING) ───────────────────────
  //
  // The question the roadmap item is really asking is "how much of the input
  // token bill could caching possibly remove", and that has an arithmetic
  // answer, not an opinion.
  //
  // Round 1 sends the fixed prefix (tools + system prompt) and the question.
  // Round k sends everything round k-1 sent, plus one assistant turn and one
  // tool result. So every round's cacheable portion is at least the fixed
  // prefix, and rounds after the first can also reuse the accumulated turns.
  // What a warm cache returns is therefore AT LEAST rounds × PREFIX.
  //
  // A FLOOR, AND THE FIRST VERSION OF THIS CALLED IT A CEILING — which the data
  // refutes: p90 attainment is 154% and the max is 400%. A repeated question
  // lets a later round cache its whole accumulated context, tool results and
  // all, not merely the prefix. Naming it a ceiling would have had this script
  // reporting "87% of the maximum possible" about a bound 15% of rows walk
  // straight past.
  //
  // PREFIX_TOKENS is measured, not assumed — `prefix-probe.mjs --census` puts
  // it at 3,423 (1,855 tools + 1,568 assembled system prompt), and Moonshot's
  // cache is block-aligned at 256, so 3,328 is what a hit actually returns.
  const PREFIX_TOKENS = Number(process.env.PREFIX_TOKENS ?? 3328);
  const ceiling = traced.map((r) => ({
    ...r,
    floor: Math.min(r.input_tokens, r.rounds * PREFIX_TOKENS),
  }));
  const attainment = ceiling.map((r) => (r.cached_input_tokens ?? 0) / Math.max(1, r.floor));

  return {
    tracedRows: traced.length,
    untracedRows: withRounds.length - traced.length,
    roundsDist: describe(traced.map((r) => r.rounds)),
    perRoundInputTokens: describe(traced.map((r) => r.input_tokens / r.rounds)),
    prefixTokens: PREFIX_TOKENS,
    // What fraction of input tokens is even eligible to be cached, and how much
    // of that eligibility is actually being realised. If attainment is near 1,
    // restructuring the prompt cannot help: the cache is already returning
    // everything the shape of the conversation allows.
    // Named `ceiling*` when written, kept for the JSON consumers; it is a FLOOR.
    ceilingPooled:
      ceiling.reduce((a, r) => a + r.floor, 0) /
      ceiling.reduce((a, r) => a + r.input_tokens, 0),
    attainmentPooled:
      ceiling.reduce((a, r) => a + (r.cached_input_tokens ?? 0), 0) /
      ceiling.reduce((a, r) => a + r.floor, 0),
    attainmentPerRow: describe(attainment.map((x) => x * 100)),
    // The residual — tokens that are neither prefix nor previously sent. This is
    // tool-result JSON, and it is the term that actually sets the bill.
    residualPooled:
      1 -
      ceiling.reduce((a, r) => a + r.floor, 0) /
        ceiling.reduce((a, r) => a + r.input_tokens, 0),
    byRounds: [...byRounds.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([rounds, rs]) => ({
        rounds,
        n: rs.length,
        inputMedian: describe(rs.map((r) => r.input_tokens))?.median ?? null,
        perRoundMedian: describe(rs.map((r) => r.input_tokens / r.rounds))?.median ?? null,
        cachedRatioPooled:
          rs.reduce((a, r) => a + (r.cached_input_tokens ?? 0), 0) /
          rs.reduce((a, r) => a + r.input_tokens, 0),
      })),
  };
}

// ---------------------------------------------------------------------------
// 3. The assembled prompt, byte by byte — where does the prefix stop being
//    stable?
// ---------------------------------------------------------------------------

/**
 * The escalation block, rebuilt here from the same table the request path
 * reads.
 *
 * A SECOND COPY OF `escalationPromptBlock`, and it is the kind this repo keeps
 * being bitten by. It exists because `lib/brain/escalation.ts` sits behind a
 * path alias and imports a type from @supabase/supabase-js, so raw Node cannot
 * load it — the constraint that keeps `eval-suite.ts` alias-free.
 *
 * SO IT IS CHECKED RATHER THAN TRUSTED. `assertEscalationCopyIsCurrent()` below
 * asserts every literal this copy emits is still present verbatim in
 * `escalation.ts`, and it runs on every call. Reword a label there and this
 * throws instead of silently measuring a prompt nobody sends. That is weaker
 * than importing the real function and stronger than a comment promising the
 * two agree — which is what the first version of this file had, complete with a
 * `--strict` flag it never implemented.
 */
const TOPIC_LABELS = {
  maintenance: "A maintenance or support question you cannot answer",
  renewal_maintenance: "Renewing a MAINTENANCE PLAN",
  renewal_service: "Renewing a DOMAIN, HOSTING, SSL or EMAIL service",
  risk: "Anything high-risk, sensitive, commercially significant, or that the agents cannot answer",
  default: "Anything else",
};

/** Every fixed string this file's copy emits. Each must still exist in escalation.ts. */
const ESCALATION_LITERALS = [
  ...Object.values(TOPIC_LABELS),
  'WHO TO HAND OVER TO — when you cannot answer, name the right person rather than saying \\"ask Rupash\\":',
  "Two rules about this list, and they are not the same rule:",
  "- Escalate on RISK even when you are confident. Anything sensitive, commercial, or high-consequence goes to the supervisor whether or not you know the answer.",
  "- Escalate on NOT KNOWING to the agents, not the supervisor. Being unsure is ordinary; it is not a reason to involve a manager.",
  "Name one person or team, not the whole list, and say why you are sending them there.",
];

/**
 * Fail loudly if `escalation.ts` has been reworded since this copy was written.
 *
 * A measurement of a prompt that is not the prompt is worse than no
 * measurement: it looks like evidence. Cheap enough to run unconditionally.
 */
export function assertEscalationCopyIsCurrent() {
  const src = readFileSync(new URL("../lib/brain/escalation.ts", import.meta.url), "utf8");
  const missing = ESCALATION_LITERALS.filter((s) => !src.includes(s));
  if (missing.length) {
    throw new Error(
      `escalation.ts has drifted from the copy in prefix-measure.mjs — ${missing.length} literal(s) no longer present:\n` +
        missing.map((s) => `  ${s.slice(0, 80)}`).join("\n") +
        `\nUpdate TOPIC_LABELS / ESCALATION_LITERALS here, or every prefix figure is measuring a prompt nobody sends.`
    );
  }
}

export async function buildEscalationBlock(sb, assistantKey = "mira") {
  assertEscalationCopyIsCurrent();
  const { data, error } = await sb
    .from("escalation_routes")
    .select("topic, priority, note, employees(full_name, lark_open_id)")
    .eq("assistant_key", assistantKey)
    .eq("active", true)
    .order("topic")
    .order("priority");
  if (error) throw new Error(`escalation_routes: ${error.message}`);

  const routes = (data ?? []).map((r) => ({
    topic: r.topic,
    name: r.employees?.full_name ?? "someone",
    note: r.note,
  }));
  if (!routes.length) return "";

  const byTopic = new Map();
  for (const r of routes) {
    if (!byTopic.has(r.topic)) byTopic.set(r.topic, []);
    byTopic.get(r.topic).push(r);
  }
  const lines = [
    "",
    'WHO TO HAND OVER TO — when you cannot answer, name the right person rather than saying "ask Rupash":',
  ];
  for (const [topic, people] of byTopic) {
    const label = TOPIC_LABELS[topic] ?? topic;
    const names = people.map((p) => p.name).join(", ");
    const note = people[0]?.note;
    lines.push(`- ${label} → ${names}${note ? ` (${note})` : ""}`);
  }
  lines.push(
    "",
    "Two rules about this list, and they are not the same rule:",
    "- Escalate on RISK even when you are confident. Anything sensitive, commercial, or high-consequence goes to the supervisor whether or not you know the answer.",
    "- Escalate on NOT KNOWING to the agents, not the supervisor. Being unsure is ordinary; it is not a reason to involve a manager.",
    "Name one person or team, not the whole list, and say why you are sending them there."
  );
  return lines.join("\n");
}

/**
 * The built-in `SYSTEM_PROMPT`, read out of `reasoner.ts`.
 *
 * `assistants.system_prompt` IS NULL TODAY, and the first version of this
 * script reported that as `base 0B` — a prompt of zero bytes, printed in a
 * report whose whole purpose is to stop stale figures being quoted. The
 * built-in is the floor, not an absence (see `assistant-config.ts`), so it has
 * to be resolved the same way the request path resolves it.
 *
 * Read from source rather than imported because `reasoner.ts` sits behind path
 * aliases and raw Node cannot load it — the `eval-suite.ts` constraint again.
 * Read rather than copied, so a prompt edit needs no action here.
 *
 * `prefix-probe.mjs` and `prefix-ttft.mjs` import these two from here, so there
 * is exactly one extraction.
 */
export function readSystemPromptSource(env = process.env) {
  const src = readFileSync(new URL("../lib/brain/reasoner.ts", import.meta.url), "utf8");
  const marker = "export const SYSTEM_PROMPT = `";
  const start = src.indexOf(marker);
  if (start < 0) throw new Error("SYSTEM_PROMPT not found in reasoner.ts");
  const from = start + marker.length;
  const end = src.indexOf("`;", from);
  if (end < 0) throw new Error("SYSTEM_PROMPT terminator not found");
  const name = (env.NEXT_PUBLIC_ASSISTANT_NAME || "").trim() || "MIRA";
  return src
    .slice(from, end)
    .replaceAll("${ASSISTANT_NAME}", name)
    .replaceAll("${ASSISTANT_EXPANSION}", "Maintenance Intelligence & Records Assistant");
}

/** The tool array as it goes on the wire, extracted from `tools.ts`. */
export function readBrainToolsSource() {
  const src = readFileSync(new URL("../lib/brain/tools.ts", import.meta.url), "utf8");
  const start = src.indexOf("export const brainTools: LlmToolDef[] = [");
  if (start < 0) throw new Error("brainTools not found in tools.ts");
  const from = src.indexOf("[", start);
  // Anchored to a line start, the same shape the roadmap's struck-id regex
  // needed: an unanchored `];` matches inside a nested array.
  const end = src.indexOf("\n];", from);
  if (end < 0) throw new Error("brainTools terminator not found");
  // eslint-disable-next-line no-new-func
  const tools = new Function(`return ${src.slice(from, end + 2)}`)();
  return tools.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
}

export async function measureAssembly(sb, assistantKey = "mira") {
  const { data: assistant, error: aErr } = await sb
    .from("assistants")
    .select("key, system_prompt")
    .eq("key", assistantKey)
    .maybeSingle();
  if (aErr) throw new Error(`assistants: ${aErr.message}`);

  const { data: channels, error: cErr } = await sb
    .from("channels")
    .select("key, assistant_key, config")
    .eq("assistant_key", assistantKey)
    .order("key");
  if (cErr) throw new Error(`channels: ${cErr.message}`);

  // The same resolution `getAssistantConfig` performs: a stored prompt wins,
  // whitespace-only is not an override, and the built-in constant is the floor.
  const stored = (assistant?.system_prompt ?? "").trim();
  const base = stored || readSystemPromptSource(loadEnvLocal());
  const escalation = await buildEscalationBlock(sb, assistantKey);

  const assembled = (channels ?? []).map((ch) => {
    const fmt = ch.config?.formatting_rules;
    const tail = typeof fmt === "string" && fmt.trim() ? `\n\n${fmt.trim()}` : "";
    return {
      channel: ch.key,
      formattingBytes: tail.length,
      text: `${base}${escalation}${tail}`,
    };
  });

  // The first byte at which any two channels' assembled prompts diverge. THIS
  // is the cacheable-prefix boundary across channels: a provider caching by
  // prefix can share everything up to it and nothing after.
  let firstDivergence = null;
  if (assembled.length > 1) {
    const [a, ...rest] = assembled;
    firstDivergence = a.text.length;
    for (const b of rest) {
      let i = 0;
      const lim = Math.min(a.text.length, b.text.length);
      while (i < lim && a.text[i] === b.text[i]) i++;
      if (i < firstDivergence) firstDivergence = i;
    }
  }

  return {
    assistantKey,
    promptSource: stored ? "database" : "built-in",
    baseBytes: base.length,
    escalationBytes: escalation.length,
    channels: assembled.map((a) => ({
      channel: a.channel,
      formattingBytes: a.formattingBytes,
      totalBytes: a.text.length,
    })),
    firstDivergenceByte: firstDivergence,
    sharedPrefixPct: firstDivergence == null ? null : firstDivergence / assembled[0].text.length,
    assembled,
  };
}

// ---------------------------------------------------------------------------
// 4. Optional live token probe. Moonshot exposes an estimator, so this costs
//    nothing and needs no generation.
// ---------------------------------------------------------------------------
export async function estimateTokens(env, text, model = "kimi-k2-turbo-preview") {
  const key = env.MOONSHOT_API_KEY;
  const baseUrl = env.MOONSHOT_BASE_URL || "https://api.moonshot.ai/v1";
  if (!key) return null;
  const res = await fetch(`${baseUrl}/tokenizers/estimate-token-count`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, messages: [{ role: "system", content: text }] }),
  });
  if (!res.ok) return { error: `${res.status} ${(await res.text()).slice(0, 200)}` };
  const body = await res.json();
  return body?.data?.total_tokens ?? body?.total_tokens ?? null;
}

// ---------------------------------------------------------------------------
async function main() {
  const env = loadEnvLocal();
  const sb = v2Client(env);

  const conv = await measureConversations(sb);
  const rounds = await measureRounds(sb, conv.billed);
  const asm = await measureAssembly(sb);

  let tokens = null;
  if (PROBE_TOKENS) {
    tokens = {};
    for (const a of asm.assembled) {
      tokens[a.channel] = await estimateTokens(env, a.text);
    }
    tokens["_base_only"] = await estimateTokens(
      env,
      asm.assembled[0].text.slice(0, asm.baseBytes)
    );
    tokens["_shared_prefix"] = await estimateTokens(
      env,
      asm.assembled[0].text.slice(0, asm.firstDivergenceByte ?? asm.assembled[0].text.length)
    );
  }

  const out = { conversations: { ...conv, billed: undefined }, rounds, assembly: { ...asm, assembled: undefined }, tokens };

  if (JSON_OUT) {
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  const c = conv;
  console.log("── ai_conversations ──────────────────────────────────────────");
  console.log(
    `rows ${c.totalRows}  billed ${c.billedRows}  never reached a model ${c.unbilledRows}` +
      (c.asof ? `   [--asof ${c.asof}, ${c.rowsExcludedByAsof} newer rows excluded]` : "   [NO --asof: this table is live and these figures move]")
  );
  console.log(`window ${String(c.firstAt).slice(0, 10)} → ${String(c.lastAt).slice(0, 10)}`);
  const it = c.inputTokens;
  console.log(
    `input_tokens per QUESTION (all rounds summed): median ${it.median}  ` +
      `p25 ${it.p25}  p75 ${it.p75}  p90 ${it.p90}  max ${it.max}  mean ${it.mean}`
  );
  console.log(
    `cached ratio: pooled ${pct(c.cachedRatioPooled)}  per-row median ${c.cachedRatioPerRow.median}%  ` +
      `p25 ${c.cachedRatioPerRow.p25}%  p75 ${c.cachedRatioPerRow.p75}%  ` +
      `rows with ZERO cache ${c.zeroCacheRows}/${c.billedRows}`
  );

  console.log("\n── cached ratio vs GAP SINCE THE PREVIOUS QUESTION ───────────");
  for (const b of c.byIdleGap) {
    console.log(
      `${b.label.padEnd(18)} n=${String(b.n).padStart(4)}  zero-cache ${String(b.zeroCache).padStart(3)}  pooled ${pct(b.pooledRatio)}`
    );
  }

  console.log("\n── by day (last 14) ──────────────────────────────────────────");
  for (const d of c.byDay.slice().sort((a, b) => (a.key < b.key ? 1 : -1)).slice(0, 14).reverse()) {
    console.log(
      `${d.key}  n=${String(d.n).padStart(4)}  input med ${String(d.inputTokens.median).padStart(6)}  ` +
        `cached pooled ${pct(d.pooledRatio).padStart(6)}  latency med ${d.latencyMedian}ms`
    );
  }

  for (const [label, g] of [["tier", c.byTier], ["source", c.bySource], ["channel", c.byChannel], ["model", c.byModel]]) {
    console.log(`\n── by ${label} ──`);
    for (const row of g) {
      console.log(
        `${String(row.key).padEnd(22)} n=${String(row.n).padStart(4)}  input med ${String(row.inputTokens.median).padStart(6)}  cached pooled ${pct(row.pooledRatio)}`
      );
    }
  }

  console.log("\n── rounds (the term that sets input_tokens) ─────────────────");
  console.log(`traced ${rounds.tracedRows}  untraced ${rounds.untracedRows}`);
  console.log(`rounds per question: median ${rounds.roundsDist?.median}  p90 ${rounds.roundsDist?.p90}  max ${rounds.roundsDist?.max}`);
  console.log(`input_tokens PER ROUND: median ${rounds.perRoundInputTokens?.median}  p90 ${rounds.perRoundInputTokens?.p90}`);
  // EVERY FIGURE ON THESE THREE LINES IS OVER THE TRACED ROWS ONLY, because
  // rounds cannot be known without a trace. Quoting them beside the pooled
  // cached ratio above — which is over ALL billed rows — was a population
  // mismatch: 50.4% × 86.9% = 43.8% over traced, against 39.1% over billed.
  // Both are right; they are answers about different sets.
  console.log(
    `\n[the next three lines are over the ${rounds.tracedRows} TRACED rows, not all ${c.billedRows} billed]`
  );
  console.log(
    `GUARANTEED-CACHEABLE FLOOR at prefix=${rounds.prefixTokens}: ${pct(rounds.ceilingPooled)} of input tokens; ` +
      `${pct(rounds.residualPooled)} is fresh tool-result content never sent before.`
  );
  console.log(
    `REALISED: ${pct(rounds.attainmentPooled)} of that floor is actually cached  ` +
      `(per-row p25 ${rounds.attainmentPerRow?.p25}%, median ${rounds.attainmentPerRow?.median}%, ` +
      `p90 ${rounds.attainmentPerRow?.p90}% — over 100% is a repeated question caching whole tool results too)`
  );
  for (const r of rounds.byRounds) {
    console.log(
      `  ${r.rounds} round(s)  n=${String(r.n).padStart(4)}  question med ${String(r.inputMedian).padStart(6)}  per-round med ${String(r.perRoundMedian).padStart(6)}  cached ${pct(r.cachedRatioPooled)}`
    );
  }

  console.log("\n── assembled prompt ─────────────────────────────────────────");
  console.log(`prompt source: ${asm.promptSource}   base ${asm.baseBytes}B   escalation ${asm.escalationBytes}B`);
  for (const ch of asm.channels) {
    console.log(`  ${ch.channel.padEnd(12)} formatting ${String(ch.formattingBytes).padStart(4)}B   total ${ch.totalBytes}B`);
  }
  console.log(
    `first byte at which channels DIVERGE: ${asm.firstDivergenceByte} of ${asm.channels[0].totalBytes} (${pct(asm.sharedPrefixPct)} shared)`
  );
  // HOW MANY DISTINCT PROMPTS ARE THERE ACTUALLY? Three channels is not three
  // prompts: 0102 relaxed only `mira-web`, so the other two still carry 0101's
  // Lark text verbatim and assemble to the same bytes. Counting channels
  // instead of distinct texts would report three cache lines where there are
  // two — and the one that differs holds 3 of 594 conversations.
  const groups = new Map();
  for (const a of asm.assembled) {
    const d = createHash("sha256").update(a.text, "utf8").digest("hex").slice(0, 12);
    if (!groups.has(d)) groups.set(d, []);
    groups.get(d).push(a.channel);
  }
  console.log(`distinct assembled prompts: ${groups.size} across ${asm.channels.length} channels`);
  for (const [d, chans] of groups) console.log(`  ${d}  ${chans.join(", ")}`);
  if (tokens) {
    console.log("\n── live token probe (Moonshot estimator) ────────────────────");
    for (const [k, v] of Object.entries(tokens)) console.log(`  ${k.padEnd(16)} ${JSON.stringify(v)}`);
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("prefix-measure.mjs")) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
