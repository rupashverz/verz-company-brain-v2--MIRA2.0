import {
  LlmError,
  type LlmChatOptions,
  type LlmMessage,
  type LlmProvider,
  type LlmResponse,
  type LlmToolCall,
} from "./types.ts";
import { pickModel, coolDown } from "./registry.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Exponential backoff with jitter: ~1s, ~2s, capped at 5s. Same shape and same
 * reason as moonshot.ts — the reasoner makes several tool rounds per question,
 * so without jitter every round of every concurrent question retries on the
 * same beat and arrives at an already-overloaded provider together.
 */
const backoffMs = (attempt: number) =>
  Math.min(1000 * 2 ** (attempt - 1), 5000) + Math.floor(Math.random() * 400);

/**
 * OpenRouter provider — 16.D.1, THE SECOND REAL ADAPTER.
 *
 * ── WHY THIS EXISTS, AND WHY IT IS NOT LiteLLM ──────────────────────────────
 *
 * Roadmap 16.D.1 names "LiteLLM behind the model layer". LiteLLM is a
 * standalone PYTHON PROXY SERVER; this codebase is TypeScript end to end and
 * has no host to run one on — the droplet is 16.D.5, deferred and gated on
 * Rupash. Adopting it literally would have meant building toward a proxy nobody
 * can start, which is this repo's own named failure: a control that looks
 * configured and is not.
 *
 * What 16.D.1 actually WANTS from that layer is routing and failover across
 * providers. OpenRouter delivers exactly that and needs no new infrastructure,
 * because it is itself a hosted multi-provider aggregator behind one
 * OpenAI-compatible endpoint. One key, one base URL, 419 models as of
 * 2026-08-25 — and, importantly, that includes `moonshotai/kimi-k2.6` and
 * `moonshotai/kimi-k3`, the two models already serving production directly.
 *
 * ── THE FAILOVER THIS BUYS, IN TWO LAYERS ───────────────────────────────────
 *
 * The `models` rows registered with this adapter are ordered so a tier degrades
 * gently rather than all at once:
 *
 *   order 1  kimi-k*      @ moonshot     api.moonshot.ai, direct
 *   order 2  moonshotai/kimi-k*  @ openrouter   THE SAME MODEL, another route
 *   order 3  openai/gpt-*        @ openrouter   a different vendor entirely
 *
 * Order 2 is the valuable one and is easy to overlook. The likeliest outage is
 * OUR path to Moonshot — the key, the account's rate limit, api.moonshot.ai
 * itself — not the Kimi weights becoming unavailable to the whole internet. In
 * that case routing the IDENTICAL model through another host changes nothing
 * about the answer, which is the best property a failover step can have. It
 * really is another host: measured on 2026-08-25, OpenRouter served
 * `moonshotai/kimi-k2.6` from Inceptron and `moonshotai/kimi-k3` from
 * DigitalOcean, neither of which is api.moonshot.ai.
 *
 * Order 3 is for the case order 2 cannot cover — the model family itself being
 * the problem — and accepts a different answer style as the price of answering
 * at all.
 *
 * ── NO NEW FAILOVER CODE. THIS IS THE POINT ─────────────────────────────────
 *
 * Nothing here selects across providers. `loadChains()` already orders a tier by
 * `fallback_order`, `pickModel()` already skips a model that is cooling, and
 * `resolveProviderForTier()` already turns the chosen model's `provider_key`
 * into an adapter. Registering rows is the whole wiring; this file only has to
 * be a well-behaved member of a chain that already existed.
 *
 * Written on fetch rather than the openai SDK, for the same reasons moonshot.ts
 * is: one endpoint's worth of surface, a small deployed bundle, and no SDK
 * version tracking somebody else's API.
 */

const DEFAULT_BASE_URL = "https://openrouter.ai/api/v1";

