/**
 * Provider-neutral LLM interface.
 *
 * Section 5 of the programme plan says model choice should be decided by task
 * complexity and benchmarked against real Verz tickets, and the guiding rule of
 * the whole programme is that the model vendor is replaceable. Neither is true
 * if the reasoner is written against one SDK's helpers.
 *
 * So the reasoner talks to this interface, and swapping Kimi for Claude, or
 * routing cheap work to one and hard work to another, is a config change rather
 * than a rewrite. It also makes the benchmark in Section 5 actually runnable:
 * the same eval suite can be pointed at any provider.
 *
 * The shape is deliberately the lowest common denominator of the OpenAI-style
 * and Anthropic-style APIs. Anything a single vendor offers that the other
 * cannot (Anthropic's explicit cache_control, Moonshot's reasoning_content)
 * lives behind an optional field rather than leaking into the interface.
 */

export type LlmRole = "system" | "user" | "assistant" | "tool";

export interface LlmToolCall {
  /** Provider-assigned id. Must be echoed back on the matching tool result. */
  id: string;
  name: string;
  /** Already parsed. Providers hand this over as a JSON string; we parse once. */
  arguments: Record<string, unknown>;
}

export interface LlmMessage {
  role: LlmRole;
  content: string;
  /** Present on assistant turns that requested tools. */
  toolCalls?: LlmToolCall[];
  /** Required on `tool` messages: the id of the call being answered. */
  toolCallId?: string;
}

export interface LlmToolDef {
  name: string;
  description: string;
  /** JSON Schema for the arguments object. */
  parameters: Record<string, unknown>;
}

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  /** Chain-of-thought tokens, where the provider reports them separately. */
  reasoningTokens?: number;
  /** Tokens served from cache, where the provider reports it. */
  cachedInputTokens?: number;
}

export interface LlmResponse {
  content: string;
  toolCalls: LlmToolCall[];
  /**
   * `tool_calls` means the model wants tools run and the loop continues.
   * `stop` is a finished answer. `length` means it hit the output cap, which is
   * a bug in our configuration rather than a valid answer, so callers should
   * treat it as an error and not present the text as complete.
   */
  finishReason: "stop" | "tool_calls" | "length" | "other";
  usage: LlmUsage;
  /** Exact model string that served the request, for the ai_conversations log. */
  model: string;
  /** Visible reasoning, where the provider exposes it. Never sent to clients. */
  reasoning?: string;
}

export interface LlmChatOptions {
  messages: LlmMessage[];
  tools?: LlmToolDef[];
  maxTokens?: number;
  /**
   * Which capability tier to serve this with. The provider maps it to a
   * concrete model, so calling code never names a model directly and the
   * mapping stays in one place per provider.
   *
   *   cheap  classification, entity extraction, sentiment
   *   medium ticket analysis, reply drafting, the v1 question loop
   *   strong root-cause work, high-risk client communication
   */
  tier?: "cheap" | "medium" | "strong";
  /**
   * ABSOLUTE epoch-ms deadline for this whole call, retries included — 15.4.3.
   *
   * An absolute instant rather than a duration, deliberately. A duration gets
   * re-based by every layer that passes it on, so three retries of "30 seconds"
   * is ninety seconds and each layer believes it honoured the budget. An
   * instant cannot be re-based: whoever holds it agrees about when time is up.
   *
   * Omitted means no deadline, which is what every caller did before this
   * existed. The reasoner always passes one; a script calling an adapter
   * directly may not, and should not be forced to invent one.
   */
  deadlineAt?: number;
}

export interface LlmProvider {
  /** Stable identifier written to ai_conversations, e.g. "moonshot". */
  readonly name: string;
  /** The model this provider would use for a given tier. */
  modelFor(tier: "cheap" | "medium" | "strong"): string;
  chat(options: LlmChatOptions): Promise<LlmResponse>;
}

/** Thrown for provider failures so callers can distinguish them from bugs. */
export class LlmError extends Error {
  // Fields declared and assigned explicitly rather than as constructor
  // PARAMETER PROPERTIES (`constructor(readonly provider: string)`). Those are
  // non-erasable TypeScript: Node strips types on import but cannot strip a
  // parameter property, because it also emits an assignment. So the shorthand
  // makes this file — and everything importing it, which is the whole llm
  // layer — unloadable by raw Node, and therefore untestable by an eval.
  //
  // CLAUDE.md names this exact hazard for `eval-suite.ts`. It applied here too
  // and nobody had tried, because nothing under lib/brain/llm/ had a test.
  readonly provider: string;
  readonly status?: number;
  readonly retryable: boolean;

  constructor(provider: string, message: string, status?: number, retryable = false) {
    super(`[${provider}] ${message}`);
    this.name = "LlmError";
    this.provider = provider;
    this.status = status;
    this.retryable = retryable;
  }
}
