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
  // `simple -> cheap` is MEASURED, not assumed.
  //
  // The open question was whether the cheap model could run the tool loop at
  // all — search_clients, then client_360 with the id it returned, without
  // inventing a figure — because a model that does that worse produces a wrong
  // answer at a lower price, which is the most expensive outcome available.
  //
  // Two pieces of evidence, both against the deployed system:
  //   * the nine v1 questions, run end to end on the cheap tier: 9/9
  //   * a real client (beautylanguage.com): correct hosting expiry, correct
  //     21-of-30 service-credit balance, and it kept the paid/free credit_type
  //     distinction that the prompt warns about. $0.0087 against $0.0462 on
  //     medium — 5.3x cheaper for the same facts.
  //
  // `standard` stays on medium deliberately. Combining several records about
  // one client is where a weaker model starts blending them, and the eval
  // fixture is a single tidy client rather than the messy real ones — so the
  // evidence covers simple lookups, and the mapping claims only that.
  simple: "cheap",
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
      // 64, not 8. Eight was the "it only needs one word" answer and it was
      // wrong in practice: every classification fell back to medium, because a
      // model that emits any preamble at all — or reasoning tokens before its
      // answer — hits the cap before producing the word, and returns empty
      // content. Silent, and it made routing look enabled while doing nothing.
      // Still small enough that the classification costs a fraction of a cent.
      maxTokens: 64,
    });

    // Find the label ANYWHERE in the response rather than requiring the whole
    // content to be exactly one word. "simple." and "Tier: simple" are the
    // right answer expressed slightly differently, and rejecting them sends a
    // question to a model five times more expensive for a formatting quibble.
    const text = response.content.toLowerCase();
    const label = (["hard", "standard", "simple"] as const).find((l) => text.includes(l));

    if (!label) {
      return {
        tier: "medium",
        label: text.trim().slice(0, 40) || "(empty)",
        fallbackReason: `no tier word in "${text.trim().slice(0, 60)}"`,
      };
    }
    return { tier: MAP[label], label };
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
