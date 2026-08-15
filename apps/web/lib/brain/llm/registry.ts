import { supabaseService } from "@/lib/supabase";

/**
 * Which model serves which tier — and what to fall back to when the first
 * choice is running out.
 *
 * Rupash: "once the rate limit about to hit or reach then switch the mode
 * automatically to next model... some models has limit like claude has 4 hours
 * limit... but some are purchased token that has no limit."
 *
 * A tier is now a CHAIN, not a single model: every active model with that tier,
 * in `fallback_order`. The first one still under its quota wins.
 *
 * THREE THINGS WORTH KNOWING ABOUT THE FALLBACK RULE:
 *
 * 1. It switches at the WARNING threshold (90% by default), not at the wall.
 *    Hitting a provider's hard limit means an error mid-answer, in front of
 *    whoever asked. Crossing 90% means switching quietly between questions,
 *    which nobody notices — and quiet is the whole point.
 *
 * 2. If EVERY model in the chain looks exhausted, it uses the last one anyway
 *    and logs loudly. Our quota figures are a local mirror of the provider's
 *    accounting and can be wrong — refusing to try, on our own estimate, when
 *    the provider might still answer, is worse than letting the provider
 *    refuse. Their error is also more informative than our guess.
 *
 * 3. A model with `fallback_order` NULL is never auto-selected, so registering
 *    one to benchmark does not quietly put it into production traffic.
 *
 * CACHED FOR A MINUTE, which now covers usage as well as configuration. The
 * alternative is a usage query per tier per question; a minute of staleness on
 * a 90% threshold is immaterial, because the threshold exists precisely so
 * there is room to be slightly wrong.
 */
export type Tier = "cheap" | "medium" | "strong";

interface Entry {
  modelId: string;
  providerKey: string;
  /** Present when the model carries a quota and we could measure it. */
  usedPct?: number;
  exhausted: boolean;
}

interface Snapshot {
  at: number;
  chains: Partial<Record<Tier, Entry[]>>;
}

let cache: Snapshot | null = null;
const TTL_MS = 60_000;

async function loadChains(): Promise<Partial<Record<Tier, Entry[]>>> {
  const supabase = supabaseService();

  const { data: models, error } = await supabase
    .from("models")
    .select("model_id, provider_key, tier, fallback_order, quota_amount, quota_unit, quota_warn_pct")
    .eq("status", "active")
    .not("tier", "is", null)
    .not("fallback_order", "is", null)
    .order("fallback_order");

  if (error) throw error;

  const chains: Partial<Record<Tier, Entry[]>> = {};

  for (const m of models ?? []) {
    let usedPct: number | undefined;
    let exhausted = false;

    if (m.quota_amount != null && m.quota_unit) {
      const { data: usage } = await supabase.rpc("model_usage", { p_model_id: m.model_id });
      const row = Array.isArray(usage) ? usage[0] : usage;
      if (row) {
        const used =
          m.quota_unit === "tokens"
            ? Number(row.used_tokens)
            : m.quota_unit === "requests"
              ? Number(row.used_requests)
              : Number(row.used_usd);
        usedPct = (used / Number(m.quota_amount)) * 100;
        exhausted = usedPct >= (m.quota_warn_pct ?? 90);
      }
    }

    (chains[m.tier as Tier] ??= []).push({
      modelId: m.model_id,
      providerKey: m.provider_key,
      usedPct,
      exhausted,
    });
  }

  return chains;
}

async function snapshot(): Promise<Partial<Record<Tier, Entry[]>>> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.chains;
  try {
    const chains = await loadChains();
    cache = { at: Date.now(), chains };
    return chains;
  } catch (err) {
    // Never throw. A registry that can take the reasoner down is worse than one
    // that is occasionally a minute stale, or absent — the caller falls back to
    // the built-in tier map.
    console.error("[llm/registry] falling back to the built-in tier map", err);
    return {};
  }
}

/** The whole chain for a tier, in order — for the admin screen. */
export async function tierChains(): Promise<Partial<Record<Tier, Entry[]>>> {
  return snapshot();
}

/**
 * The model that should serve this tier right now.
 *
 * Returns undefined when the tier has no configured chain, which the provider
 * reads as "use the built-in constant".
 */
export async function pickModel(tier: Tier): Promise<Entry | undefined> {
  const chain = (await snapshot())[tier];
  if (!chain?.length) return undefined;

  const usable = chain.find((e) => !e.exhausted);
  if (usable) {
    // Say it out loud when this is not the first choice, so a silent
    // downgrade is not invisible in the logs while somebody wonders why
    // answers changed character.
    if (usable !== chain[0]) {
      console.warn(
        `[llm/registry] ${tier}: falling back to ${usable.modelId} — ` +
          `${chain[0].modelId} is at ${chain[0].usedPct?.toFixed(0)}% of quota`
      );
    }
    return usable;
  }

  const last = chain[chain.length - 1];
  console.error(
    `[llm/registry] ${tier}: every model in the chain is at or past its quota ` +
      `(${chain.map((e) => `${e.modelId} ${e.usedPct?.toFixed(0)}%`).join(", ")}). ` +
      `Using ${last.modelId} anyway — our figures mirror the provider's and can be wrong, ` +
      `and their refusal is more informative than our guess.`
  );
  return last;
}

/** Back-compat for callers that just want the map. */
export async function tierModels(): Promise<Partial<Record<Tier, Entry>>> {
  const out: Partial<Record<Tier, Entry>> = {};
  for (const tier of ["cheap", "medium", "strong"] as const) {
    const picked = await pickModel(tier);
    if (picked) out[tier] = picked;
  }
  return out;
}

/** Drops the cache so a console edit takes effect without waiting out the TTL. */
export function invalidateTierModels(): void {
  cache = null;
}
