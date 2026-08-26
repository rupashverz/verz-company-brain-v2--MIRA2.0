import { resolveProviderForTier } from "./llm/index.ts";
import type { AgentClassifierCall, ClassifierResponse } from "./agent-router.ts";

/**
 * §16.F.15.2 — THE REAL `AgentClassifierCall`, step 3 of the agent cascade.
 *
 * 16.F.15.1 injected this and shipped only a fixture. Its own header names
 * exactly what a real one owes, and this file is that list turned into code:
 * *"it should call `resolveProviderForTier("cheap")`, never a second hardcoded
 * provider pick, and `maxTokens=512` — never 8 or 64, the documented
 * reasoning-model truncation trap."* `supervisor.ts` says the same thing about
 * its own `DepartmentClassifierCall` (16.F.4), and the two cascades follow the
 * identical pattern because `extractAgentLabel` already IS
 * `extractDepartmentLabel`.
 *
 * ── THE TWO NUMBERS, AND WHY BOTH ARE A SCAR RATHER THAN A PREFERENCE ──────
 *
 * **`resolveProviderForTier("cheap")`, never `providerFor(...)` and never an
 * env var.** This is 16.0.4 verbatim. `routeQuestion` used to ask for the ENV
 * provider while sending `tier: "cheap"`, so the MODEL came from the cheap
 * chain and the ADAPTER came from an environment variable; they agreed only
 * because one adapter existed. One active Claude row in that tier and
 * `claude-…` gets POSTed to api.moonshot.ai, with an error that reads like a
 * Moonshot outage. Resolving the model first and letting its `provider_key`
 * choose the adapter is the ONE way this file is allowed to reach a provider,
 * and `evals/door-routing.mjs` asserts against this file's comment-stripped
 * source that there is no second path.
 *
 * **`maxTokens: 512`, never 8 and never 64.** Kimi is a reasoning model: it
 * spends its first output tokens thinking, in a separate channel, and only then
 * writes the answer. 8 and 64 were both tried on `router.ts` and both returned
 * EMPTY content on every single call, so the router fell back to medium every
 * time and routing looked enabled while doing nothing. The intuition that "a
 * one-word answer needs a one-word budget" is exactly backwards for this class
 * of model. 512 on the cheap tier is about $0.0013.
 *
 * ── COST, AND WHY IT IS NOT AN EXTRA CALL FOR MOST QUESTIONS ───────────────
 *
 * This runs at most once per question, and ONLY when a routing door failed
 * both cheaper steps: the door named no agent, and no rule matched
 * unambiguously. `evals/agent-router.mjs` swept every real human question ever
 * asked (74 rows, 50 distinct) through the rules — 24 routed on a rule alone
 * and would never reach here. The 26 that would are the ones where the
 * alternative is answering out of the wrong specialist's tool set.
 *
 * ── ITS OWN DEADLINE, FOR `router.ts`'s REASON ─────────────────────────────
 *
 * This runs BEFORE the reasoner loop, so it is outside 16.A.13.3's wall-clock
 * budget entirely and a hang here would stall the question before any deadline
 * exists to stop it. 20s, matching `routeQuestion`: a classifier still thinking
 * after twenty seconds has already failed, and failing costs the department's
 * generalist rather than a wrong answer.
 *
 * ── FAILS TO THE PARSER, NOT TO A GUESS ────────────────────────────────────
 *
 * This function does no parsing and swallows no errors. It returns raw text;
 * `decideAgentFromClassifier` runs `extractAgentLabel` over it and already
 * catches a throw, returning null — "this step did not resolve". Catching here
 * as well would give two places an opinion about what an unusable answer means,
 * and the cascade's own failure direction (fail to `null`, never to a guessed
 * agent) is stated once, there.
 */

/**
 * Build the forced-choice prompt for one candidate list.
 *
 * A CLOSED VOCABULARY, BUILT FROM THE CANDIDATES THE CALLER PASSED. The model
 * is never shown an agent that is not in the list, and `extractAgentLabel`
 * refuses anything outside it a second time on the way back — a closed
 * vocabulary has to be closed where it is USED as well as where it is built.
 *
 * Descriptions come from `assistants.description`, the same rows the roster was
 * read from, so the remits a model is asked to choose between are the remits an
 * operator can see and edit in the console. A missing description degrades to
 * the bare key rather than to an invented sentence: a made-up remit is exactly
 * how a model gets confidently wrong about which specialist owns a question.
 */
export function agentClassifierPrompt(
  candidates: readonly string[],
  descriptions: Readonly<Record<string, string>> = {}
): string {
  const lines = candidates.map((key) => {
    const remit = (descriptions[key] ?? "").trim().replace(/\s+/g, " ");
    return remit ? `${key} — ${remit}` : key;
  });
  return (
    `You route a question to ONE specialist agent inside an internal assistant for a web agency. ` +
    `The agents answer about client maintenance contracts, domain/hosting/SSL renewals, service ` +
    `credits, support tickets and troubleshooting.\n\n` +
    `Reply with EXACTLY ONE WORD, and it must be one of these keys:\n\n` +
    lines.map((l) => `  ${l}`).join("\n") +
    `\n\n` +
    // The same judgement `agent-router.ts`'s rules encode, said to the model:
    // the LINE TYPE decides the agent, never the verb. "Expire" spans hosting,
    // domains, SSL and maintenance contracts, so it names no agent at all.
    `A word like "expires" or "renewal" does NOT decide this — expiry applies to hosting, domains, ` +
    `certificates and maintenance contracts alike. What decides it is which RECORD the question is ` +
    `about.\n\n` +
    `If the question spans two of these remits, or names none of them, answer: none\n\n` +
    `One word. No punctuation, no explanation.`
  );
}

/**
 * The real call, ready to be handed to `AgentClassifyStep.call`.
 *
 * A FACTORY rather than a bare function because the remits have to be closed
 * over: `AgentClassifierCall`'s signature is `(question, candidates)` and
 * deliberately carries no room for descriptions — 16.F.15.1 fixed that shape so
 * the router could stay free of any notion of where an agent's prose lives.
 *
 * `describe` IS A LOADER, NOT AN OBJECT, and that is load-bearing rather than
 * stylistic. `/api/brain/ask` builds this on every request so that the router
 * has a step 3 available, but step 3 is only REACHED by a routing door that
 * also failed the rules. Taking a resolved object would mean querying
 * `assistants` for descriptions on every question in order to hand them to a
 * function that, for every real door, is never called — the "zero extra round
 * trips" property this item's whole safety argument rests on, lost to an
 * argument list.
 */
export function makeAgentClassifier(
  describe?: () => Promise<Readonly<Record<string, string>>>
): AgentClassifierCall {
  return async (question: string, candidates: readonly string[]): Promise<ClassifierResponse> => {
    const descriptions = describe ? await describe() : {};
    // THE ONLY PROVIDER PICK IN THIS FILE. Model first, adapter from the
    // model's own `provider_key`. See this file's header.
    const provider = await resolveProviderForTier("cheap");
    const response = await provider.chat({
      messages: [
        { role: "system", content: agentClassifierPrompt(candidates, descriptions) },
        { role: "user", content: question },
      ],
      tier: "cheap",
      // Outside the reasoner's wall-clock budget — see this file's header.
      deadlineAt: Date.now() + 20_000,
      // 512. Never 8, never 64 — see this file's header.
      maxTokens: 512,
    });
    return { content: response.content, reasoning: response.reasoning };
  };
}
