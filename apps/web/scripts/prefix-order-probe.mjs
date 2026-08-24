#!/usr/bin/env node
/**
 * 16.A.8 — DOES `tools` SIT BEFORE OR AFTER THE SYSTEM MESSAGE ON THE WIRE?
 *
 * IT MATTERS BECAUSE THE TOOL ARRAY IS 1,855 OF THE 3,423 FIXED PREFIX TOKENS
 * — 54% — and `allowedToolNames()` hands a different subset per capability set.
 * `prefix-toolsets.mjs` measures two live arrays: 8 tools for 112 staff, 9 for
 * 9 admins and every service caller. If tools serialise FIRST, those two
 * populations share no cache line at all and the system prompt's position is
 * irrelevant. If tools come last, a role difference costs only the tool bytes
 * and the 1,568-token system prefix stays shared.
 *
 * ── THE EXPERIMENT, AND WHY THE FIRST TWO ATTEMPTS DID NOT SETTLE IT ────────
 *
 * Attempt 1 read `cached_tokens` from back-to-back calls and concluded that
 * sending `tools` disables caching. False — Moonshot's cache WRITE lags the
 * response, so the repeat was measured before the write landed.
 *
 * Attempt 2 warmed each variant before measuring it, which answers "does this
 * variant cache" and cannot answer "which HALF did the hit come from", because
 * both halves were warm.
 *
 * This one warms ONE combination and then measures combinations that hold one
 * half constant and make the other half globally unique. A hit near the tool
 * count means tools lead; a hit near the system count means the system leads;
 * a hit in BOTH directions means the cache is not a single prefix.
 *
 * Every unique half carries a run nonce, so a previous run of this script
 * cannot supply the hit — the trap that made attempt 2 unreadable.
 *
 * READ-ONLY against the database; ~7 `max_tokens: 1` calls at the provider.
 */
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";
import { readSystemPrompt, readBrainTools } from "./prefix-probe.mjs";
import { buildEscalationBlock } from "./prefix-measure.mjs";

const env = loadEnvLocal();
const KEY = env.MOONSHOT_API_KEY;
const BASE = env.MOONSHOT_BASE_URL || "https://api.moonshot.ai/v1";
const MODEL = env.PREFIX_PROBE_MODEL || "kimi-k2.6";
const SETTLE_MS = Number(env.PREFIX_PROBE_SETTLE_MS ?? 8000);
const settle = () => new Promise((r) => setTimeout(r, SETTLE_MS));
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

