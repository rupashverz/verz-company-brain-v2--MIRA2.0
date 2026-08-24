import type { SupabaseClient } from "@supabase/supabase-js";
import { cacheKey, canonicalCapabilities, normaliseQuestion, ANSWER_CACHE_KEY_VERSION } from "./answer-cache-key.ts";
import { promptDigest } from "./prompt-digest.ts";

/**
 * THE ANSWER CACHE — the request path's half of ROADMAP 16.A.5.
 *
 * Migration 0115 owns the table, the canonical-capability function, the expiry
 * and the two RPCs. This owns the three decisions that a CHECK constraint
 * cannot make, because they need the tool trace:
 *
 *   cacheEligibility()  may this turn be stored at all
 *   lookupAnswer()      is there a live entry for THESE rights
 *   storeAnswer()       write one
 *
 * Read 0115's header for the reasoning. This file carries the parts that are
 * enforced HERE rather than there, so that a reader of either half is told
 * where the other half is.
 *
 * ── NOTHING HERE MAY BREAK ANSWERING ────────────────────────────────────────
 *
 * A cache is an optimisation. Every failure path in this file — a missing
 * table, an RPC that does not exist yet, a PostgREST error, a thrown key
 * builder — resolves to "miss" or "not stored", logs, and lets the question be
 * answered normally. That is why 0115 can be applied AFTER this code deploys
 * and nothing breaks in the window between them (the migrate-before-deploy gap
 * CLAUDE.md documents, pointed the other way for once).
 *
 * The ONE exception is deliberate and is in `answer-cache-key.ts`: an absent
 * capability set throws rather than degrading, because degrading there means
 * computing the same key for "no redaction applied" and "no rights at all".
 *
 * ── RAW-NODE LOADABLE ───────────────────────────────────────────────────────
 *
 * `import type` for the Supabase client (erased), explicit `.ts` extensions on
 * both relative imports, and the tool trace is taken as a STRUCTURAL type
 * rather than imported from `trace.ts` — `ToolTrace` is assignable to it, and
 * importing the real type would drag `trace.ts`'s own `@/` aliases into the
 * eval's import graph and break `npm run check:eval-imports`.
 */

/**
 * Tools whose answer is computed against a MOVING WINDOW or against "now".
 *
 * This is the gate that a TTL cannot replace, and the distinction is worth
 * being precise about. A stale answer is one that WAS right; these are answers
 * that stop being right for a reason unrelated to their age.
 *
 *   expiring_services / expiring_maintenance
 *       Both take `days_ahead` and resolve it against
 *       `(now() at time zone 'Asia/Singapore')::date` inside
 *       `v_service_expiry` (0025). "What expires in the next 7 days" asked on
 *       Monday and on Thursday is the same normalised question with two
 *       different correct answers. No TTL shorter than the window is a cache,
 *       and one longer than it is wrong. **And both are the tools 16.A.9 found
 *       leaking prices to 112 non-Money staff on 2026-08-24**, so they are also
 *       the last two whose output should be sitting in a table.
 *
 *   live_site_check
 *       Its own description says "AS IT IS RIGHT NOW". Its whole purpose is to
 *       disagree with a stored record. Caching it inverts the tool.
 *
 * ── WHAT IS DELIBERATELY *NOT* ON THIS LIST, AND THE HONEST CAVEAT ──────────
 *
 * `client_360`, `website_360` and `find_client` also carry day-counts —
 * `days_until_end`, `days_until_expiry`, `contract_status`, `lifecycle`. They
 * are not listed because their date-dependence is COARSE: a contract ending in
 * 200 days is still active tomorrow. The failure is at the boundary — "expires
 * in 3 days" served on the day it means 2 — and that is exactly what the
 * midnight bound in `answer_cache_expiry()` closes. This is the one place the
 * TTL is doing real work rather than being a backstop, and it is why the bound
 * is Singapore midnight and not a round number of hours.
 *
 * If a tool is added that resolves a relative window, ADD IT HERE. The eval
 * asserts the list is non-empty and that each named tool actually exists in
 * `brainTools`, so a rename cannot silently empty the gate.
 */
