import { supabaseService } from "../../supabase.ts";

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
  /** 0093. False means: never send this model tool definitions. */
  supportsTools: boolean;
  /**
   * 0093. Smallest completion budget at which this model answers at all.
   * Null when nobody has probed it; the adapter treats that as no floor.
   */
  minCompletionTokens: number | null;
  /** Present when the model carries a quota and we could measure it. */
  usedPct?: number;
  exhausted: boolean;
  /**
   * 16.F.42. This model position WITHIN its provider and tier (0185). Carried
   * on the entry so the chain can be sorted provider-first without a second
   * query, and so a reader can see why one model precedes another.
   */
  fallbackOrder: number | null;
}

interface Snapshot {
  at: number;
  chains: Partial<Record<Tier, Entry[]>>;
}

let cache: Snapshot | null = null;
const TTL_MS = 60_000;

/**
 * Models that just told us they were busy, and when to try them again.
 *
 * A 429 is a different fact from a quota being spent, and conflating them
 * costs either money or answers. Quota exhaustion is durable — the model is
 * done for the window. Overload is momentary: the provider is busy for
 * everyone right now and will not be in thirty seconds.
 *
 * Before this, a 429 retried the SAME model three times with backoff and then
 * failed the answer. Under real load — several people asking MIRA at once —
 * that is the worst available behaviour: it waits, hammers the busy model, and
 * gives up, while a perfectly idle model sits in the same tier unused.
 *
 * IN-MEMORY, PER INSTANCE, AND DELIBERATELY SO. A shared store would let every
 * Vercel instance learn from one instance's 429, which sounds better until you
 * price it: a write on every failure and a read on every model choice, to save
 * at most one wasted request per instance for something that resolves itself in
 * under a minute. Each instance learning independently is cheap and
 * self-healing; a stale shared cooldown would route around a model that
 * recovered.
 */
const coolingUntil = new Map<string, number>();

/** Mark a model busy. Called by the provider when it sees a 429 or a 5xx. */
export function coolDown(modelId: string, ms = 30_000): void {
  coolingUntil.set(modelId, Date.now() + ms);
  console.warn(`[llm/registry] ${modelId} cooling down for ${Math.round(ms / 1000)}s`);
}

/**
 * ── 16.F.43 — A WHOLE PROVIDER CAN BE UNAVAILABLE, NOT JUST A MODEL ───────
 *
 * Rupash: *"If Anthropic has no remaining credits … the system should not
 * keep trying multiple Anthropic models that all use the same unavailable
 * account/credit pool. Instead, it should mark Anthropic as unavailable and
 * move to Moonshot."*
 *
 * The distinction is not cosmetic and it was found the hard way: with the
 * grid filled, a hard question failed over from a cooling Moonshot onto
 * Anthropic and came back
 *
 *   400 — anthropic-workspace-id is required when authenticating with an
 *         identity-linked API key
 *
 * That is a PROPERTY OF THE CREDENTIAL, identical for every Claude model, so
 * walking opus → sonnet would have produced the same 400 twice for nothing.
 * Worse, a 400 is not retryable, so the question died there rather than
 * falling through to a provider that works.
 *
 * Cooled for LONGER than a model (five minutes against thirty seconds),
 * because a busy model recovers on its own and a bad key does not. It is
 * still a cooldown rather than a status write: a credential fixed in Vercel
 * must heal without anybody remembering to re-enable a provider in the
 * console, and a process-local cooldown expires by itself.
 */
const providerCoolingUntil = new Map<string, number>();

export function coolDownProvider(providerKey: string, ms = 300_000): void {
  providerCoolingUntil.set(providerKey, Date.now() + ms);
  console.warn(
    `[llm/registry] PROVIDER ${providerKey} marked unavailable for ${Math.round(ms / 1000)}s — ` +
      `its other models share the same credential, so they are skipped too`
  );
}

export function isProviderCooling(providerKey: string): boolean {
  const until = providerCoolingUntil.get(providerKey);
  if (!until) return false;
  if (Date.now() >= until) {
    providerCoolingUntil.delete(providerKey);
    return false;
  }
  return true;
}