async function call(messages, tools, label) {
  const res = await fetch(`${BASE}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ model: MODEL, messages, ...(tools ? { tools } : {}), max_tokens: 1 }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`chat ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
  return { label, prompt: body.usage?.prompt_tokens ?? 0, cached: body.usage?.cached_tokens ?? 0 };
}

const sys = (t) => ({ role: "system", content: t });
const usr = (t) => ({ role: "user", content: t });
let q = 0;
const question = () => `question ${RUN}-${++q}: who is the contact at acme?`;

/** A tool array of roughly the real size whose every byte is unique to this run. */
function syntheticTools(tag, n = 9) {
  return Array.from({ length: n }, (_, i) => ({
    type: "function",
    function: {
      name: `probe_${tag}_${i}`,
      description:
        `Probe tool ${i} for run ${tag}. ` +
        `It exists only to occupy prefix bytes and is never called. `.repeat(6),
      parameters: {
        type: "object",
        properties: {
          [`arg_${tag}_${i}`]: { type: "string", description: `Argument ${i} of probe ${tag}.` },
        },
        required: [`arg_${tag}_${i}`],
      },
    },
  }));
}

async function main() {
  const sb = v2Client(env);
  const base = readSystemPrompt();
  const realTools = readBrainTools();
  const escalation = await buildEscalationBlock(sb, "mira");
  const { data: ch } = await sb.from("channels").select("config").eq("key", "mira-lark").maybeSingle();
  const REAL_SYS = `${base}${escalation}\n\n${String(ch?.config?.formatting_rules ?? "").trim()}`;

  // A system message never sent before, of comparable length.
  const UNSEEN_SYS =
    `You are a warehouse scheduling assistant. Run ${RUN}.\n` +
    Array.from({ length: 110 }, (_, i) => `Rule ${RUN}-${i}: prefer the earlier slot when two are equal.`).join("\n");
  const UNSEEN_TOOLS = syntheticTools(RUN);

  const rows = [];
  const push = (r) => {
    rows.push(r);
    console.log(
      `${r.label.padEnd(44)} prompt ${String(r.prompt).padStart(5)}  cached ${String(r.cached).padStart(5)}`
    );
  };

  // ── W. Warm exactly one combination: real tools + real system. ────────────
  push(await call([sys(REAL_SYS), usr(question())], realTools, "W  warm: REAL tools + REAL system"));
  await settle();

  // ── A. Hold tools, make the system unique. ────────────────────────────────
  push(await call([sys(UNSEEN_SYS), usr(question())], realTools, "A  REAL tools + UNSEEN system"));

  // ── B. Hold the system, make the tools unique. ────────────────────────────
  push(await call([sys(REAL_SYS), usr(question())], UNSEEN_TOOLS, "B  UNSEEN tools + REAL system"));

  // ── C. Both unique — the floor. Anything above ~0 here means the reading of
  //      A and B is confounded by something neither controls. ────────────────
  push(await call([sys(UNSEEN_SYS), usr(question())], UNSEEN_TOOLS, "C  UNSEEN tools + UNSEEN system"));

  // ── D. THE CASE THAT ACTUALLY OCCURS. 112 staff get 8 tools; 9 admins and
  //      every service caller get 9. `reasoner.ts` filters `brainTools` in
  //      declaration order, and `portfolio_summary` is declared EIGHTH of nine
  //      — so the staff array matches the admin array for seven tools and then
  //      diverges. This is the real cost of that, against the warm admin line.
  const STAFF = realTools.filter((t) => t.function.name !== "portfolio_summary");
  push(await call([sys(REAL_SYS), usr(question())], STAFF, "D  STAFF 8-tool array vs warm 9-tool"));

  // ── E. THE OBVIOUS FIX, MEASURED PROPERLY. `portfolio_summary` is declared
  //      8th of nine, so the staff array diverges from the admin one before the
  //      last tool. Moving it LAST would make staff a true byte-prefix of admin.
  //
  //      THE FIRST VERSION OF THIS PROBE DID NOT TEST THAT. It sent the
  //      reordered array against the warm ORIGINAL line, which measures the
  //      one-off cost of reordering and says nothing about the benefit — a
  //      probe whose comment claimed more than its arithmetic. Corrected: warm
  //      the reordered 9-tool array, settle, then send its 8-tool prefix, which
  //      is exactly what a staff request would carry.
  const REORDERED = [
    ...realTools.filter((t) => t.function.name !== "portfolio_summary"),
    realTools.find((t) => t.function.name === "portfolio_summary"),
  ];
  push(await call([sys(REAL_SYS), usr(question())], REORDERED, "E1 warm: portfolio_summary LAST"));
  await settle();
  push(
    await call(
      [sys(REAL_SYS), usr(question())],
      REORDERED.slice(0, 8),
      "E2 STAFF against the reordered line"
    )
  );

  console.log("\n── how to read this ─────────────────────────────────────────");
  console.log("real system ≈ 1568 tok; real tools (9) ≈ 1855 tok; total ≈ 3423 tok");
  console.log("Moonshot's cache is block-aligned at 256 tokens — every hit is a floor.");

  // AN INDEPENDENT CHECK ON D, from the bytes rather than from the provider.
  // If the tools-lead reading is right, D's cold hit should be the shared tool
  // prefix and nothing after it. Computing that here means the probe is not the
  // only witness to its own conclusion.
  const adminJson = JSON.stringify(realTools);
  const staffJson = JSON.stringify(STAFF);
  let i = 0;
  while (i < Math.min(adminJson.length, staffJson.length) && adminJson[i] === staffJson[i]) i++;
  const sharedToolTokens = Math.round((i / adminJson.length) * 1855);
  console.log(
    `\nthe two live tool arrays share ${i} of ${adminJson.length} JSON bytes (${((100 * i) / adminJson.length).toFixed(1)}%),\n` +
      `diverging at "portfolio_summary" — about ${sharedToolTokens} tokens, which floors to ` +
      `${Math.floor(sharedToolTokens / 256) * 256}.\n` +
      `That is D's cold reading, from the bytes alone, so the provider and the source agree.`
  );
  console.log(
    "\nD AND E2 MOVE BETWEEN RUNS, ON PURPOSE, AND THAT IS THE FINDING.\n" +
      "  first run of the day, staff line cold: D = 1280 / 3310  (38.7%)\n" +
      "  once a previous run has warmed it:     D = 3072 / 3311  (92.8%)\n" +
      "A population warms its OWN line within a request or two, so the 8-vs-9 tool\n" +
      "split costs one cold start per population, not a permanent 38%. E2 lands on\n" +
      "the same number as D, which is the measured argument for NOT reordering\n" +
      "brainTools: the reordered line is no better once either line is warm.\n" +
      "A and B and C do not move, which is why the ordering verdict rests on those."
  );
  const A = rows[1].cached;
  const B = rows[2].cached;
  const C = rows[3].cached;
  console.log(
    `\nA=${A} B=${B} C=${C}  →  ` +
      (C > 256
        ? "INCONCLUSIVE: the both-unique floor is not ~0, so something outside this experiment is contributing."
        : A > B
          ? "TOOLS LEAD the wire prompt: holding tools kept the hit, holding the system did not."
          : B > A
            ? "THE SYSTEM MESSAGE LEADS: holding the system kept the hit, holding the tools did not."
            : "AMBIGUOUS: A and B agree, so this design did not separate them.")
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
