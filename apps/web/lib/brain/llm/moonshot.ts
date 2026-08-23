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
 * Exponential backoff with jitter: ~1s, ~2s, capped at 5s.
 *
 * The jitter is the part that matters. The reasoner makes several tool rounds
 * per question, so without it every round of every concurrent question would
 * retry on the same beat and arrive at an already-overloaded provider together
 * — turning one overload into a self-inflicted thundering herd.
 */
const backoffMs = (attempt: number) =>
  Math.min(1000 * 2 ** (attempt - 1), 5000) + Math.floor(Math.random() * 400);

/**
 * Moonshot / Kimi provider.
 *
 * OpenAI-compatible chat/completions. Verified against the live API on
 * 2026-08-14: kimi-k3 returns well-formed tool_calls and correctly infers enum
 * arguments it was not explicitly given.
 *
 * Host is api.moonshot.ai (international), NOT api.moonshot.cn — the same key
 * returns "Invalid Authentication" against .cn, so this is a real distinction
 * and not a mirror.
 *
 * Written on fetch rather than the openai SDK: the surface used here is one
 * endpoint, and a direct implementation keeps the deployed bundle small and
 * avoids an SDK version tracking a different vendor's API.
 */

const DEFAULT_BASE_URL = "https://api.moonshot.ai/v1";

/**
 * Tier to model. Kept here so no calling code names a model, and so retuning
 * the mapping after the Section 5 benchmark is a one-file change.
 *
 * Context windows as reported by /v1/models on 2026-08-14:
 *   kimi-k3   262144
 *   kimi-k2.6 131072
 */
const TIER_MODELS = {
  // Classification and extraction over a few hundred sheet rows. Cheapest thing
  // that reliably emits a valid enum.
  cheap: "kimi-k2.6",
  // The v1 question loop.
  medium: "kimi-k3",
  // Multi-step investigation.
  strong: "kimi-k3",
} as const;

interface MoonshotToolCall {
  id: string;
  type: string;
  function: { name: string; arguments: string };
}