/**
 * Tier to model — THE FLOOR, used only when the registry is empty or
 * unreachable, exactly like moonshot.ts's own map. Normal operation reads
 * `models` and never touches this.
 *
 * These are the OpenAI models rather than the Kimi ones on purpose. The floor's
 * whole job is to answer when our configuration is unavailable, so it should
 * not itself depend on a third party choosing to host another vendor's weights.
 *
 * Verified against the live catalog on 2026-08-25 — model ids go stale, and two
 * of five plausible-sounding ids tried during research (`anthropic/
 * claude-3.5-haiku`, `google/gemini-2.0-flash-001`) were NOT in the real list.
 * Re-check with GET /api/v1/models before trusting any id in this file.
 */
const TIER_MODELS = {
  cheap: "openai/gpt-4o-mini",
  medium: "openai/gpt-4.1-mini",
  // Nothing is registered at `strong` for either provider, so this is reached
  // only through the built-in floor. Same value as medium, mirroring the way
  // moonshot.ts points both at kimi-k3.
  strong: "openai/gpt-4.1-mini",
} as const;

interface OpenRouterToolCall {
  id: string;
  type: string;
  function: { name: string; arguments: string };
}

/**
 * The response body.
 *
 * OpenAI-shaped, with TWO DIFFERENCES FROM MOONSHOT that were found by reading
 * real responses rather than by assuming the formats match:
 *
 *   ① VISIBLE REASONING IS `reasoning`, not `reasoning_content`. OpenRouter
 *      normalises every upstream's thinking channel onto that one name.
 *
 *   ② CACHED INPUT TOKENS ARE NESTED under `prompt_tokens_details`, where
 *      Moonshot reports `cached_tokens` at the top level of `usage`.
 *
 * Both are declared here and read below; neither is guessed at.
 */
interface OpenRouterResponse {
  model?: string;
  /** Which upstream host actually served it, e.g. "OpenAI", "DigitalOcean". */
  provider?: string;
  choices?: Array<{
    finish_reason?: string;
    message?: {
      content?: string;
      /** OpenRouter's normalised chain-of-thought channel. May be null. */
      reasoning?: string | null;
      tool_calls?: OpenRouterToolCall[];
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    completion_tokens_details?: { reasoning_tokens?: number };
    prompt_tokens_details?: { cached_tokens?: number };
  };
  error?: { message?: string; code?: number };
}

function toWireMessages(messages: LlmMessage[]) {
  return messages.map((m) => {
    if (m.role === "tool") {
      return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
    }
    if (m.toolCalls?.length) {
      return {
        role: m.role,
        content: m.content,
        tool_calls: m.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
        })),
      };
    }
    return { role: m.role, content: m.content };
  });
}

function parseToolCalls(raw: OpenRouterToolCall[] | undefined): LlmToolCall[] {
  if (!raw?.length) return [];

  return raw.map((tc) => {
    let args: Record<string, unknown> = {};
    try {
      args = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
    } catch {
      // A model can emit malformed JSON. Surfacing it as an empty object with
      // the raw string preserved lets the caller return a tool_result error the
      // model can recover from, instead of throwing and killing the whole turn.
      args = { __unparsed: tc.function.arguments };
    }
    return { id: tc.id, name: tc.function.name, arguments: args };
  });
}

/**
 * `reasoning` ARRIVES AS LITERAL `null` ON MODELS THAT DO NOT REASON.
 *
 * Measured 2026-08-25: `openai/gpt-4o-mini` and `openai/gpt-4.1-mini` both
 * return the KEY with a null value, while `moonshotai/kimi-k3` and
 * `openai/gpt-5-mini` return real text. So a presence test (`"reasoning" in
 * message`, or `!== undefined`) reads as "this model reasoned" for every model
 * on the platform, and `String(value)` on it yields the four characters
 * "null" — which is why an early probe of mine reported a 4-character thinking
 * pass for gpt-4o-mini and briefly looked like a real signal.
 *
 * It matters beyond tidiness: `LlmResponse.reasoning` is what the complexity
 * classifier's "content beats reasoning, last mention wins" rule reads. Feeding
 * it the string "null" would be feeding it a token the model never emitted.
 */
