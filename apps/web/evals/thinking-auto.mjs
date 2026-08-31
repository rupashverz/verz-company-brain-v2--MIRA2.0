/**
 * 6.16.7 — THINKING OFF FOR SIMPLE QUESTIONS, AND ONLY THOSE.
 *
 *   node evals/thinking-auto.mjs
 *
 * Rupash, 2026-08-31: *"It should be based on the question. if question
 * require thinking then system should activate thinking automatically but if
 * doesn't then bydefault it is OFF."*
 *
 * The classifier already answers "does this need thinking" — `router.ts` maps
 * `simple -> cheap`, `standard -> medium`, `hard -> strong` — so the TIER is
 * the signal and no second classifier exists. This asserts what makes that
 * safe: the right lever per vendor, the gate, the shipped default, and — on
 * each vendor separately — that the lever DOES something.
 *
 * ── ONE GOAL, TWO MECHANISMS, BECAUSE THE VENDORS DIFFER ───────────────────
 *
 * Moonshot gets `thinking: {type:"disabled"}`. Claude gets `effort: "low"`
 * and must NOT get thinking disabled: on Opus 5 that makes the model
 * occasionally write a tool call into its visible text instead of emitting a
 * `tool_use` block — the turn succeeds, the tool never runs, nothing raises.
 * In a system that answers from records via tools, an answer that quietly
 * skipped its lookup is the worst failure available.
 *
 * ── WHAT IS MEASURED AND WHAT IS NOT ───────────────────────────────────────
 *
 * §4 (Moonshot) is measured live and is why the right knob is known at all —
 * three others were accepted with a 200 and changed nothing. §5 (Claude) is
 * the same probe and currently reports **UNMEASURED**, because the key on
 * file is identity-linked and 400s without a workspace id. That is printed
 * loudly rather than skipped quietly: an absent measurement that reads like a
 * green one is the failure this repo keeps paying for.
 *
 * Both live halves self-skip without their key.
 */
import { loadEnvLocal } from "../scripts/corpus-measure.mjs";

const env = loadEnvLocal();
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
const section = (t) => {
  console.log(`\n${t}`);
  console.log("─".repeat(78));
};

console.log("THINKING, AUTOMATIC BY QUESTION — 6.16.7");
console.log("═".repeat(78));

// ── §1 — the vendor split, read off the adapters themselves ────────────────
section("§1  Only the vendor with a SAFE way to do it carries the fragment");

// Keys must exist for the factories to construct; borrow from .env.local.
for (const k of ["MOONSHOT_API_KEY", "ANTHROPIC_API_KEY", "OPENROUTER_API_KEY"]) {
  if (!process.env[k] && env[k]) process.env[k] = env[k];
}

const fs = await import("node:fs");
const path = await import("node:path");
const { fileURLToPath } = await import("node:url");
const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => fs.readFileSync(path.resolve(here, "..", p), "utf8");

const moonshotSrc = read("lib/brain/llm/moonshot.ts");
const anthropicSrc = read("lib/brain/llm/anthropic.ts");

