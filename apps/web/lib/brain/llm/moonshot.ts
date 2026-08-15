import {
  LlmError,
  type LlmChatOptions,
  type LlmMessage,
  type LlmProvider,
  type LlmResponse,
  type LlmToolCall,
} from "./types";
import { tierModels } from "./registry";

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
      const registered = (await tierModels())[tier];
      const model = registered?.modelId ?? TIER_MODELS[tier];

      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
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
          max_tokens: options.maxTokens ?? 4096,
        }),
      });

      if (!res.ok) {
        const text = await res.text();
        throw new LlmError(
          "moonshot",
          `HTTP ${res.status}: ${text.slice(0, 400)}`,
          res.status,
          // 429 and 5xx are worth retrying; 4xx otherwise is our bug.
          res.status === 429 || res.status >= 500
        );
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
