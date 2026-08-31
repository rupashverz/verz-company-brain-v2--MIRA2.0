import { createAnthropic } from "@ai-sdk/anthropic";
import { createAiSdkProvider } from "./ai-sdk.ts";
import type { LlmProvider } from "./types.ts";

/**
 * Anthropic / Claude provider.
 *
 * Rupash, 2026-08-31: *"add the Claude API and give an option in backend to
 * make it a default. For now, KIMI is default but from the backend, we should
 * be able to change the default."*
 *
 * ── THIS ADAPTER EXISTED AS A THROW FOR TWO WEEKS, DELIBERATELY ─────────────
 *
 * `providerFor("anthropic")` threw rather than being stubbed, and 16.0.4's own
 * note explains why that mattered: an unbuilt provider must fail where the
 * REQUEST IS BUILT, not silently POST `claude-…` to api.moonshot.ai, where the
 * error would read like a Moonshot outage. This file removes the throw by
 * making the thing real, not by softening the failure.
 *
 * ── WHY `@ai-sdk/anthropic` AND NOT `@anthropic-ai/sdk` DIRECTLY ────────────
 *
 * Stated because it is a deviation from the general advice to reach Claude
 * through the official Anthropic SDK, and the reason is architectural rather
 * than convenience.
 *
 * `createAiSdkProvider` (`ai-sdk.ts`) already implements the whole
 * `LlmProvider` contract this system depends on: the tool-call loop's wire
 * shapes, streamed deltas, usage accounting including cached tokens, the
 * request deadline that returns `deadline:exceeded` rather than throwing, and
 * the retry/failover behaviour the reasoner is written against. Reaching for
 * the raw SDK would mean a SECOND implementation of all of it — and this
 * repo's most expensive recurring lesson is that two implementations of one
 * decision drift and then disagree (`readFixtureDates`, the merge rules, one
 * filter inside `v_service_expiry`).
 *
 * The rule that advice exists to protect is *do not reach Claude through an
 * OpenAI-compatible translation layer* — which is exactly what Moonshot uses
 * (`@ai-sdk/openai-compatible`) and exactly what this does NOT. `@ai-sdk/
 * anthropic` speaks the native Messages API: real `thinking` blocks, real
 * Anthropic tool-use blocks, real cache-control. So the shim the rule forbids
 * is avoided while one loop stays one loop.
 *
 * ── THE MODEL IDS ARE CURRENT, NOT RECALLED ────────────────────────────────
 *
 * Read off the bundled Claude API reference rather than from memory, because
 * this is precisely where a stale prior does damage: the ids carry **no date
 * suffix** (`claude-opus-5`, never `claude-opus-5-20260101`), and a
 * hallucinated suffix produces a 404 that reads like an outage.
 *
 *   cheap   claude-haiku-4-5    $1 / $5   per MTok   200K context
 *   medium  claude-sonnet-5     $2 / $10             1M
 *   strong  claude-opus-5       $5 / $25             1M
 *
 * The tiers mirror Moonshot's INTENT, not its prices. `cheap` classifies and
 * extracts; `medium` answers the v1 loop; `strong` is multi-step work. Claude
 * is dearer than Kimi at every tier — which is the point of leaving the
 * default alone and making the switch a console decision with the numbers on
 * screen, rather than a silent upgrade.
 *
 * ── WHAT THIS FILE DELIBERATELY DOES NOT DO ────────────────────────────────
 *
 * It does not set `thinking`, and it does not set `output_config.effort`.
 * Both are real and both are the NEXT item (6.16.7), and both change what an
 * answer costs and how long it takes. Wiring them here would make "switch the
 * provider" and "change how hard the model thinks" one indivisible change,
 * and the first is already a big enough thing to switch on its own. Claude
 * Opus 5 runs adaptive thinking by DEFAULT when the parameter is omitted, so
 * omitting it is the honest starting position rather than a gap.
 */

/**
 * Tier → model. Ids verified against the bundled reference on 2026-08-31.
 *
 * NO DATE SUFFIXES. The current ids are complete as written; appending a date
 * (the shape older Claude ids used) produces a model-not-found, and the first
 * thing anyone does with a 404 from a provider they just switched to is blame
 * the switch.
 */
const TIER_MODELS = {
  /** Classification and extraction. The only Claude model here with a 200K rather than 1M window, which none of these prompts approach. */
  cheap: "claude-haiku-4-5",
  /** The v1 question loop. */
  medium: "claude-sonnet-5",
  /** Multi-step investigation. */
  strong: "claude-opus-5",
} as const;

