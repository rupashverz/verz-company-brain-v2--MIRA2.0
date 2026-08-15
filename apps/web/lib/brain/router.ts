import { getLlmProvider } from "@/lib/brain/llm";
import type { Tier } from "@/lib/brain/llm/registry";

/**
 * Which tier should answer this question?
 *
 * Every question currently runs on `medium` — $0.046 each, measured — whether
 * it is "when does abc.com expire" or "correlate these tickets and tell me
 * what is actually wrong". Rupash: "I will lose a lot of token for small
 * simple things but might use the strongest model."
 *
 * THE CLASSIFIER RUNS ON THE CHEAP TIER, which is the only way this pays for
 * itself. A few hundred tokens at $0.60/Mtok is roughly $0.0002 — a 0.4%
 * surcharge on a question that might otherwise cost 4.6 cents, and nothing at
 * all on one that gets downgraded.
 *
 * IT FAILS TO `medium`, ALWAYS. Every error path here returns the current
 * default, because the failure modes are asymmetric: routing a hard question
 * to the cheap tier gives a confidently wrong answer about a client contract,
 * while routing an easy one to medium costs four cents. Only one of those is
 * recoverable, so uncertainty resolves upward.
 *
 * IT NEVER PICKS `cheap` FOR THE ANSWER ITSELF — see below. That is the
 * measurement this is waiting on, not an oversight.
 */

const CLASSIFIER_PROMPT = `You route questions to a model tier for an internal assistant that answers about client maintenance contracts, domain/hosting/SSL renewals, service credits and support tickets.

Reply with EXACTLY ONE WORD: simple, standard, or hard.

simple    — one fact, one lookup. "When does abc.com expire", "is X up", "who is the contact at Y", "how many clients on Shopify".
standard  — one client, several records combined. "Tell me about X", "what is X's maintenance status", "what did X last raise".
hard      — multi-step reasoning, correlation across clients or time, root cause, or anything asking WHY rather than WHAT. "Why does X keep having this problem", "what is the pattern across these tickets", "what should we do about X before renewal".

When genuinely torn, answer hard. Being too careful costs a few cents; being too casual gives someone a wrong answer about a client's contract.

One word. No punctuation, no explanation.`;

const MAP: Record<string, Tier> = {
  // Deliberately NOT 'cheap'. The cheap model has not been measured against
  // the tool loop — search_clients, then client_360 with the id it returned,
  // without inventing a figure — and a model that does that worse produces a
  // wrong answer at a lower price. That is the most expensive outcome
  // available, not a saving. This becomes 'cheap' when the eval suite says so.
  simple: "medium",
  standard: "medium",
  hard: "strong",
};

export interface RoutingDecision {
  tier: Tier;
  /** What the classifier said, for the log and the eval harness. */
  label: string;
  /** Present when classification failed and the default was used. */
  fallbackReason?: string;
}

export async function routeQuestion(question: string, enabled: boolean): Promise<RoutingDecision> {
  if (!enabled) return { tier: "medium", label: "routing-off" };

  try {
    const provider = getLlmProvider();
    const response = await provider.chat({
      messages: [
        { role: "system", content: CLASSIFIER_PROMPT },
        { role: "user", content: question },
      ],
      tier: "cheap",
      // A one-word answer needs almost nothing, and capping it means a model
      // that decides to explain itself cannot turn a $0.0002 classification
      // into a real cost.
      maxTokens: 8,
    });

    const label = response.content.trim().toLowerCase().replace(/[^a-z]/g, "");
    const tier = MAP[label];
    if (!tier) {
      return { tier: "medium", label, fallbackReason: `unrecognised label "${label}"` };
    }
    return { tier, label };
  } catch (err) {
    // Never let the router break an answer. It exists to save money, and money
    // is worth less than the answer.
    return {
      tier: "medium",
      label: "error",
      fallbackReason: err instanceof Error ? err.message : String(err),
    };
  }
}