function visibleReasoning(value: string | null | undefined): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function createOpenRouterProvider(): LlmProvider {
  const apiKey = process.env.OPENROUTER_API_KEY;
  const baseUrl = process.env.OPENROUTER_BASE_URL || DEFAULT_BASE_URL;

  if (!apiKey) {
    throw new Error(
      "OPENROUTER_API_KEY is not set. Add it to apps/web/.env.local. " +
        "It is the failover half of the model layer (16.D.1): without it, a Moonshot " +
        "outage has nowhere to go and every tier fails with it."
    );
  }

  return {
    name: "openrouter",

    modelFor(tier) {
      return TIER_MODELS[tier];
    },

    async chat(options: LlmChatOptions): Promise<LlmResponse> {
      const tier = options.tier ?? "medium";

      // ── STREAMING IS DELIBERATELY NOT IMPLEMENTED HERE (16.D.1) ───────────
      //
      // STATED RATHER THAN SILENTLY OMITTED, because an option a caller passes
      // and an adapter ignores is the shape this repo keeps paying for.
      //
      // WHY NOT: moonshot.ts's `readStreamedBody` is ~120 lines carrying three
      // subtle invariants (per-`index` tool-call fragments, a missing finish
      // reason being a failure, reasoning accumulated but never forwarded), and
      // `evals/streaming.mjs` — which is IN `npm run gate` — pins those by
      // matching the SOURCE TEXT OF THAT FILE: it requires the function to live
      // in moonshot.ts, requires exactly one `onDelta(` call site in it, and
      // matches `reasoning += delta.reasoning_content` literally. So the two
      // honest options were a second copy of a parser the gate pins to one
      // file, or moving the parser and rewriting the suite that guards it in
      // the same change. Both are bigger than this item, and the second is
      // "change the checker while changing the thing it checks", which CLAUDE.md
      // names twice as its own recurring defect.
      //
      // WHAT ACTUALLY HAPPENS INSTEAD, verified rather than assumed. The
      // request is made blocking, the FULL `LlmResponse` is returned as always,
      // and the SSE route's `send("final", outcome.body)` carries the whole
      // answer — app/chat.tsx:185 takes the answer from `final` and NOT from
      // the assembled deltas, precisely so the deltas can be a preview of a
      // value the server already holds. So the degradation is the loss of the
      // progressive reveal and nothing else: no truncation, no missing answer,
      // no hang. Exercised live, not read: see `npm run eval:openrouter` §4.
      //
      // AND IT IS AN ESPECIALLY CHEAP DEGRADATION HERE, because this adapter
      // answers only when Moonshot is cooling or spent. Trading token-by-token
      // reveal for an answer at all, during an outage, is the right trade.
      //
      // `onDiscard` is correctly never called: nothing was streamed, so there
      // is nothing to retract.
      if (options.onDelta) {
        console.warn(
          "[openrouter] a token sink was supplied but this adapter does not stream (16.D.1) — " +
            "answering in one block. The answer is unaffected; only the progressive reveal is."
        );
      }

      // The registry decides which model serves a tier; TIER_MODELS is the
      // floor when the table is empty or unreachable.
      //
      // `"openrouter"` is not decoration. Without it `pickModel` returns the
      // best model in the tier REGARDLESS OF VENDOR, and this adapter would
      // POST a bare `kimi-k3` to openrouter.ai — which is a real id collision
      // rather than a hypothetical one, because OpenRouter's catalogue names
      // the same weights `moonshotai/kimi-k3`. That is the 16.0.4 defect
      // pointed the other way.
      //
      // `needsTools` is derived from the REQUEST, not assumed: the complexity
      // classifier sends no tools, so a tools-incapable model can still serve
      // it.
      const wantsTools = !!options.tools?.length;
      let picked = await pickModel(tier, { providerKey: "openrouter", needsTools: wantsTools });
      let model = picked?.modelId ?? TIER_MODELS[tier];

      // Rebuilt per attempt, because the model can change between attempts —
      // that is the difference between "retry the busy model" and "try a
      // different one".
      const buildPayload = (m: string) =>
        JSON.stringify({
          model: m,
          messages: toWireMessages(options.messages),
          ...(options.tools?.length
            ? {
                tools: options.tools.map((t) => ({
                  type: "function",
                  function: {
                    name: t.name,
                    description: t.description,
                    parameters: t.parameters,
                  },
                })),
              }
            : {}),
          // THE FLOOR, not the ceiling (0093) — and it is load-bearing on this
          // provider too, because two of the models reachable through it are
          // the same reasoning models Moonshot serves. A reasoning model spends
          // its first output tokens thinking in a separate channel, so a cap
          // tight enough to truncate that returns EMPTY CONTENT.
          max_tokens: Math.max(options.maxTokens ?? 4096, picked?.minCompletionTokens ?? 0),
        });

      const MAX_ATTEMPTS = 3;
      let res!: Response;

      // 15.4.3, unchanged in meaning from moonshot.ts. Two limits, both needed:
      //
      //   PER_CALL_MS  no single attempt may eat the whole budget, or the first
      //                hung call leaves nothing for the retry that would have
      //                succeeded.
      //   deadlineAt   the caller's ABSOLUTE instant. Retries are inside it,
      //                not on top of it — "three attempts of thirty seconds" is
      //                ninety seconds of a budget nobody agreed to.
      //
      // Recomputed per attempt, so backoff sleeps come out of the budget rather
      // than being added to it.
      const PER_CALL_MS = 45_000;
      const msLeft = () =>
        options.deadlineAt === undefined
          ? PER_CALL_MS
          : Math.min(PER_CALL_MS, options.deadlineAt - Date.now());

      for (let attempt = 1; ; attempt++) {
        // Declared out here because the catch reports it. Scoped inside the try,
        // referencing it from the catch is a ReferenceError that REPLACES the
        // real error — moonshot.ts's first version did exactly that and passed
        // its own eval, because the crash message happened to contain the word
        // the assertion was grepping for.
        let budget = 0;
        try {
          // Refuse rather than start a request that cannot finish. A doomed
          // fetch still occupies the socket and still delays the failure the
          // caller is waiting for, and its own abort would arrive as a network
          // error indistinguishable from the provider dropping the connection.
          budget = msLeft();
          if (budget <= 0) {
            throw new LlmError(
              "openrouter",
              `deadline exceeded before attempt ${attempt} — no time left in the request budget`,
              undefined,
              false
            );
          }

          res = await fetch(`${baseUrl}/chat/completions`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiKey}`,
              "Content-Type": "application/json",
              // OpenRouter attributes spend on its dashboard by these. Purely
              // so a line on Rupash's bill can be traced to this system rather
              // than to an unlabelled key.
              "HTTP-Referer": "https://verz-company-brain-v2.vercel.app",
              "X-Title": "Verz Company Brain",
            },
            body: buildPayload(model),
            // Without this the call runs until Vercel kills the function, and a
            // kill mid-fetch never throws — so ReasonerError is never
            // constructed and writeTrace never runs. The trace of a question
            // that died mid-loop is the most diagnostic thing this system
            // produces (0049).
            signal: AbortSignal.timeout(budget),
          });
        } catch (netErr) {
          // A deliberate LlmError thrown INSIDE this try — the spent-budget
          // refusal above — must not be rewrapped as "network error" and
          // retried. A decided outcome is not a blip; rethrow it.
          if (netErr instanceof LlmError) throw netErr;

          // An abort is NOT a dropped connection, and retrying it is how one
          // timeout becomes three. `AbortSignal.timeout` rejects with a
          // TimeoutError; distinguish it before the retryable branch.
          const aborted =
            netErr instanceof Error &&
            (netErr.name === "TimeoutError" || netErr.name === "AbortError");
          if (aborted && (options.deadlineAt === undefined || msLeft() <= 0)) {
            throw new LlmError(
              "openrouter",
              `timed out after ${budget}ms on attempt ${attempt} — the request budget is spent`,
              undefined,
              false
            );
          }

          // A dropped connection is as retryable as a 503 and arrives as a
          // thrown TypeError rather than a status.
          if (attempt >= MAX_ATTEMPTS) {
            throw new LlmError("openrouter", `network error: ${String(netErr)}`, undefined, true);
          }
          await sleep(backoffMs(attempt));
          continue;
        }

        if (res.ok) break;

        const retryable = res.status === 429 || res.status >= 500;
        if (!retryable || attempt >= MAX_ATTEMPTS) {
          const text = await res.text();
          throw new LlmError(
            "openrouter",
            `HTTP ${res.status}: ${text.slice(0, 400)}`,
            res.status,
            retryable
          );
        }

        // The model just told us it is busy. Put it on cooldown and RE-PICK,
        // rather than waiting and asking the same overloaded model again.
        coolDown(model);
        picked = await pickModel(tier, { providerKey: "openrouter", needsTools: wantsTools });
        const next = picked?.modelId ?? TIER_MODELS[tier];

        // Honour Retry-After when the provider sends one — guessing shorter
        // than we were told is how a rate limit becomes a ban. But if we have
        // switched to a DIFFERENT model, that instruction was about the old
        // one, so a short jittered pause is enough.
        const after = Number(res.headers.get("retry-after"));
        const switched = next !== model;
        const waitMs = switched
          ? Math.min(backoffMs(attempt), 1000)
          : Number.isFinite(after) && after > 0
            ? Math.min(after * 1000, 5000)
            : backoffMs(attempt);

        console.warn(
          `[openrouter] HTTP ${res.status} on ${model} (attempt ${attempt})` +
            (switched ? ` — switching to ${next}` : " — retrying the same model") +
            ` in ${waitMs}ms`
        );
        model = next;
        await sleep(waitMs);
      }

      const body = (await res.json()) as OpenRouterResponse;

      // OPENROUTER CAN ANSWER HTTP 200 WITH AN ERROR IN THE BODY. An upstream
      // that refuses is reported inside a successful envelope, so a status-only
      // check reads a failure as an empty answer.
      if (body.error) {
        throw new LlmError("openrouter", body.error.message ?? "unknown error", body.error.code);
      }

      const choice = body.choices?.[0];
      if (!choice) {
        throw new LlmError("openrouter", "response contained no choices");
      }

      const raw = choice.finish_reason;
      const finishReason: LlmResponse["finishReason"] =
        raw === "tool_calls" ? "tool_calls"
        : raw === "stop" ? "stop"
        : raw === "length" ? "length"
        : "other";

      return {
        content: choice.message?.content ?? "",
        toolCalls: parseToolCalls(choice.message?.tool_calls),
        finishReason,
        // The id OpenRouter echoes back, which is what `computeCost` looks up in
        // `models.model_id`. Verified 2026-08-25 that it echoes the id as asked
        // — `openai/gpt-4o-mini`, not a resolved dated variant — so the ledger
        // price and the call agree.
        model: body.model ?? model,
        reasoning: visibleReasoning(choice.message?.reasoning),
        usage: {
          inputTokens: body.usage?.prompt_tokens ?? 0,
          outputTokens: body.usage?.completion_tokens ?? 0,
          reasoningTokens: body.usage?.completion_tokens_details?.reasoning_tokens,
          // Nested here, unlike Moonshot's top-level `cached_tokens`.
          cachedInputTokens: body.usage?.prompt_tokens_details?.cached_tokens,
        },
      };
    },
  };
}
