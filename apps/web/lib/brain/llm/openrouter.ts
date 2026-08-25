import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { createAiSdkProvider } from "./ai-sdk.ts";
import type { LlmProvider } from "./types.ts";

/**
 * OpenRouter provider — 16.D.1, THE SECOND REAL ADAPTER.
 *
 * ── WHY THIS EXISTS, AND WHY IT IS NOT LiteLLM ──────────────────────────────
 *
 * Roadmap 16.D.1 names "LiteLLM behind the model layer". LiteLLM is a
 * standalone PYTHON PROXY SERVER; this codebase is TypeScript end to end and
 * has no host to run one on — the droplet is 16.D.5, deferred and gated on
 * Rupash. Adopting it literally would have meant building toward a proxy nobody
 * can start, which is this repo's own named failure: a control that looks
 * configured and is not.
 *
 * What 16.D.1 actually WANTS from that layer is routing and failover across
 * providers. OpenRouter delivers exactly that and needs no new infrastructure,
 * because it is itself a hosted multi-provider aggregator behind one
 * OpenAI-compatible endpoint. One key, one base URL, 419 models as of
 * 2026-08-25 — and, importantly, that includes `moonshotai/kimi-k2.6` and
 * `moonshotai/kimi-k3`, the two models already serving production directly.
 *
 * ── THE FAILOVER THIS BUYS, IN TWO LAYERS ───────────────────────────────────
 *
 * The `models` rows registered with this adapter are ordered so a tier degrades
 * gently rather than all at once:
 *
 *   order 1  kimi-k*             @ moonshot     api.moonshot.ai, direct
 *   order 2  moonshotai/kimi-k*  @ openrouter   THE SAME MODEL, another route
 *   order 3  openai/gpt-*        @ openrouter   a different vendor entirely
 *
 * Order 2 is the valuable one and is easy to overlook. The likeliest outage is
 * OUR path to Moonshot — the key, the account's rate limit, api.moonshot.ai
 * itself — not the Kimi weights becoming unavailable to the whole internet. In
 * that case routing the IDENTICAL model through another host changes nothing
 * about the answer, which is the best property a failover step can have. It
 * really is another host: measured on 2026-08-25, OpenRouter served
 * `moonshotai/kimi-k2.6` from Inceptron and `moonshotai/kimi-k3` from
 * DigitalOcean, neither of which is api.moonshot.ai.
 *
 * Order 3 is for the case order 2 cannot cover — the model family itself being
 * the problem — and accepts a different answer style as the price of answering
 * at all.
 *
 * ── NO NEW FAILOVER CODE. THIS IS STILL THE POINT ───────────────────────────
 *
 * Nothing here selects across providers. `loadChains()` orders a tier by
 * `fallback_order`, `pickModel()` skips a model that is cooling, and
 * `resolveProviderForTier()` turns the chosen model's `provider_key` into an
 * adapter. Registering rows is the whole wiring; this file only has to be a
 * well-behaved member of a chain that already existed.
 *
 * ── 16.A.3 PHASE 2 — AND IT STREAMS NOW, WHICH IT COULD NOT BEFORE ──────────
 *
 * This file used to carry a long, honest apology in place of a streaming
 * implementation: `onDelta` was accepted, warned about, and ignored, because
 * `moonshot.ts`'s `readStreamedBody` was ~120 lines carrying three subtle
 * invariants and `evals/streaming.mjs` pinned them by matching that ONE file's
 * source text. The two options were a second copy of a parser the gate pins to
 * one file, or moving the parser and rewriting the suite that guards it.
 *
 * 16.A.3 is the change that does the second thing. The parser now belongs to
 * the SDK, `ai-sdk.ts` is the one body both adapters share, and streaming is
 * not a per-adapter capability any more — so the gap closes as a CONSEQUENCE of
 * the swap rather than as extra work. `evals/openrouter.mjs` §4 asserted the
 * degradation and now asserts the delivery; it is the same section pointed at
 * what is true today rather than a check deleted because it went red.
 *
 * ── WHY THE DEDICATED PROVIDER AND NOT `openai-compatible` ──────────────────
 *
 * `@openrouter/ai-sdk-provider` is what 16.A.3 phase 1 exercised LIVE against
 * all four models migration 0153 registered, and it normalises the two wire
 * quirks this file previously handled by hand:
 *
 *   ① `reasoning` ARRIVES AS LITERAL `null` on models that do not reason.
 *      Measured 2026-08-25: `openai/gpt-4o-mini` and `openai/gpt-4.1-mini` both
 *      return the KEY with a null value. A presence test reads as "this model
 *      reasoned" for every model on the platform, and `String(value)` yields
 *      the four characters "null" — which is why an early probe reported a
 *      4-character thinking pass for gpt-4o-mini. It matters beyond tidiness:
 *      `LlmResponse.reasoning` feeds the complexity classifier, and feeding it
 *      "null" would be feeding it a token the model never emitted. Phase 1
 *      confirmed the SDK leaves `reasoningText` undefined for those models.
 *
 *   ② CACHED INPUT TOKENS ARE NESTED under `prompt_tokens_details`, where
 *      Moonshot reports `cached_tokens` at the top level of `usage`. Both
 *      spellings are read in `ai-sdk.ts`'s `cachedInputTokens()`.
 *
 * It also sends `stream_options: { include_usage: true }` unconditionally, so
 * this adapter has no `includeUsage` setting to forget — the mistake
 * `moonshot.ts` has to guard against explicitly.
 */