export function createAnthropicProvider(): LlmProvider {
  const apiKey = process.env.ANTHROPIC_API_KEY;

  // FAILS HERE, WITH THE FIX IN THE MESSAGE — the same contract the throw it
  // replaces had. A provider selected in the console but missing its key must
  // say so where it is constructed; a client built with an empty key fails
  // later, per request, as a 401 that reads like a revoked key rather than an
  // unset one.
  if (!apiKey) {
    throw new Error(
      "ANTHROPIC_API_KEY is not set. Add it to apps/web/.env.local for local runs, " +
        "and to the Vercel project for anything the deployment answers. The provider " +
        "row can be switched on in /admin/models, but nothing will answer without the key."
    );
  }

  // ── IDENTITY-LINKED KEYS NEED A WORKSPACE ID, AND THE ERROR DOES NOT SAY
  //    WHICH WORKSPACE ─────────────────────────────────────────────────────
  //
  // Found by probing the real API rather than by reading about it. The first
  // key supplied returned, on every model and every tier:
  //
  //   400 invalid_request_error — "anthropic-workspace-id is required when
  //   authenticating with an identity-linked API key; send the id of the
  //   workspace this request acts in."
  //
  // That is a property of the KEY, not of this adapter — the identical
  // request failed the same way through plain `curl`, which is how it was
  // separated from the code in about a minute. Anthropic issues two shapes:
  // a plain key that carries its own workspace, and an identity-linked key
  // that acts on behalf of a person and therefore has to be told which
  // workspace it is acting in.
  //
  // Supported here rather than left as "use a different key", because a
  // workspace id is NOT a secret (it names a workspace, it does not grant
  // anything) and because the alternative is a 400 on every request with a
  // message most people will read as the key being wrong.
  const workspaceId = process.env.ANTHROPIC_WORKSPACE_ID?.trim();

  const anthropic = createAnthropic({
    apiKey,
    // Omitted entirely when unset — sending an empty header is not the same as
    // sending none, and a plain key must keep working untouched.
    ...(workspaceId ? { headers: { "anthropic-workspace-id": workspaceId } } : {}),
  });

  return createAiSdkProvider({
    name: "anthropic",
    tierModels: TIER_MODELS,
    languageModel: (modelId) => anthropic(modelId),
    // ── 6.16.7 FOR CLAUDE — LOW EFFORT, NOT THINKING OFF ──────────────────
    //
    // Rupash, 2026-08-31: *"Ensure I will use Claude API also in near future
    // so it should take care of it also and not just KIMI."*
    //
    // Same goal as Moonshot's entry — a simple question should not pay for
    // deliberation it does not need — reached by the opposite mechanism,
    // because on Claude the mechanism Moonshot uses is actively unsafe.
    //
    // **Disabling thinking on Claude Opus 5 has a documented failure mode that
    // is silent in an agentic loop**: the model occasionally writes a tool
    // call into its VISIBLE TEXT instead of emitting a `tool_use` block. The
    // turn succeeds, the tool never runs, nothing raises, and the text then
    // pollutes later turns. For a system whose whole job is answering from
    // records via tools, that is the worst available failure — it looks like
    // an answer. Anthropic's own guidance is to leave thinking on and lower
    // `effort` instead, which cuts cost and latency without that risk.
    //
    // `effort: "low"` applies ONLY on the cheap tier (the classifier's
    // `simple`), so anything the router judged standard or hard still runs at
    // the default.
    //
    // ── WIRED, NOT YET MEASURED, AND THAT DISTINCTION IS THE POINT ────────
    //
    // `effort` is a first-class provider option in `@ai-sdk/anthropic` —
    // read off the installed package's own type definitions, not recalled —
    // so the SDK will certainly SEND it. Whether Claude ACTS on it has not
    // been shown here, because the key on file is identity-linked and every
    // probe 400s for a workspace id (see the block above).
    //
    // That gap is stated rather than glossed because the Moonshot half is a
    // standing warning about exactly this: `reasoning_effort: "low"`,
    // `reasoning_effort: "minimal"` and `thinking_budget: 0` were ALL
    // accepted there with a 200 and ALL inert. **Acceptance is not effect.**
    // `evals/thinking-auto.mjs` §5 holds the probe and prints UNMEASURED
    // rather than skipping, so this cannot quietly read as verified; it runs
    // for real the moment a workspace-scoped key exists.
    fastTierProviderOptions: { anthropic: { effort: "low" } },
  });
}