function isCooling(modelId: string): boolean {
  const until = coolingUntil.get(modelId);
  if (!until) return false;
  if (Date.now() >= until) {
    coolingUntil.delete(modelId);
    return false;
  }
  return true;
}

/**
 * Where to look when a whole tier is unavailable.
 *
 * UP FIRST, ALWAYS. Escalating costs money and is safe; downgrading risks a
 * worse answer to a question that was judged to need a better model. That
 * asymmetry decided the order: a hard question answered on `medium` because
 * `strong` was busy is a quality regression nobody asked for, so it is the last
 * resort rather than the first.
 */
const ESCALATION: Record<Tier, Tier[]> = {
  cheap: ["medium", "strong"],
  medium: ["strong", "cheap"],
  // Nothing above strong, so its only fallback is down — and that is the one
  // case worth logging as a real degradation rather than a routine switch.
  strong: ["medium", "cheap"],
};

async function loadChains(): Promise<Partial<Record<Tier, Entry[]>>> {
  const supabase = supabaseService();

  // WHICH PROVIDERS MAY SERVE A REQUEST AT ALL (16.0.4).
  //
  // Read first and separately, rather than as a PostgREST embed: two rows, one
  // trivial query, and no dependence on an FK's generated relationship name.
  // `error` is checked because a bad column name returns an ERROR and a null
  // `data`, which reads exactly like "no providers" — and "no providers" here
  // would empty every chain and silently drop the reasoner onto TIER_MODELS.
  const { data: providers, error: provErr } = await supabase
    .from("model_providers")
    .select("key, status, priority")
    .eq("status", "active");

  if (provErr) throw provErr;

  const usable = new Set((providers ?? []).map((p) => p.key));

  // ── 16.F.42 — PROVIDER FIRST, THEN MODEL WITHIN THAT PROVIDER ───────────
  //
  // Rupash: *"only one provider will work at the time and not two … the
  // system should exhaust the available suitable models within the
  // current/default provider before moving to the next provider."*
  //
  // The chain used to be ONE interleaved list ordered by `fallback_order`
  // across the whole tier, so it read moonshot(1) → openrouter(2) →
  // openrouter(3) → anthropic(4): vendors mixed by construction, and no way
  // to say "finish this provider first". 0185 made position unique per
  // (provider, tier) instead and gave providers their own priority; this is
  // where that becomes the order things are actually tried in.
  //
  // The DEFAULT provider is simply the head of this list — derived from
  // priority and status, never stored, so it cannot disagree with the order
  // it is derived from. Disable the first and the next one becomes default on
  // the next request, with no edit anywhere.
  const providerRank = new Map<string, number>(
    (providers ?? []).map((p) => [p.key as string, (p.priority as number) ?? 99])
  );

  const { data: models, error } = await supabase
    .from("models")
    // ONE STRING LITERAL, not a concatenation. supabase-js parses this select
    // STATICALLY to type the result; split across a `+` it cannot, and every
    // field access below degrades to GenericStringError. Long line, real reason.
    .select("model_id, provider_key, tier, fallback_order, quota_amount, quota_unit, quota_warn_pct, supports_tools, min_completion_tokens")
    .eq("status", "active")
    .not("tier", "is", null)
    .not("fallback_order", "is", null)
    .order("fallback_order");

  if (error) throw error;

  const chains: Partial<Record<Tier, Entry[]>> = {};

  for (const m of models ?? []) {
    // A model whose PROVIDER is switched off is not selectable, however active
    // the model row itself says it is. Before 16.0.4 this check did not exist,
    // so `model_providers.status` was a control that changed nothing on the
    // answering path — and an operator who had just disabled a provider would
    // reasonably believe its models were out of rotation.
    if (!usable.has(m.provider_key)) {
      console.warn(
        `[llm/registry] skipping ${m.model_id}: provider "${m.provider_key}" is not active`
      );
      continue;
    }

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
      supportsTools: m.supports_tools,
      minCompletionTokens: m.min_completion_tokens ?? null,
      usedPct,
      exhausted,
      fallbackOrder: m.fallback_order ?? null,
    });
  }

  // 16.F.42. THE ORDER THINGS ARE ACTUALLY TRIED IN. The query orders by
  // `fallback_order`, which is now a position WITHIN a provider — so sorting
  // by it alone would interleave vendors again, exactly what 0185 stopped the
  // schema from being able to express. Provider priority first, position
  // second: every model of the highest-priority provider, in its own order,
  // before any model of the next.
  for (const tier of Object.keys(chains) as Tier[]) {
    chains[tier]!.sort(
      (a, b) =>
        (providerRank.get(a.providerKey) ?? 99) - (providerRank.get(b.providerKey) ?? 99) ||
        (a.fallbackOrder ?? 99) - (b.fallbackOrder ?? 99)
    );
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
export interface PickOptions {
  /**
   * Restrict the pick to one provider's models (16.0.4).
   *
   * An adapter passes its own key. Without it, this returns the best model in
   * the tier REGARDLESS OF VENDOR — including during FAILOVER, which re-picks
   * mid-request on the path least likely to be watched.
   */
  providerKey?: string;
  /**
   * The request carries tool definitions (16.0.4.3).
   *
   * A model with `supports_tools = false` is not offered for it. The failure
   * being avoided is not an API error — it is a model that ACCEPTS the request,
   * ignores the tools, and answers from nothing, which is fluent, confident and
   * sourceless. Filtering at selection means the tier's next model answers
   * rather than the question failing.
   */
  needsTools?: boolean;
}

export async function pickModel(tier: Tier, opts: PickOptions = {}): Promise<Entry | undefined> {
  const all = await snapshot();
  const { providerKey, needsTools } = opts;

  const usable = (e: Entry) =>
    (!providerKey || e.providerKey === providerKey) && (!needsTools || e.supportsTools);

  const chains: Partial<Record<Tier, Entry[]>> =
    providerKey || needsTools
      ? Object.fromEntries(Object.entries(all).map(([t, list]) => [t, list.filter(usable)]))
      : all;

  // 1. Within the requested tier: first model that is neither out of quota nor
  //    currently busy. This is the ordinary path and the common case.
  const chain = chains[tier];
  const available = chain?.find(
    (e) => !e.exhausted && !isCooling(e.modelId) && !isProviderCooling(e.providerKey)
  );
  if (available) {
    if (chain && available !== chain[0]) {
      const first = chain[0];
      console.warn(
        `[llm/registry] ${tier}: using ${available.modelId} — ${first.modelId} is ` +
          `${isCooling(first.modelId) ? "busy" : `at ${first.usedPct?.toFixed(0)}% of quota`}`
      );
    }
    return available;
  }

  // 2. The whole tier is spent or busy. Try another tier, UP before down.
  //    Rupash: "if all cheap models busy then can go with others" — and the
  //    order matters, because escalating costs money while downgrading costs
  //    answer quality.
  for (const alt of ESCALATION[tier]) {
    const altPick = chains[alt]?.find((e) => !e.exhausted && !isCooling(e.modelId));
    if (!altPick) continue;

    const worse = alt === "cheap" || (tier === "strong" && alt === "medium");
    const line =
      `[llm/registry] ${tier} tier is fully busy or spent — using ${altPick.modelId} (${alt}) instead`;
    // A downgrade is a quality event and deserves error level; an upgrade is
    // just a slightly larger bill and belongs at warn.
    if (worse) console.error(`${line}. This is a DOWNGRADE — the answer may be weaker than intended.`);
    else console.warn(line);
    return altPick;
  }

  // 3. Nothing anywhere is both in-quota and idle. Use the requested tier's
  //    last model regardless: our quota figures mirror the provider's
  //    accounting and can be wrong, cooldowns are guesses about the near
  //    future, and a real refusal from the provider is more informative than
  //    our own estimate — and infinitely more useful than refusing to try.
  const last = chain?.[chain.length - 1];
  if (last) {
    console.error(
      `[llm/registry] every model in every tier is busy or over quota. Using ${last.modelId} anyway.`
    );
  }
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