export const TIME_SENSITIVE_TOOLS: readonly string[] = [
  "expiring_services",
  "expiring_maintenance",
  "live_site_check",
];

/** The shape `cacheEligibility` needs from a trace. `ToolTrace` satisfies it. */
export interface TraceLike {
  toolName: string;
  ok: boolean;
  resultRows: number | null;
}

export interface EligibilityInput {
  /** `identity.isServiceCaller`. */
  isServiceCaller: boolean;
  /** The route's `turnSource`. */
  turnSource: "human" | "eval" | "machine";
  /** `identity.capabilities`. Undefined for a service caller — a refusal, not a default. */
  capabilities?: Iterable<string> | null;
  answer: string;
  trace: readonly TraceLike[];
}

export interface Eligibility {
  cacheable: boolean;
  /** A short machine-readable reason, for the row, the log and the eval. */
  reason:
    | "ok"
    | "service_caller"
    | "eval_traffic"
    | "not_a_person"
    | "no_capabilities"
    | "empty_answer"
    | "no_tool_call"
    | "tool_errored"
    | "zero_row_result"
    | "time_sensitive_tool";
  /** The tools that ran, canonical order preserved, for the stored row. */
  toolsUsed: string[];
}

/**
 * May this turn be written to the cache?
 *
 * Every branch below is argued in 0115's header. The order matters only in that
 * the cheapest and most categorical checks come first, so the common refusals
 * (73.6% of traffic is a service caller) cost nothing.
 */
export function cacheEligibility(input: EligibilityInput): Eligibility {
  const toolsUsed = input.trace.map((t) => t.toolName);
  const no = (reason: Eligibility["reason"]): Eligibility => ({ cacheable: false, reason, toolsUsed });

  // A service caller's answer is UNREDACTED — the route passes
  // `capabilities: undefined` and tools.ts reads that as full money access.
  // There is no fingerprint under which it is safe to hand to a person.
  if (input.isServiceCaller) return no("service_caller");

  // Caching the eval suite makes the suite measure the cache.
  if (input.turnSource === "eval") return no("eval_traffic");

  // `machine` means no employee resolved. That includes an unknown person let
  // through by `allow_all` mode, who has ALL_CAPABILITIES and no identity —
  // not a population to write entries for. Whitelist mode is live, so this is
  // belt and braces rather than a live case.
  if (input.turnSource !== "human") return no("not_a_person");

  if (input.capabilities === undefined || input.capabilities === null) return no("no_capabilities");

  if (!input.answer || !input.answer.trim()) return no("empty_answer");

  // An answer with no tool call has no grounding in the database. It is the
  // cheapest to reproduce and the likeliest to be wrong.
  if (input.trace.length === 0) return no("no_tool_call");

  for (const t of input.trace) {
    if (!t.ok) return no("tool_errored");
    // The dead-end signal /admin/platform/quality already surfaces. 0105's
    // worked example is MIRA saying no client named CareCorner exists while
    // the client existed; freezing that serves the bug to everyone at once.
    if (t.resultRows === 0) return no("zero_row_result");
    if (TIME_SENSITIVE_TOOLS.includes(t.toolName)) return no("time_sensitive_tool");
  }

  return { cacheable: true, reason: "ok", toolsUsed };
}

/**
 * The feature flag, as a pure function so this file stays raw-Node loadable.
 *
 * The route reads `settingOrEnv("BRAIN_ANSWER_CACHE")` and passes the string.
 * DEFAULT OFF, which is 15.2.2's rule applied to a new key: wire a fallback to
 * what the code did YESTERDAY, not to what seems best. An unrecognised value
 * reads as off, never as on — the strict path, never the open one.
 */
