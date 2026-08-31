import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { createAiSdkProvider } from "./ai-sdk.ts";
import type { LlmProvider } from "./types.ts";

/**
 * Moonshot / Kimi provider.
 *
 * OpenAI-compatible chat/completions. Verified against the live API on
 * 2026-08-14: kimi-k3 returns well-formed tool_calls and correctly infers enum
 * arguments it was not explicitly given.
 *
 * Host is api.moonshot.ai (international), NOT api.moonshot.cn — the same key
 * returns "Invalid Authentication" against .cn, so this is a real distinction
 * and not a mirror.
 *
 * ── 16.A.3 PHASE 2 — THIS FILE USED TO BE 590 LINES OF HAND-WRITTEN CLIENT ──
 *
 * A `fetch` call, a `toWireMessages`, a `parseToolCalls`, a 120-line SSE
 * reassembler, a retry loop and a deadline. All of that moved to `ai-sdk.ts`,
 * which both adapters now share; what is left here is the three things that are
 * genuinely about Moonshot — where it lives, what a tier maps to, and which SDK
 * provider factory speaks its dialect.
 *
 * The old header argued for `fetch` over an SDK: *"the surface used here is one
 * endpoint, and a direct implementation keeps the deployed bundle small and
 * avoids an SDK version tracking a different vendor's API."* That was true while
 * there was ONE adapter and no streaming. It stopped being true twice over:
 * 16.A.4 added a streamed body parser whose invariants are subtle enough that
 * `evals/streaming.mjs` had to pin them by matching this file's SOURCE TEXT, and
 * 16.D.1 added a second adapter that could not stream at all rather than copy
 * that parser. Two hand-written clients where one could disagree with the other
 * is the shape this repo keeps paying for.
 *
 * ── WHY `@ai-sdk/openai-compatible` AND NOT `@ai-sdk/openai` ────────────────
 *
 * NOT A PREFERENCE. Measured in 16.A.3 phase 1, against the raw wire response of
 * the same call:
 *
 *   ① `@ai-sdk/openai` DROPS `reasoning_content`. It is an OpenAI-specific
 *      package and OpenAI does not send that field; `openai-compatible` reads
 *      `choice.message.reasoning_content ?? choice.message.reasoning` on both
 *      the blocking and the streaming path. Losing it is INVISIBLE — the token
 *      COUNT survives either way, so cost accounting still looks right — but
 *      `LlmResponse.reasoning` is what `lib/brain/router.ts`'s "content beats
 *      reasoning, last mention wins" rule reads, and that would go dark with
 *      nothing failing.
 *
 *   ② `createOpenAI({baseURL})(id)` — the BARE CALLABLE — dials OpenAI's
 *      `/v1/responses` endpoint, which Moonshot does not implement. The 404
 *      that comes back reads like a bad model id.
 *
 * `includeUsage: true` is the third measured requirement and the one that costs
 * money if missed: `@ai-sdk/openai-compatible` emits `stream_options:
 * { include_usage: true }` only when this setting is on, and it is OFF by
 * default. Exercised both ways live in phase 1 — with it unset, a fully
 * successful 72-part stream carrying real reasoning and text came back with
 * `usage: undefined`. Every streamed turn would then report zero tokens, cost
 * nothing, and be invisible to `assistants.spend_cap_usd`. A cheaper-looking
 * channel that is actually just unmeasured is worse than no figure.
 */

const DEFAULT_BASE_URL = "https://api.moonshot.ai/v1";

/**
 * Tier to model. Kept here so no calling code names a model, and so retuning
 * the mapping after the Section 5 benchmark is a one-file change.
 *
 * THE FLOOR, NOT THE MAPPING. `models` in the database decides which model
 * serves a tier; this is what answers when that table is empty or unreachable,
 * so an unfinished edit in the console cannot leave the reasoner with nothing
 * to call. Same built-in-as-floor arrangement as the system prompt.
 *
 * Context windows as reported by /v1/models on 2026-08-14:
 *   kimi-k3   262144
 *   kimi-k2.6 131072
 */
const TIER_MODELS = {
  // Classification and extraction over a few hundred sheet rows. Cheapest thing
  // that reliably emits a valid enum.
  cheap: "kimi-k2.6",
  // The v1 question loop.
  medium: "kimi-k3",
  // Multi-step investigation.
  strong: "kimi-k3",
} as const;

/**
 * EVERYTHING IS READ INSIDE THE FACTORY, never at module scope.
 *
 * `evals/openrouter.mjs` sets `MOONSHOT_BASE_URL` to a fake 503 server AFTER
 * importing this module, calls `resetLlmProvider()`, and expects the next
 * `providerFor("moonshot")` to dial the fake. A provider instance built at
 * module load would still be pointing at api.moonshot.ai, and the failover test
 * would quietly measure production.
 */
export function createMoonshotProvider(): LlmProvider {
  const apiKey = process.env.MOONSHOT_API_KEY;
  const baseURL = process.env.MOONSHOT_BASE_URL || DEFAULT_BASE_URL;

  if (!apiKey) {
    throw new Error(
      "MOONSHOT_API_KEY is not set. Add it to apps/web/.env.local. " +
        "Note the host is api.moonshot.ai (international), not api.moonshot.cn."
    );
  }

  const moonshot = createOpenAICompatible({
    name: "moonshot",
    baseURL,
    apiKey,
    // See the header. Without this every streamed turn is free and unmeasured.
    includeUsage: true,
  });

  return createAiSdkProvider({
    name: "moonshot",
    tierModels: TIER_MODELS,
    languageModel: (modelId) => moonshot(modelId),
    // 6.16.7. `thinking: {type:"disabled"}` is the ONE spelling Moonshot
    // actually honours — measured 2026-08-31 against the live API.
    // `reasoning_effort: "low"`, `reasoning_effort: "minimal"` and
    // `thinking_budget: 0` were every one of them ACCEPTED with a 200 and
    // changed nothing (26 reasoning tokens became 27, 30 and 25 against a
    // baseline of 26). **Three inert knobs that read as working** is exactly
    // the `client.money`-gates-nothing shape, and the only reason the right
    // one is known is that the probe measured effect rather than acceptance.
    //
    // Keyed by the provider name, which is how `@ai-sdk/openai-compatible`
    // routes extra body fields — the same string passed to
    // `createOpenAICompatible({name})` above, so the two cannot drift.
    //
    // A FUNCTION now (16.F.30.5), and Moonshot ignores its argument: every
    // model in `TIER_MODELS` is a Kimi reasoning model and takes the same
    // spelling. The signature changed for Anthropic's sake, where the cheap
    // tier's model REFUSES the equivalent parameter — and it is written this
    // way here rather than left as an object so there is one shape to reason
    // about instead of two.
    // 16.F.46. Now keyed on the TIER as well, because Anthropic needed
    // per-complexity options and one shape for both vendors beats two.
    // Moonshot's answer is unchanged: turn deliberation off on the cheap tier
    // when the operator has asked for it, and do nothing anywhere else.
    //
    // No high-effort equivalent here on purpose. Kimi's three other knobs —
    // `reasoning_effort: "low"`, `"minimal"` and `thinking_budget: 0` — were
    // every one of them ACCEPTED with a 200 and CHANGED NOTHING when
    // measured. Sending an unverified "think harder" parameter would be the
    // fourth of those: a control that reads as working.
    tierProviderOptions: (tier, _modelId, ctx) =>
      tier === "cheap" && ctx.fastTierEnabled
        ? { moonshot: { thinking: { type: "disabled" } } }
        : null,
  });
}
