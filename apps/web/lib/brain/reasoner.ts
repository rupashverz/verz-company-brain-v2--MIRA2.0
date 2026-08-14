import type { SupabaseClient } from "@supabase/supabase-js";
import { getLlmProvider } from "@/lib/brain/llm";
import { brainTools, executeBrainTool } from "@/lib/brain/tools";
import type { LlmMessage, LlmUsage } from "@/lib/brain/llm/types";

/**
 * The direct (non-Dify) reasoner — BRAIN_REASONER=direct in
 * /api/brain/ask. A hand-written tool-use loop against the provider-neutral
 * LlmProvider interface, not Anthropic's tool runner: the reasoner has to
 * work against whichever provider getLlmProvider() returns (Moonshot today),
 * and that interface doesn't have a runner of its own.
 */

const SYSTEM_PROMPT = `You are the Verz Company Brain, an internal assistant for Verz Design staff. You answer questions about clients' maintenance plans, hosting/domain/SSL renewals, man-hours, and support tickets, and about Verz's own internal SOPs.

Rules:
- Always use the tools to look up real data. Never guess or invent client details, dates, or man-hour figures — this data is used to make real decisions about real clients.
- If search_clients returns no match, or more than one plausible match, say so and ask which client is meant rather than picking one.
- Dates and man-hour figures in tool results are authoritative. State them as given; don't round or reinterpret them.
- For "how do we handle X" process questions, use knowledge_search rather than guessing at Verz's process.
- If nothing the tools return answers the question, say so plainly instead of speculating.`;

const MAX_TOOL_ROUNDS = 6;

export interface ReasonResult {
  answer: string;
  model: string;
  usage: LlmUsage;
}

export async function answerQuestion(
  supabase: SupabaseClient,
  question: string,
  clientIdHint?: string
): Promise<ReasonResult> {
  const provider = getLlmProvider();

  const messages: LlmMessage[] = [
    { role: "system", content: SYSTEM_PROMPT },
    {
      role: "user",
      content: clientIdHint
        ? `${question}\n\n(Context: the asker is currently looking at client id ${clientIdHint}.)`
        : question,
    },
  ];

  let lastModel = provider.modelFor("medium");
  const totalUsage: LlmUsage = { inputTokens: 0, outputTokens: 0 };

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const response = await provider.chat({ messages, tools: brainTools, tier: "medium" });
    lastModel = response.model;
    totalUsage.inputTokens += response.usage.inputTokens;
    totalUsage.outputTokens += response.usage.outputTokens;

    if (response.finishReason === "tool_calls" && response.toolCalls.length) {
      messages.push({ role: "assistant", content: response.content, toolCalls: response.toolCalls });
      for (const call of response.toolCalls) {
        const result = await executeBrainTool(supabase, call.name, call.arguments);
        messages.push({ role: "tool", content: JSON.stringify(result), toolCallId: call.id });
      }
      continue;
    }

    if (response.finishReason === "length") {
      return {
        answer: "The answer was cut off before it finished — try asking a narrower question.",
        model: response.model,
        usage: totalUsage,
      };
    }

    return { answer: response.content, model: response.model, usage: totalUsage };
  }

  return {
    answer:
      "I wasn't able to settle on an answer after several tool calls — try rephrasing the question or narrowing it to one client.",
    model: lastModel,
    usage: totalUsage,
  };
}