export function isCacheEnabled(raw: string | null | undefined): boolean {
  const v = String(raw ?? "").trim().toLowerCase();
  return v === "on" || v === "true" || v === "1" || v === "enabled";
}

export interface CacheAddress {
  question: string;
  capabilities: Iterable<string>;
  assistantKey: string;
  channelKey: string;
  clientIdHint?: string | null;
  /**
   * The FULL assembled system prompt — base or pinned version, plus the
   * escalation block and the channel formatting block. Not the base prompt:
   * a cache must key on the bytes that were actually sent.
   */
  systemPrompt: string;
}

export interface ResolvedAddress {
  key: string;
  questionKey: string;
  capabilityKeys: string[];
  promptDigest: string;
  keyVersion: number;
}

/**
 * Everything the two calls need, computed once.
 *
 * The route resolves this BEFORE the reasoner runs (to look up) and reuses the
 * same object afterwards (to store). Computing it twice would let the two
 * disagree if anything in between mutated the prompt — which is exactly what
 * the escalation and formatting appends do.
 */
export function resolveAddress(input: CacheAddress): ResolvedAddress {
  const digest = promptDigest(input.systemPrompt);
  return {
    key: cacheKey({
      question: input.question,
      capabilities: input.capabilities,
      assistantKey: input.assistantKey,
      channelKey: input.channelKey,
      clientIdHint: input.clientIdHint ?? null,
      promptDigest: digest,
    }),
    questionKey: normaliseQuestion(input.question),
    capabilityKeys: canonicalCapabilities(input.capabilities),
    promptDigest: digest,
    keyVersion: ANSWER_CACHE_KEY_VERSION,
  };
}

export interface CacheHit {
  hit: true;
  answer: string;
  /** The model that produced the ORIGINAL answer. This turn ran no model. */
  originalModel: string | null;
  originalTier: string | null;
  originalProviderKey: string | null;
  /** The turn that produced it, so a hit is traceable to a real trace. */
  sourceConversationId: string | null;
  toolsUsed: string[];
  createdAt: string;
  expiresAt: string;
  /** Including this one. */
  hitCount: number;
}

export interface CacheMiss {
  hit: false;
  /** Why, so a hit rate can be reported against a reason rather than a gap. */
  reason: "disabled" | "not_eligible" | "miss" | "error";
  detail?: string;
}

/**
 * Look for a live entry for THESE rights.
 *
 * Goes through `answer_cache_take`, which filters on expiry, counts the hit and
 * re-checks the capability list against the stored column in one round trip.
 * See 0115 §4 for why all three belong together and why the re-check exists
 * even though the key already encodes the capabilities.
 *
 * ONE ROUND TRIP, on a path measured at 301ms against a 32.2s median answer
 * (16.B.16 / 16.A.11.1). A miss costs 0.9% of the wait it is trying to remove.
 */
