import { createMoonshotProvider } from "./moonshot.ts";
import { createOpenRouterProvider } from "./openrouter.ts";
import { settingOrEnv } from "../../settings.ts";
import { pickModel, type Tier } from "./registry.ts";
import type { LlmProvider } from "./types.ts";

export * from "./types.ts";

/**
 * Which adapter handles a request.
 *
 * ── WHAT THIS USED TO DO, AND WHY IT WAS WRONG (16.0.4, 2026-08-21) ─────────
 *
 * One adapter for the whole process, chosen from `BRAIN_LLM_PROVIDER` at first
 * call and cached forever. Meanwhile `models.provider_key` was loaded by the
 * registry on every request and thrown away at the call site. So the column
 * that names a model's vendor decided nothing, and an environment variable
 * decided everything — including for models it had never heard of.
 *
 * The failure that arrangement is one console click away from: add an active
 * Claude row in the tier the classifier picks, and `claude-…` is POSTed to
 * api.moonshot.ai. The error that comes back reads like a Moonshot outage.
 *
 * ── HOW IT WORKS NOW ────────────────────────────────────────────────────────
 *
 * The MODEL is chosen first, and the model's `provider_key` selects the
 * adapter. `providerFor()` is the only place a vendor key becomes an
 * implementation, so an unknown or unbuilt provider fails HERE, loudly, rather
 * than as a malformed request to somebody else's endpoint.
 *
 * `BRAIN_LLM_PROVIDER` survives as a ONE-RELEASE FALLBACK for the case where
 * the registry is empty or unreachable — the same built-in-as-floor
 * arrangement as `TIER_MODELS` and the system prompt. It is no longer how the
 * decision is normally made, and it should be deleted once a release has
 * passed without `resolveProviderForTier` falling through to it.
 */

/**
 * Vendor key -> adapter. THE list; there is no second one anywhere.
 *
 * Deliberately not mirrored into the registry as a "which adapters exist"
 * filter: that would need registry -> adapters -> moonshot -> registry, a
 * cycle, and two lists that can disagree. `model_providers.status` carries
 * "may this vendor serve traffic" and a human sets it; this map carries "have
 * we written the code", and the two questions are genuinely different.
 */
const ADAPTERS: Record<string, () => LlmProvider> = {
  moonshot: createMoonshotProvider,

  // 16.D.1. The first genuinely second adapter this codebase has had, and the
  // reason the map above stopped being a list of one. OpenRouter is itself a
  // multi-provider aggregator behind one OpenAI-compatible endpoint, so this
  // single entry is what gives every tier a failover partner — including
  // `moonshotai/kimi-k*`, the same models Moonshot serves directly, reached by
  // a different route. See openrouter.ts for why LiteLLM was not adopted
  // literally.
  openrouter: createOpenRouterProvider,

  // ANTHROPIC IS STILL DELIBERATELY ABSENT rather than stubbed, and 16.D.1 did
  // not change that. Writing it is straightforward, but a second untested path
  // built before there is anything to benchmark it against is how a worse model
  // ships looking like a better one. It lands with the golden corpus (16.A.1),
  // where it can be compared with Moonshot on the same questions instead of
  // assumed. `model_providers` still carries `anthropic` as INACTIVE, and
  // `providerFor("anthropic")` still throwing is what evals/provider-routing.mjs
  // asserts — that behaviour is load-bearing, not leftover.
  //
  // Worth noting that Claude models ARE reachable today through the entry
  // above: OpenRouter lists seventeen tool-capable `anthropic/*` ids. That is a
  // route to those weights, not an Anthropic adapter, and the distinction is
  // real — a native adapter is where explicit `cache_control` would live, which
  // is the thing the interface's own header calls out as vendor-specific.
};

const cache = new Map<string, LlmProvider>();

/** Every vendor key with a working adapter. For diagnostics and the console. */
export function builtProviders(): string[] {
  return Object.keys(ADAPTERS);
}

/**
 * The adapter for one vendor key.
 *
 * Throws on a key with no adapter. That is the intended behaviour and the
 * point of the function: a model row naming a vendor we cannot talk to is a
 * configuration error, and the useful moment to say so is before a request is
 * built, not after some other vendor rejects it.
 */
export function providerFor(providerKey: string): LlmProvider {
  const key = providerKey?.toLowerCase?.() ?? "";

  const hit = cache.get(key);
  if (hit) return hit;

  const make = ADAPTERS[key];
  if (!make) {
    const known = builtProviders().join(", ") || "(none)";
    throw new Error(
      `No LLM adapter for provider "${providerKey}". Built adapters: ${known}. ` +
        `A models row naming this provider cannot be served — either build the ` +
        `adapter or set model_providers.status to something other than 'active' ` +
        `so the registry stops offering its models.`
    );
  }

  const made = make();
  cache.set(key, made);
  return made;
}

/**
 * The adapter that should serve this tier right now, chosen from the model the
 * registry would pick.
 *
 * Falls back to `BRAIN_LLM_PROVIDER` only when the registry offers nothing —
 * an empty `models` table, an unreachable database, every provider switched
 * off. In that state the adapter's own `TIER_MODELS` floor is what will answer,
 * so something has to decide whose floor it is.
 */
export async function resolveProviderForTier(
  tier: Tier,
  /**
   * Whether the request will carry tools (16.0.4.3). Passed through so the
   * adapter chosen here is one that can serve the request that follows —
   * otherwise this could resolve to a vendor whose only model in the tier is
   * about to be filtered out inside `chat()`.
   */
  opts: { needsTools?: boolean } = {}
): Promise<LlmProvider> {
  const picked = await pickModel(tier, { needsTools: opts.needsTools });
  if (picked?.providerKey) return providerFor(picked.providerKey);

  const fallback = (settingOrEnv("BRAIN_LLM_PROVIDER") || "moonshot").toLowerCase();
  console.warn(
    `[llm] no model available for tier "${tier}" — falling back to ` +
      `BRAIN_LLM_PROVIDER="${fallback}" and its built-in tier map. ` +
      `Check models.status and model_providers.status.`
  );
  return providerFor(fallback);
}

/**
 * The env-var provider, unchanged in behaviour.
 *
 * @deprecated Superseded by `resolveProviderForTier`. Kept for the one release
 * in which `scripts/` and `evals/` still reach for a provider without naming a
 * tier. Do not add callers.
 */
export function getLlmProvider(): LlmProvider {
  const name = (settingOrEnv("BRAIN_LLM_PROVIDER") || "moonshot").toLowerCase();
  return providerFor(name);
}

/** Test seam. Drops cached adapters so a settings or env change takes effect. */
export function resetLlmProvider(): void {
  cache.clear();
}
