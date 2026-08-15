import type { SupabaseClient } from "@supabase/supabase-js";
import type { LlmUsage } from "./llm/types";

/**
 * What a call cost, in dollars, at the prices in force right now.
 *
 * WHY IT IS COMPUTED HERE AND STORED, RATHER THAN DERIVED ON READ
 *
 * Prices change. Sonnet 5 is on an introductory rate that ends 2026-08-31;
 * Moonshot's will move too. A cost figure recomputed later against whatever the
 * price list says then is not what the call cost — it is a number that looks
 * authoritative and answers a question nobody asked. So the dollars are stamped
 * onto the row at the time, and the price list is free to change afterwards.
 *
 * Returns null rather than 0 when the price is unknown. Zero is a claim that
 * something was free, and a model registered without prices has simply not been
 * priced yet — the console can then say "unpriced" instead of quietly reporting
 * a fleet of free calls.
 *
 * CACHED INPUT IS NOT SUBTRACTED. Providers bill cached prefix tokens at a
 * discount rather than at nothing, and the discount differs per vendor, so
 * treating them as free would understate the bill. `cachedInputTokens` is
 * recorded separately for whoever eventually wants to model it properly.
 */
export interface CostBreakdown {
  costUsd: number | null;
  /** Present when the model isn't in the registry, or has no prices set. */
  reason?: string;
}

export async function computeCost(
  supabase: SupabaseClient,
  modelId: string,
  usage: LlmUsage | undefined
): Promise<CostBreakdown> {
  if (!usage) return { costUsd: null, reason: "no usage reported" };

  // Matched on `model_id` — the exact string the provider echoed back — not on
  // our own `key`. The provider is the authority on what answered the request,
  // and a request served by a model we never registered should show up as
  // unpriced rather than being silently attributed to something else.
  const { data: model, error } = await supabase
    .from("models")
    .select("input_cost_per_mtok, output_cost_per_mtok")
    .eq("model_id", modelId)
    .maybeSingle();

  if (error) return { costUsd: null, reason: `price lookup failed: ${error.message}` };
  if (!model) return { costUsd: null, reason: `model "${modelId}" is not in the registry` };
  if (model.input_cost_per_mtok == null || model.output_cost_per_mtok == null) {
    return { costUsd: null, reason: `no prices set for "${modelId}"` };
  }

  const cost =
    (usage.inputTokens / 1_000_000) * Number(model.input_cost_per_mtok) +
    (usage.outputTokens / 1_000_000) * Number(model.output_cost_per_mtok);

  // numeric(10,6) in the column; rounding here keeps the stored value and the
  // one this function returns identical, rather than differing in the last
  // place depending on which one you read.
  return { costUsd: Math.round(cost * 1e6) / 1e6 };
}