/**
 * Tier to model — THE FLOOR, used only when the registry is empty or
 * unreachable, exactly like moonshot.ts's own map. Normal operation reads
 * `models` and never touches this.
 *
 * These are the OpenAI models rather than the Kimi ones on purpose. The floor's
 * whole job is to answer when our configuration is unavailable, so it should
 * not itself depend on a third party choosing to host another vendor's weights.
 *
 * Verified against the live catalog on 2026-08-25 — model ids go stale, and two
 * of five plausible-sounding ids tried during research (`anthropic/
 * claude-3.5-haiku`, `google/gemini-2.0-flash-001`) were NOT in the real list.
 * Re-check with GET /api/v1/models before trusting any id in this file.
 */
const TIER_MODELS = {
  cheap: "openai/gpt-4o-mini",
  medium: "openai/gpt-4.1-mini",
  // Nothing is registered at `strong` for either provider, so this is reached
  // only through the built-in floor. Same value as medium, mirroring the way
  // moonshot.ts points both at kimi-k3.
  strong: "openai/gpt-4.1-mini",
} as const;

/**
 * Read inside the factory, never at module scope — `evals/openrouter.mjs`
 * repoints `OPENROUTER_BASE_URL` at a local fixture server between constructions.
 */
export function createOpenRouterProvider(): LlmProvider {
  const apiKey = process.env.OPENROUTER_API_KEY;
  const baseURL = process.env.OPENROUTER_BASE_URL;

  if (!apiKey) {
    throw new Error(
      "OPENROUTER_API_KEY is not set. Add it to apps/web/.env.local. " +
        "It is the failover half of the model layer (16.D.1): without it, a Moonshot " +
        "outage has nowhere to go and every tier fails with it."
    );
  }

  const openrouter = createOpenRouter({
    apiKey,
    ...(baseURL ? { baseURL } : {}),
  });

  return createAiSdkProvider({
    name: "openrouter",
    tierModels: TIER_MODELS,
    languageModel: (modelId) => openrouter(modelId),
    // OpenRouter attributes spend on its dashboard by these. Purely so a line on
    // Rupash's bill can be traced to this system rather than to an unlabelled key.
    headers: {
      "HTTP-Referer": "https://verz-company-brain-v2.vercel.app",
      "X-Title": "Verz Company Brain",
    },
  });
}
