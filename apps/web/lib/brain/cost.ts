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
  usage: LlmUsage | undefined,
  /**
   * ── 16.F.41 — THE PROVIDER, BECAUSE model_id ALONE STOPPED BEING UNIQUE ──
   *
   * 0087 put a unique index on (provider_key, model_id) and this function was
   * written against it: `.eq("model_id", …).maybeSingle()`, no provider.
   *
   * That constraint is also what made a provider unable to serve two tiers
   * with one model — the reason the `strong` tier held NO rows for any
   * provider and every hard question resolved through the code floor unseen.
   * Rupash's provider/model redesign needs one model registered per
   * complexity, so the index has to widen to include the tier.
   *
   * **The moment it widens, `maybeSingle()` starts erroring** — two rows for
   * one model_id — and `computeCost` returns null for every priced call. Not
   * a visible break: costs simply stop accumulating, which is the 0048 defect
   * (every figure ~34% wrong, nothing saying so) with the sign flipped. So the
   * lookup is disambiguated BEFORE the index moves, not after.
   *
   * Optional, because one caller (the fan-out ledger) genuinely does not know
   * the provider. Without it the old behaviour applies, with the guard below
   * catching the case it cannot resolve.
   */
  providerKey?: string | null
): Promise<CostBreakdown> {
  if (!usage) return { costUsd: null, reason: "no usage reported" };

  // Matched on `model_id` — the exact string the provider echoed back — not on
  // our own `key`. The provider is the authority on what answered the request,
  // and a request served by a model we never registered should show up as
  // unpriced rather than being silently attributed to something else.
  // NOT `.maybeSingle()` ANY MORE. One model may hold a row per tier, and the
  // prices on those rows are properties of the MODEL, so any of them prices
  // the call identically. `limit(2)` is deliberate: it is enough to detect
  // rows that DISAGREE, which is the only way this can be ambiguous, without
  // pulling a whole family back on every question.
  const lookup = async (id: string) => {
    let q = supabase
      .from("models")
      .select("provider_key, input_cost_per_mtok, output_cost_per_mtok, cached_input_cost_per_mtok")
      .eq("model_id", id);
    if (providerKey) q = q.eq("provider_key", providerKey);
    return q.limit(2);
  };

  let { data: rows, error } = await lookup(modelId);
  if (error) return { costUsd: null, reason: `price lookup failed: ${error.message}` };

  // ── 16.F.48 — ANTHROPIC ANSWERS WITH A DATED SNAPSHOT OF THE ALIAS ───────
  //
  // FOUND ON LIVE TRAFFIC, minutes after Claude became the default provider.
  // We request `claude-haiku-4-5`; Anthropic echoes back
  // `claude-haiku-4-5-20251001`, the concrete snapshot the alias resolved to.
  // `model_used` is taken from what the PROVIDER said — deliberately, since
  // the vendor is the authority on which model actually answered — so the
  // exact match against the registry found nothing and **every Claude answer
  // was recorded with `cost_usd = null`.**
  //
  // That is the silent-undercount shape this repo has paid for twice already
  // (0048's 34% overstatement, and `usage: undefined` making every streamed
  // turn free). It reads as working: answers are correct, the ledger is full,
  // and only the money column is quietly empty. With Anthropic as the default
  // it would have blinded both spend reporting AND `assistants.spend_cap_usd`
  // — a cap that cannot see spend does not cap anything.
  //
  // Registering the dated ids is not the fix: they change whenever the alias
  // is repointed, so the registry would need editing on Anthropic's schedule.
  // The alias is what we asked for and what we priced.
  //
  // NARROW ON PURPOSE. Only a TRAILING eight-digit date is stripped, and only
  // when the exact id found nothing, and the retry is still scoped to the
  // same provider. A model genuinely absent from the registry must still come
  // back unpriced and say so — that report is what makes an unregistered
  // model visible instead of being silently priced as something else.
  if (!rows?.length) {
    const undated = modelId.replace(/-\d{8}$/, "");
    if (undated !== modelId) {
      const retry = await lookup(undated);
      if (retry.error) return { costUsd: null, reason: `price lookup failed: ${retry.error.message}` };
      rows = retry.data;
    }
  }

  if (!rows?.length) return { costUsd: null, reason: `model "${modelId}" is not in the registry` };

  const model = rows[0];
  // AMBIGUITY IS REPORTED, NOT AVERAGED. Two providers can legitimately offer
  // the same model_id at different prices — `moonshotai/kimi-k3` via
  // OpenRouter is not billed like `kimi-k3` direct — so pricing one without
  // knowing which is a guess dressed as a figure. 0087's own header made the
  // same call about the router: a duplicate must resolve to an error, never
  // to "whichever row came back first".
  if (
    rows.length > 1 &&
    (rows[1].input_cost_per_mtok !== model.input_cost_per_mtok ||
      rows[1].output_cost_per_mtok !== model.output_cost_per_mtok)
  ) {
    return {
      costUsd: null,
      reason:
        `"${modelId}" is registered at more than one price` +
        (providerKey ? ` under ${providerKey}` : " and no provider was supplied") +
        " — priced as unknown rather than guessed",
    };
  }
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
