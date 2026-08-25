import type { SupabaseClient } from "@supabase/supabase-js";
// The `.ts` extension is load-bearing, not tidiness: Node's ESM resolver needs
// it, and without it this module cannot be imported by a raw-Node eval at all.
// It went unnoticed until 16.D.1's suite became the first eval to reach this
// file — the same hazard CLAUDE.md records for lib/brain/llm/, which was also
// unloadable for exactly as long as nothing had tried. `check:eval-imports` is
// what caught it, on its first run against the new import graph.
import type { LlmUsage } from "./llm/types.ts";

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
 * CACHED INPUT IS PRICED SEPARATELY, and it is not a rounding adjustment.
 *
 * This file used to say cached input "is not subtracted", which was accurate
 * and made every figure an overstatement. Moonshot bills prefix-cached tokens
 * at $0.30/Mtok against $3.00 — a tenth — and it caches automatically, which a
 * direct probe confirmed: two identical prompts two seconds apart, and the
 * second reported 1,536 of 1,713 tokens served from cache.
 *
 * On a question where input is 27x output, mispricing 90% of the input is not
 * a small error in the total; it is most of the total.
 *
 * When a model has no cached rate recorded, cached tokens fall back to the
 * FULL input rate. That direction is deliberate: an unknown discount should
 * overstate the bill rather than understate it.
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
    .select("input_cost_per_mtok, output_cost_per_mtok, cached_input_cost_per_mtok")
    .eq("model_id", modelId)
    .maybeSingle();

  if (error) return { costUsd: null, reason: `price lookup failed: ${error.message}` };
  if (!model) return { costUsd: null, reason: `model "${modelId}" is not in the registry` };
  if (model.input_cost_per_mtok == null || model.output_cost_per_mtok == null) {
    return { costUsd: null, reason: `no prices set for "${modelId}"` };
  }

  // `inputTokens` is the TOTAL the provider billed for, cached portion
  // included — so the cached share has to be taken out before applying the
  // full rate, or it gets charged twice.
  //
  // Clamped at zero because the two numbers come from different fields of the
  // provider's response, and a report where cached exceeds total would
  // otherwise produce a negative cost that looks like a credit.
  const cachedTokens = Math.min(usage.cachedInputTokens ?? 0, usage.inputTokens);
  const uncachedTokens = Math.max(usage.inputTokens - cachedTokens, 0);
  const cachedRate = model.cached_input_cost_per_mtok ?? model.input_cost_per_mtok;

  const cost =
    (uncachedTokens / 1_000_000) * Number(model.input_cost_per_mtok) +
    (cachedTokens / 1_000_000) * Number(cachedRate) +
    (usage.outputTokens / 1_000_000) * Number(model.output_cost_per_mtok);

  // numeric(10,6) in the column; rounding here keeps the stored value and the
  // one this function returns identical, rather than differing in the last
  // place depending on which one you read.
  return { costUsd: Math.round(cost * 1e6) / 1e6 };
}