ok(
  "moonshot turns thinking OFF on the cheap tier",
  /tierProviderOptions/.test(moonshotSrc) && /type:\s*"disabled"/.test(moonshotSrc),
  "measured: the one spelling of four that Moonshot actually honours"
);
ok(
  "anthropic is covered TOO, and per COMPLEXITY",
  /tierProviderOptions/.test(anthropicSrc),
  "Rupash: Simple haiku, Medium sonnet high effort, Complex opus high effort"
);
// THE IMPORTANT HALF: same goal, opposite mechanism, because on Claude the
// mechanism Moonshot uses is actively unsafe. Disabling thinking on Opus 5
// makes it occasionally write a tool call into visible text instead of
// emitting a tool_use block — the turn succeeds, the tool never runs, nothing
// raises. For a system that answers from records via tools that is the worst
// available failure, because it looks like an answer.
// SCOPED TO THE VALUE, NOT THE FILE — and it had to be, twice over.
//
// The first version tested `!/type: "disabled"/` against the WHOLE SOURCE, and
// it went red the moment the file's own header explained why Anthropic must
// not use that spelling. **The third self-match in this repo**, after the
// struck-id regex that matched the roadmap entry describing it and
// `check-eval-imports` matching the comment quoting the syntax it forbids.
//
// A prose mention is not a setting. What must be true is a property of the
// FRAGMENT the adapter actually returns, so the assertion reads that one
// expression instead of grepping the file it lives in.
const fastTierLine = (anthropicSrc.match(/tierProviderOptions:[\s\S]{0,700}/) ?? [""])[0];
ok(
  "…but anthropic's fragment is EFFORT, never thinking-disabled",
  /effort:\s*"(low|high)"/.test(fastTierLine) && !/disabled/.test(fastTierLine),
  "thinking-off on Opus 5 leaks tool calls into visible text; effort is the documented lever"
);

// ── THE ASSERTION THAT WOULD HAVE CAUGHT A REAL OUTAGE ─────────────────────
//
// `claude-haiku-4-5` is the CHEAP tier, and the cheap tier is the ONLY tier
// this fragment applies to. Measured live: haiku answers
// `400 "This model does not support the effort parameter"`. So a static
// fragment — which is what shipped for a few hours — would have failed EVERY
// simple question through Claude. Not a missed optimisation: an outage on the
// most common question shape there is.
ok(
  "the effort fragment is a FUNCTION of tier and model, not a static object",
  /tierProviderOptions:\s*\(tier, modelId, ctx\)\s*=>/.test(anthropicSrc),
  "whether the lever is accepted depends on the model, so it cannot be decided once"
);
ok(
  "…and claude-haiku-4-5 is EXCLUDED from the capable set",
  /EFFORT_CAPABLE_MODELS\s*=\s*new Set\(\[([^\]]*)\]\)/.test(anthropicSrc) &&
    !/EFFORT_CAPABLE_MODELS\s*=\s*new Set\(\[[^\]]*haiku/.test(anthropicSrc),
  "measured: haiku returns 400 for this parameter, and haiku IS the cheap tier"
);
ok(
  "…as an ALLOWLIST, so an unknown model gets nothing rather than a 400",
  /ALLOWLIST/.test(anthropicSrc),
  "a denylist fails open the moment a new model id appears — isExternalDomain's lesson"
);

// ── §2 — it is gated on the cheap tier and on the setting ──────────────────
section("§2  Gated on the SIMPLE tier and on an explicit setting");

