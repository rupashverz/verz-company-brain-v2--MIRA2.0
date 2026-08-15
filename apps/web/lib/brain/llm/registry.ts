import { supabaseService } from "@/lib/supabase";

/**
 * Which model serves which tier, from the database rather than from a constant.
 *
 * `TIER_MODELS` in moonshot.ts is the shipped default and stays as the floor —
 * same arrangement as the system prompt in assistant-config.ts, and for the same
 * reason. An empty table, an unreachable database or a half-finished edit must
 * not leave the reasoner with no model to call; it should fall back to
 * something known to work and say so in the log.
 *
 * CACHED FOR A MINUTE, deliberately. This is read on every question, and a
 * round trip per call to learn something that changes a few times a year is
 * waste. A minute is short enough that changing a model in the console feels
 * immediate and long enough that a busy hour is not a thousand lookups.
 */
export type Tier = "cheap" | "medium" | "strong";

interface Entry {
  modelId: string;
  providerKey: string;
}

let cache: { at: number; byTier: Partial<Record<Tier, Entry>> } | null = null;
const TTL_MS = 60_000;

export async function tierModels(): Promise<Partial<Record<Tier, Entry>>> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.byTier;

  try {
    const { data, error } = await supabaseService()
      .from("models")
      .select("model_id, provider_key, tier")
      .eq("status", "active")
      .not("tier", "is", null);

    if (error) throw error;

    const byTier: Partial<Record<Tier, Entry>> = {};
    for (const m of data ?? []) {
      // The partial unique index in 0038 makes one active model per tier a
      // database guarantee, so first-wins here is not a tie-break — it is
      // defensive against a future migration relaxing that.
      byTier[m.tier as Tier] ??= { modelId: m.model_id, providerKey: m.provider_key };
    }
    cache = { at: Date.now(), byTier };
    return byTier;
  } catch (err) {
    // Never throw. A model registry that can take the reasoner down is worse
    // than one that is occasionally a minute stale.
    console.error("[llm/registry] falling back to the built-in tier map", err);
    return {};
  }
}

/** Drops the cache so a console edit takes effect without waiting out the TTL. */
export function invalidateTierModels(): void {
  cache = null;
}
