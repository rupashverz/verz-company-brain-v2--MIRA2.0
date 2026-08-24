import type { Tier } from "./llm/registry.ts";

/**
 * §16.F.12 — an agent's own bias on top of the tier the complexity classifier
 * chose. `assistants.model_profile` was dead since 0029 (NULL on every row,
 * read by nothing); migration 0144 drops it and adds the three columns this
 * file reads: `preferred_tier`, `fallback_tier`, `task_ceiling_tier`.
 *
 * Deliberately NOT a second routing mechanism. `routeQuestion()` in
 * `router.ts` and `pickModel()`/`ESCALATION` in `llm/registry.ts` are
 * untouched by this file — it only decides which `Tier` gets HANDED to them,
 * the same way a service caller's `forced` tier already does at the one call
 * site in `app/api/brain/ask/route.ts` this composes with.
 *
 * ── PRECEDENCE, all three applied in this fixed order ────────────────────────
 *
 * 1. preferred_tier — stands in for the hardcoded "medium" literal
 *    `routeQuestion` returns when `model_routing` is OFF (label
 *    "routing-off"). Never overrides a genuine classifier verdict: routing
 *    back on for an assistant makes this column irrelevant to it again, so
 *    the two controls cannot fight over the same question.
 *
 * 2. task_ceiling_tier — clamps DOWN only. Whatever tier step 1 produced is
 *    capped at this one if it ranks higher. Mirrors the up-costs-money /
 *    down-costs-quality asymmetry `ESCALATION` already applies in
 *    `registry.ts`, decided once per assistant instead of once per failure.
 *
 * 3. fallback_tier — tried instead of the tier steps 1-2 produced, but ONLY
 *    when that tier has no active, non-exhausted model configured at all
 *    right now. Reads the exact same registry snapshot `pickModel` itself
 *    would consult (`tierChains()`), so this never disagrees with what
 *    `pickModel` is about to do — it just changes the STARTING tier before
 *    the registry's own generic escalation runs. Deliberately narrower than
 *    `ESCALATION`, which already handles the transient busy/quota case for
 *    every caller; this is the structural case only.
 *
 * A service caller's explicit forced tier is applied by the CALLER, after
 * this function returns, and is never passed through it — see the comment at
 * the ask route's call site for why that order is load-bearing.
 */

const TIER_RANK: Record<Tier, number> = { cheap: 0, medium: 1, strong: 2 };

function isTier(v: unknown): v is Tier {
  return v === "cheap" || v === "medium" || v === "strong";
}

export interface AgentModelPolicy {
  preferredTier: Tier | null;
  fallbackTier: Tier | null;
  taskCeilingTier: Tier | null;
}

/**
 * Parses the raw row shape `assistants.select("preferred_tier, fallback_tier,
 * task_ceiling_tier")` returns. Returns null for "no policy at all" — either
 * the row genuinely has all three columns NULL (every row today), or the
 * columns are simply absent from the object (the pre-migration shape, or a
 * caller that only selected a subset) — both read as "behave exactly as
 * before", which is the point: a partially-migrated deploy must never invent
 * an override from missing data.
 */
export function readModelPolicy(
  row:
    | {
        preferred_tier?: string | null;
        fallback_tier?: string | null;
        task_ceiling_tier?: string | null;
      }
    | null
    | undefined
): AgentModelPolicy | null {
  if (!row) return null;
  const preferredTier = isTier(row.preferred_tier) ? row.preferred_tier : null;
  const fallbackTier = isTier(row.fallback_tier) ? row.fallback_tier : null;
  const taskCeilingTier = isTier(row.task_ceiling_tier) ? row.task_ceiling_tier : null;
  if (!preferredTier && !fallbackTier && !taskCeilingTier) return null;
  return { preferredTier, fallbackTier, taskCeilingTier };
}

export interface RoutedTier {
  tier: Tier;
  /** routeQuestion()'s own label — "routing-off", "simple"/"standard"/"hard", "error", or an unparsed snippet. */
  label: string;
}

/** The subset of registry.ts's `Entry` this file needs — structural, so no import of the un-exported type is required. */
export interface ChainEntry {
  exhausted: boolean;
}

export interface PolicyResult {
  tier: Tier;
  /**
   * What fired, in order, for the routing_label column — e.g.
   * "preferred:cheap+ceiling:cheap". Null when the policy changed nothing,
   * which keeps `routing_label` byte-for-byte identical to today for every
   * assistant with no policy set.
   */
  policyApplied: string | null;
}

export function applyModelPolicy(
  routed: RoutedTier,
  policy: AgentModelPolicy | null,
  chains: Partial<Record<Tier, ChainEntry[]>>
): PolicyResult {
  if (!policy) return { tier: routed.tier, policyApplied: null };

  let tier = routed.tier;
  const applied: string[] = [];

  // 1. preferred_tier — only when routing produced no live verdict for THIS
  // question (routing is off for this assistant). See file header.
  if (routed.label === "routing-off" && policy.preferredTier) {
    tier = policy.preferredTier;
    applied.push(`preferred:${tier}`);
  }

  // 2. task_ceiling_tier — clamps down only, never up.
  if (policy.taskCeilingTier && TIER_RANK[tier] > TIER_RANK[policy.taskCeilingTier]) {
    tier = policy.taskCeilingTier;
    applied.push(`ceiling:${tier}`);
  }

  // 3. fallback_tier — only when the tier settled on above is structurally
  // unusable right now: no chain at all, or every model in it exhausted.
  // Cooldown (transient busy) is deliberately NOT checked here — it self
  // heals inside pickModel's own ESCALATION within the minute, and this
  // column is for the case that does not.
  if (policy.fallbackTier && policy.fallbackTier !== tier) {
    const chain = chains[tier];
    const structurallyUnusable = !chain || chain.length === 0 || chain.every((e) => e.exhausted);
    if (structurallyUnusable) {
      tier = policy.fallbackTier;
      applied.push(`fallback:${tier}`);
    }
  }

  return { tier, policyApplied: applied.length ? applied.join("+") : null };
}
