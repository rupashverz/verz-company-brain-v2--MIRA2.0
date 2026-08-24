import { resolveProviderForTier } from "@/lib/brain/llm";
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

/**
 * THIS PROMPT CANNOT CACHE, AND THAT IS FINE (16.A.8).
 *
 * 210 tokens, measured against the live tokenizer. Moonshot's automatic prefix
 * cache is block-aligned at 256, so this never fills one block: a repeat call
 * comes back with no `cached_tokens` field at all — not zero, absent. Do not
 * read that absence as caching being broken, and do not pad the prompt to reach
 * a block, which would spend real tokens to make a metric appear.
 *
 * It costs nothing worth recovering either way. The reasoner's own prefix is
 * 3,423 tokens and reaches first token in 949ms warm; a 38-token prompt reaches
 * it in 895ms (`scripts/prefix-ttft.mjs`). The floor is the round trip, not the
 * prompt, so a perfectly cached classifier would still cost about a second —
 * which is already inside the measurement that put routing ON at 28.2s against
 * 31.9s OFF.
 */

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

/**
 * Pull the verdict out of a reasoning model's response.
 *
 * TWO RULES, BOTH LEARNED FROM GETTING IT WRONG IN PRODUCTION.
 *
 * 1. CONTENT BEATS REASONING. Reasoning is the model arguing with itself —
 *    "this isn't hard, it's a single lookup" contains the word `hard` while
 *    concluding the opposite. Scanning both together, with `hard` checked
 *    first, classified every question as hard and sent all of them to the most
 *    expensive tier. Precisely inverted.
 *
 * 2. WITHIN A TEXT, THE LAST MENTION WINS. A model that reasons through the
 *    options names several; the one it lands on comes last. First-match reads
 *    the menu instead of the choice.
 */
function extractLabel(content: string, reasoning?: string): "simple" | "standard" | "hard" | null {
  const LABELS = ["simple", "standard", "hard"] as const;

  const lastIn = (text: string) => {
    let best: (typeof LABELS)[number] | null = null;
    let bestAt = -1;
    for (const l of LABELS) {
      const at = text.lastIndexOf(l);
      if (at > bestAt) {
        bestAt = at;
        best = l;
      }
    }
    return best;
  };

  // The answer channel is authoritative when it says anything at all.
  const fromContent = lastIn((content ?? "").toLowerCase());
  if (fromContent) return fromContent;

  // Only if it is empty — which is the case a tight token cap creates — fall
  // back to what the model was thinking.
  return reasoning ? lastIn(reasoning.toLowerCase()) : null;
}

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
    // The classifier always runs on the cheap tier, and before 16.0.4 it asked
    // for the ENV provider while sending `tier: "cheap"` — so the model came
    // from the cheap chain and the adapter came from an environment variable.
    // Those agree today because there is one adapter, and they were never
    // required to.
    const provider = await resolveProviderForTier("cheap");
    const response = await provider.chat({
      messages: [
        { role: "system", content: CLASSIFIER_PROMPT },
        { role: "user", content: question },
      ],
      tier: "cheap",
      // 15.4.3. Its OWN deadline, because this runs BEFORE the reasoner loop and
      // is therefore outside the wall-clock budget entirely — a hang here stalls
      // the question before any deadline exists to stop it. Short on purpose:
      // this call sends a tiny prompt and returns one word, and CLAUDE.md
      // measures the whole routed question at a 28.2s median. A classifier
      // still thinking after twenty seconds has already failed; falling back to
      // medium is exactly what routeQuestion does with any error, so the cost of
      // giving up is a correct answer on a stronger model.
      deadlineAt: Date.now() + 20_000,
      // 512, and the number matters more than it looks.
      //
      // This was 8 ("it only needs one word"), then 64. Both produced EMPTY
      // content on every single call, and the router dutifully fell back to
      // medium every time — routing looked enabled and did nothing.
      //
      // Kimi is a reasoning model. It spends its first output tokens thinking,
      // in a separate reasoning channel, and only then writes the answer. A
      // tight cap truncates it mid-thought, so it never reaches the word. The
      // intuition that "a one-word answer needs a one-word budget" is exactly
      // backwards for this class of model.
      //
      // 512 on the cheap model is about $0.0013 — still a rounding error
      // against the $0.046 it can save.
      maxTokens: 512,
    });

    const label = extractLabel(response.content, response.reasoning);

    if (!label) {
      const seen = (response.content || response.reasoning || "").trim().slice(0, 60);
      return {
        tier: "medium",
        label: seen || "(empty)",
        fallbackReason: `no tier word in "${seen}"`,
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