export async function lookupAnswer(
  supabase: SupabaseClient,
  address: ResolvedAddress
): Promise<CacheHit | CacheMiss> {
  try {
    const { data, error } = await supabase.rpc("answer_cache_take", {
      p_key: address.key,
      p_capability_keys: address.capabilityKeys,
    });

    // Not optional. PostgREST returns an ERROR and a null `data` for a function
    // that does not exist — which, before 0115 is applied, is exactly the state
    // this is in. Unchecked it reads as an ordinary miss, which is the right
    // BEHAVIOUR and the wrong REPORT: nobody would ever learn the migration had
    // not landed. (CLAUDE.md, four bugs in one day.)
    if (error) {
      console.warn(`[answer-cache] lookup failed, treating as a miss — ${error.message}`);
      return { hit: false, reason: "error", detail: error.message };
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (!row) return { hit: false, reason: "miss" };

    return {
      hit: true,
      answer: row.answer,
      originalModel: row.model_used ?? null,
      originalTier: row.tier ?? null,
      originalProviderKey: row.provider_key ?? null,
      sourceConversationId: row.source_conversation_id ?? null,
      toolsUsed: row.tools_used ?? [],
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      hitCount: row.hit_count ?? 0,
    };
  } catch (e) {
    console.warn(`[answer-cache] lookup threw, treating as a miss — ${e instanceof Error ? e.message : String(e)}`);
    return { hit: false, reason: "error", detail: String(e) };
  }
}

export interface StoreInput {
  address: ResolvedAddress;
  question: string;
  assistantKey: string;
  channelKey: string;
  clientIdHint?: string | null;
  answer: string;
  modelUsed: string | null;
  tier: string | null;
  providerKey: string | null;
  toolsUsed: string[];
  sourceConversationId: string | null;
}

export interface StoreResult {
  stored: boolean;
  reason: "stored" | "error";
  expiresAt?: string;
  detail?: string;
}

/**
 * Write an entry.
 *
 * The caller must have run `cacheEligibility` first — this does not re-derive
 * it, because it has no trace to derive it from and a second opinion computed
 * from less information is worse than one. What it DOES do is rely on 0115's
 * constraints as the backstop: a blank answer, an empty `tools_used`, or an
 * uncanonical capability list is refused by the database, so a future caller
 * that skips the helper still cannot write an ungrounded or unaddressable row.
 *
 * The expiry is computed inside `answer_cache_store` by `answer_cache_expiry()`
 * and returned. It is NOT computed here, deliberately: a Singapore midnight
 * computed in a UTC-ish JavaScript runtime is migration 0025's bug rebuilt in a
 * second place.
 */
export async function storeAnswer(
  supabase: SupabaseClient,
  input: StoreInput
): Promise<StoreResult> {
  try {
    const { data, error } = await supabase.rpc("answer_cache_store", {
      p_key: input.address.key,
      p_key_version: input.address.keyVersion,
      p_question_key: input.address.questionKey,
      p_question: input.question,
      p_capability_keys: input.address.capabilityKeys,
      p_assistant_key: input.assistantKey,
      p_channel_key: input.channelKey,
      p_client_id_hint: input.clientIdHint ?? null,
      p_prompt_digest: input.address.promptDigest,
      p_answer: input.answer,
      p_model_used: input.modelUsed,
      p_tier: input.tier,
      p_provider_key: input.providerKey,
      p_tools_used: input.toolsUsed,
      p_source_conversation_id: input.sourceConversationId,
    });

    if (error) {
      console.warn(`[answer-cache] store failed — ${error.message}`);
      return { stored: false, reason: "error", detail: error.message };
    }
    return { stored: true, reason: "stored", expiresAt: data as unknown as string };
  } catch (e) {
    console.warn(`[answer-cache] store threw — ${e instanceof Error ? e.message : String(e)}`);
    return { stored: false, reason: "error", detail: String(e) };
  }
}

/**
 * What `ai_conversations.model_used` should say for a cache hit.
 *
 * ROADMAP 15.0.4.1 predicted this line: *"the moment it lands, that return
 * reports TIER_MODELS[tier] — a compile-time constant, not even the registry's
 * pick — as the model that answered. Seed null, widen ReasonResult.model to
 * string | null, and let a cache hit record no model, which is the truth."*
 *
 * `ai_conversations.model_used` is nullable (0003), so null is available. But
 * null there already means "not measured" for the Dify branch, and a cache hit
 * is a different fact: a model was NOT called, which is a stronger and more
 * useful statement than not knowing. So this returns a NAMED sentinel in the
 * same family as the existing `static:introduction`, and the original model
 * travels in `answer_cache.model_used` where a reader can still find it.
 *
 * The cost figure that goes with it is `0`, not null, and that is the one place
 * a zero is a claim rather than an absence: this turn genuinely spent nothing.
 */
export const CACHE_HIT_MODEL = "cache:hit";