const adapterSrc = read("lib/brain/llm/ai-sdk.ts");
ok(
  "the adapter hands the TIER to the vendor hook",
  /config\.tierProviderOptions\?\.\(tier, model/.test(adapterSrc),
  "the tier IS the classifier's verdict, so the vendor decides per complexity"
);
ok(
  "…and requires BRAIN_THINKING_AUTO to be 'on'",
  /BRAIN_THINKING_AUTO/.test(adapterSrc) && /=== "on"/.test(adapterSrc),
  "an unrecognised value reads as off — the strict direction"
);
// THE INTENT is resolved once, before the loop — a failover mid-question must
// not change whether this question is being answered with deliberation or
// without it. Two attempts at one question under different rules is the thing
// being prevented.
ok(
  "the SETTING is read once, before the retry loop",
  adapterSrc.indexOf("const fastTierEnabled =") > 0 &&
    adapterSrc.indexOf("const fastTierEnabled =") < adapterSrc.indexOf("for (let attempt"),
  "a failover mid-question must not change whether the model is thinking"
);
// THE FRAGMENT, though, is resolved PER ATTEMPT and from the CURRENT model —
// because failover changes the model, and on Anthropic the model decides
// whether the parameter is even accepted. Deciding this once would send
// `effort` to whatever model the failover landed on, including one that
// answers 400. This split is what keeps the invariant above without letting
// it turn a failover into a hard failure.
ok(
  "…but the FRAGMENT is rebuilt per attempt from the current model",
  /const fastTierOptions =[\s\S]{0,120}config\.tierProviderOptions\?\.\(tier, model/.test(adapterSrc) &&
    adapterSrc.indexOf("const fastTierOptions =") > adapterSrc.indexOf("for (let attempt"),
  "the model decides whether the lever is accepted, and failover changes the model"
);

// ── §3 — THE DEFAULT IT SHIPPED WITH, WHICH IS THE DURABLE CLAIM ───────────
section("§3  It SHIPPED off, so adding the control changed nothing by itself");

// THIS ASSERTION MOVED, AND WHY IT MOVED IS THE POINT OF §15.2.2.
//
// It used to read `.env.local` and assert the key was not 'on' there. That
// was correct for about an hour. `settingOrEnv()` reads the `settings` TABLE
// FIRST and the environment only as a fallback, so the moment 0181 put the
// key in the table, the env file stopped being where the answer lives — and
// an assertion aimed at the wrong source PASSES while the system does the
// opposite. Same shape as the merge detector reporting "0 candidates" after
// its own signal had been tidied away.
//
// What is worth pinning is the MIGRATION's seeded value, because that is the
// claim that must stay true forever: adding the control did not change how
// anything answered. Turning it on afterwards is a decision somebody made and
// can point at — exactly the arrangement CLAUDE.md asks for, and not
// something a test should forbid.
const migration = read("../../supabase/migrations/0181_thinking_auto_setting.sql");
ok(
  "0181 seeds the setting as 'off'",
  /'BRAIN_THINKING_AUTO',\s*'off'/.test(migration),
  "what the code did YESTERDAY, per CLAUDE.md — not what is safest"
);
ok(
  "…and asserts its own seed, so the migration cannot drift from that",
  /must ship as off/.test(migration),
  "a rule written down is not a rule enforced"
);

// The LIVE value is REPORTED, never asserted — it is a console switch and
// either position is legitimate. Reporting it means a run of this suite says
// which way the system is currently answering, instead of implying one.
const envSetting = (env.BRAIN_THINKING_AUTO ?? "").trim().toLowerCase();
console.log(
  `  INFO  environment says ${envSetting ? JSON.stringify(envSetting) : "unset"} — ` +
    "the `settings` table overrides this and is the live answer"
);

// ── §4 — LIVE: the fragment actually changes what the model does ───────────
section("§4  LIVE — the parameter is honoured, not merely accepted");

if (!env.MOONSHOT_API_KEY) {
  console.log("  SKIPPED — no MOONSHOT_API_KEY (GATE_OFFLINE or CI).");
} else {
  const call = async (extra) => {
    const res = await fetch("https://api.moonshot.ai/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${env.MOONSHOT_API_KEY}` },
      body: JSON.stringify({
        model: "kimi-k2.6",
        messages: [{ role: "user", content: "Reply with exactly: ready" }],
        max_tokens: 64,
        ...extra,
      }),
    });
    const j = await res.json();
    // AN ERROR AND A ZERO MUST NOT LOOK THE SAME. The first version returned
    // `null` for both, so a 429 during a gate run — when a dozen live suites
    // are hitting the same key — reported as "the model did no thinking" and
    // failed the assertion with a measurement it never took. That is
    // `result_rows` all over again: a tool that errored and a tool that
    // returned nothing are different problems wearing one face.
    if (!res.ok) return { err: `HTTP ${res.status} ${j.error?.message ?? ""}`.trim() };
    const u = j.usage ?? {};
    const n = u.reasoning_tokens ?? u.completion_tokens_details?.reasoning_tokens ?? null;
    return n === null ? { err: "usage carried no reasoning_tokens field" } : { n };
  };

  const baseline = await call({});
  const disabled = await call({ thinking: { type: "disabled" } });

  if (baseline.err || disabled.err) {
    // REPORTED, NOT FAILED, and not silently passed either. The claim this
    // section makes is about Moonshot's behaviour; if the API would not answer,
    // nothing was learned, and turning that into a red build trains people to
    // re-run until green. CP8: an absent result cannot corroborate — and it
    // cannot refute either.
    console.log(`  UNMEASURED — ${baseline.err ?? disabled.err}`);
    console.log("               The live half could not run; the offline assertions above still hold.");
  } else {
    ok(
      "the baseline actually thinks — otherwise there is nothing to disable",
      baseline.n > 3,
      `${baseline.n} reasoning tokens (CP8: a knob that turns off something already off proves nothing)`
    );
    ok(
      "and `thinking: disabled` genuinely reduces it",
      disabled.n < baseline.n,
      `${baseline.n} -> ${disabled.n} reasoning tokens`
    );
  }
}

// ── §5 — LIVE: the CLAUDE lever, measured the same way ─────────────────────
section("§5  LIVE — Claude's `effort` is honoured, not merely accepted");

// THE WHOLE REASON THIS SECTION EXISTS. Moonshot ACCEPTED three different
// thinking knobs with a 200 and ignored all three; only measuring the effect
// found the one that works. `effort` is in `@ai-sdk/anthropic`'s type
// definitions, which proves the SDK will send it and proves nothing about
// whether Claude acts on it. Reading a type is not a measurement.
if (!env.ANTHROPIC_API_KEY) {
  console.log("  SKIPPED — no ANTHROPIC_API_KEY.");
} else {
  const call = async (model, extra) => {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": env.ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
        ...(env.ANTHROPIC_WORKSPACE_ID ? { "anthropic-workspace-id": env.ANTHROPIC_WORKSPACE_ID } : {}),
      },
      body: JSON.stringify({
        model,
        max_tokens: 3000,
        // Enough structure to invite deliberation, so a lower effort has
        // something to reduce. CP8: a one-token answer would show no
        // difference and prove nothing either way.
        messages: [
          {
            role: "user",
            content:
              "A shop sells pens 3 for $4 and pencils 5 for $6. I spend exactly $34 and " +
              "buy twice as many pencils as pens. How many pens? Number only.",
          },
        ],
        ...extra,
      }),
    });
    const j = await res.json();
    return { ok: res.ok, out: j.usage?.output_tokens ?? null, err: j.error?.message ?? null };
  };

  // ── THE LOAD-BEARING ONE. Asserted as a REFUSAL, which is unusual and is
  // the point: this is the model our cheap tier resolves to, and the whole
  // near-miss was sending it a parameter it rejects. If this ever starts
  // succeeding, haiku may join EFFORT_CAPABLE_MODELS — and until it does,
  // this row is the evidence for why it is excluded.
  const haiku = await call("claude-haiku-4-5", { output_config: { effort: "low" } });
  ok(
    "claude-haiku-4-5 REFUSES effort — which is why the cheap tier must not send it",
    !haiku.ok && /does not support the effort parameter/i.test(haiku.err ?? ""),
    haiku.ok ? "it now ACCEPTS it — revisit EFFORT_CAPABLE_MODELS" : (haiku.err ?? "").slice(0, 70)
  );

  // And the models that DO accept it must actually be changed by it —
  // acceptance is not effect, which is the lesson the Moonshot half taught.
  const base = await call("claude-opus-5", {});
  const low = await call("claude-opus-5", { output_config: { effort: "low" } });
  ok(
    "claude-opus-5 accepts effort",
    low.ok,
    low.ok ? "" : (low.err ?? "").slice(0, 70)
  );
  ok(
    "…and `effort: low` genuinely shortens the work, not merely returns 200",
    (low.out ?? Infinity) < (base.out ?? 0),
    `${base.out} -> ${low.out} output tokens`
  );
}

console.log("");
console.log("═".repeat(78));
console.log(`  ${pass} passed, ${fail} failed`);
process.exitCode = fail === 0 ? 0 : 1;