interface MoonshotResponse {
  model?: string;
  choices?: Array<{
    finish_reason?: string;
    message?: {
      content?: string;
      /** Moonshot extension: visible chain of thought. */
      reasoning_content?: string;
      tool_calls?: MoonshotToolCall[];
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    completion_tokens_details?: { reasoning_tokens?: number };
    /** Present when Moonshot's context caching hits. */
    cached_tokens?: number;
  };
  error?: { message?: string; type?: string };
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

function parseToolCalls(raw: MoonshotToolCall[] | undefined): LlmToolCall[] {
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

export function createMoonshotProvider(): LlmProvider {
  const apiKey = process.env.MOONSHOT_API_KEY;
  const baseUrl = process.env.MOONSHOT_BASE_URL || DEFAULT_BASE_URL;

  if (!apiKey) {
    throw new Error(
      "MOONSHOT_API_KEY is not set. Add it to apps/web/.env.local. " +
        "Note the host is api.moonshot.ai (international), not api.moonshot.cn."
    );
  }

  return {
    name: "moonshot",

    modelFor(tier) {
      return TIER_MODELS[tier];
    },

    async chat(options: LlmChatOptions): Promise<LlmResponse> {
      const tier = options.tier ?? "medium";
      // The registry (0038) decides which model serves a tier; TIER_MODELS is
      // the floor when the table is empty or unreachable, so an unfinished edit
      // in the console cannot leave the reasoner with nothing to call. Same
      // built-in-as-floor arrangement as the system prompt.
      // Resolved per attempt, not once. When a model comes back busy it is put
      // on cooldown and the next attempt re-picks — which is the whole point:
      // retrying the SAME overloaded model three times, while an idle model
      // sits in the same tier, is the worst thing to do under load.
      // `"moonshot"` is not decoration. Without it `pickModel` returns the
      // best model in the tier REGARDLESS OF VENDOR, and this adapter would
      // POST it to api.moonshot.ai — the 16.0.4 defect. The registry already
      // drops models whose provider is inactive; this stops a second ACTIVE
      // provider's models from crossing into the wrong adapter.
      // `needsTools` is derived from the REQUEST, not assumed. The complexity
      // classifier sends no tools, so a tools-incapable model can still serve
      // it — filtering unconditionally would take a usable model out of a tier
      // for a request that never needed the capability.
      const wantsTools = !!options.tools?.length;
      let picked = await pickModel(tier, { providerKey: "moonshot", needsTools: wantsTools });
      let model = picked?.modelId ?? TIER_MODELS[tier];

      // Rebuilt per attempt, because the model can change between attempts —
      // that is the difference between "retry the busy model" and "try a
      // different one".
      const buildPayload = (m: string) => JSON.stringify({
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
        // THE FLOOR, not the ceiling (0093). A reasoning model spends its
        // first output tokens thinking in a separate channel, so a cap tight
        // enough to truncate that returns EMPTY CONTENT — the classifier at 8
        // and at 64 did exactly that on every call, and routing silently fell
        // back to medium while looking enabled.
        //
        // Applied HERE rather than in the classifier because it is a property
        // of the model, not of that one caller. Any caller with too tight a cap
        // is protected, and a model with no floor recorded is charged nothing.
        max_tokens: Math.max(options.maxTokens ?? 4096, picked?.minCompletionTokens ?? 0),
      });

      // RETRY ON OVERLOAD.
      //
      // LlmError has carried a `retryable` flag since it was written and
      // nothing ever acted on it, so a single 429 became a failed answer. That
      // showed up as an eval failure — "the engine is currently overloaded" —
      // and the same 429 in production reads as "Sorry, MIRA couldn't answer
      // that" to somebody who asked a perfectly good question.
      //
      // Three attempts, exponential with jitter. Jitter matters because the
      // reasoner runs several tool rounds per question: without it, every round
      // of every concurrent question retries on the same beat and hits an
      // already-overloaded provider together.
      //
      // Bounded to roughly six seconds of waiting, well inside the route's
      // maxDuration. A retry that outlives the function is a timeout wearing a
      // different hat.
      const MAX_ATTEMPTS = 3;
      let res!: Response;

      for (let attempt = 1; ; attempt++) {
        try {
          res = await fetch(`${baseUrl}/chat/completions`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiKey}`,
              "Content-Type": "application/json",
            },
            body: buildPayload(model),
          });
        } catch (netErr) {
          // A dropped connection is as retryable as a 503 and arrives as a
          // thrown TypeError rather than a status.
          if (attempt >= MAX_ATTEMPTS) {
            throw new LlmError("moonshot", `network error: ${String(netErr)}`, undefined, true);
          }
          await sleep(backoffMs(attempt));
          continue;
        }

        if (res.ok) break;

        const retryable = res.status === 429 || res.status >= 500;
        if (!retryable || attempt >= MAX_ATTEMPTS) {
          const text = await res.text();
          throw new LlmError(
            "moonshot",
            `HTTP ${res.status}: ${text.slice(0, 400)}`,
            res.status,
            retryable
          );
        }

        // Honour Retry-After when the provider bothers to send one — guessing
        // The model just told us it is busy. Put it on cooldown and RE-PICK,
        // rather than waiting and asking the same overloaded model again —
        // under real load there is usually an idle model in the same tier,
        // and hammering the busy one while it sits unused is the worst
        // available behaviour.
        coolDown(model);
        // Scoped to this adapter for the same reason as the first pick, and
        // more urgently: failover re-picks MID-REQUEST, under load, on the
        // path least likely to be watched. A cross-vendor model arriving here
        // would look like the provider having a bad day.
        picked = await pickModel(tier, { providerKey: "moonshot", needsTools: wantsTools });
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
          `[moonshot] HTTP ${res.status} on ${model} (attempt ${attempt})` +
            (switched ? ` — switching to ${next}` : " — retrying the same model") +
            ` in ${waitMs}ms`
        );
        model = next;
        await sleep(waitMs);
      }

      const body = (await res.json()) as MoonshotResponse;

      if (body.error) {
        throw new LlmError("moonshot", body.error.message ?? "unknown error");
      }

      const choice = body.choices?.[0];
      if (!choice) {
        throw new LlmError("moonshot", "response contained no choices");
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
        model: body.model ?? model,
        reasoning: choice.message?.reasoning_content,
        usage: {
          inputTokens: body.usage?.prompt_tokens ?? 0,
          outputTokens: body.usage?.completion_tokens ?? 0,
          reasoningTokens: body.usage?.completion_tokens_details?.reasoning_tokens,
          cachedInputTokens: body.usage?.cached_tokens,
        },
      };
    },
  };
}
