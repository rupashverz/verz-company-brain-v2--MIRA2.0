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
  /**
   * ── SONNET, NOT HAIKU, AND IT WAS HAIKU UNTIL IT WAS MEASURED ───────────
   *
   * Rupash, 2026-08-31: *"use sonnet for basic/simple question for default for
   * Claude and use cache."* His instruction, and the measurements taken the
   * same day say the same thing for two independent reasons:
   *
   *   ① `claude-haiku-4-5` REFUSES `output_config.effort` — a hard 400, not a
   *      no-op. The cheap tier is the ONLY tier 6.16.7 applies that lever to,
   *      so with haiku here the speed setting could never fire on a simple
   *      Claude question, and an earlier version of that wiring would have
   *      failed every one of them.
   *
   *   ② `claude-haiku-4-5` did NOT cache a prefix the size of this system's
   *      real one (~3,400 tokens); sonnet and opus both did.
   *
   * So the cheap tier was the one tier that could use NEITHER lever. Sonnet
   * costs more per token and answers a simple question for less once effort
   * and caching apply — **the tier names describe the JOB, not the price.**
   */
  cheap: "claude-sonnet-5",
  /**
   * The v1 question loop. Deliberately the SAME model as cheap: 0087's unique
   * index on (provider_key, model_id) means one model cannot hold two rows in
   * `models`, so the cheap tier is the registered one and this is where medium
   * resolves from. The two agreeing here is what stops the floor and the
   * registry from quietly disagreeing (16.F.33 is the proper fix).
   */
  medium: "claude-sonnet-5",
  /** Multi-step investigation. */
  strong: "claude-opus-5",
} as const;

/**
 * Which Claude models accept `output_config.effort`, measured rather than
 * assumed (2026-08-31, live API, one request per model per setting).
 *
 * An ALLOWLIST, deliberately, and for the same reason `isExternalDomain()` in
 * the Lark sync is one: a denylist of models known to refuse the parameter
 * fails OPEN the moment a new model id appears — the new model would silently
 * be sent a parameter it may reject, and the failure is a 400 on every simple
 * question rather than something that degrades quietly. An unrecognised model
 * gets nothing, which costs a small optimisation and cannot cause an outage.
 *
 * `claude-haiku-4-5` is ABSENT ON PURPOSE and must stay absent: it answers
 * `400 "This model does not support the effort parameter"`.
 */
const EFFORT_CAPABLE_MODELS = new Set(["claude-sonnet-5", "claude-opus-5"]);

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
    // ── AND IT IS PER-MODEL, BECAUSE THE CHEAP TIER REFUSES IT ────────────
    //
    // MEASURED against the live API on 2026-08-31, once a workspace-scoped
    // key existed. This is the reason the config field became a function:
    //
    //   claude-haiku-4-5   400 — "This model does not support the effort
    //                      parameter". Also rejects adaptive thinking, and
    //                      returns NO thinking blocks at all.
    //   claude-sonnet-5    accepted — 4,000 output tokens -> 1,688
    //   claude-opus-5      accepted — 962 -> 619
    //
    // **haiku is the cheap tier, and the cheap tier is the ONLY tier this
    // fragment applies to.** A static `{ anthropic: { effort: "low" } }` —
    // which is what shipped for a few hours — would therefore have sent
    // `effort` to the one model that refuses it, and every SIMPLE question
    // through Claude would have failed with a 400. Not a missed optimisation:
    // an outage on the most common question shape there is.
    //
    // The near-miss is worth recording because the eval that should have
    // caught it could not: it asserted the fragment EXISTED and printed
    // UNMEASURED for whether it worked, and UNMEASURED is exactly where this
    // was hiding. The Moonshot half warns that acceptance is not effect;
    // this is the sharper version — **a lever that is not merely inert but
    // fatal, on the one tier it is aimed at.**
    //
    // Returning null for haiku is also the CORRECT behaviour rather than a
    // workaround: haiku does not deliberate, so there is nothing to reduce
    // (CP8 — a knob that turns off something already off proves nothing).
    // The fragment is kept, rather than dropped, so that a cheap tier
    // REMAPPED in the console to sonnet or opus still gets the benefit.
    fastTierProviderOptions: (modelId) =>
      EFFORT_CAPABLE_MODELS.has(modelId) ? { anthropic: { effort: "low" } } : null,
  });
}
