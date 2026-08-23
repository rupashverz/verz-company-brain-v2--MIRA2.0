/**
 * The floor an agent falls back to when its own prompt is null — 15.3.2.
 *
 * ITS OWN MODULE BECAUSE OF WHAT IT MUST NOT IMPORT. `assistant-config.ts` pulls in
 * `./reasoner`, which pulls in `@/lib/brain/llm` and the whole provider stack, so raw
 * Node cannot load it and no eval can reach anything defined there. Node strips
 * types on import but does not resolve path aliases, and `check:eval-imports`
 * enforces that. Same move as `prompt-digest.ts` and `lib/ui/markdown-blocks.ts`,
 * for the same reason: put the decision where a test can exercise the SAME
 * function the application calls, rather than a copy of it.
 *
 * Keep this file free of imports. It is pure string building over two columns.
 */
/**
 * What a DIFFERENT agent gets when its own prompt is null.
 *
 * Built from the row's own `name` and `description`, which every agent has —
 * so the floor is specific enough to be usable and generic enough to be true.
 * Deliberately short: it is a floor, not a substitute for writing a prompt, and
 * a long convincing-looking default is how an unwritten prompt goes unnoticed.
 *
 * It says explicitly that no prompt has been written, because the alternative is
 * an agent that sounds configured and is not — the same shape as a capability
 * that looks enforced and gates nothing.
 */
export function floorPrompt(name: string, description: string | null): string {
  const who = (name ?? "").trim() || "this assistant";
  const remit = (description ?? "").trim();
  return [
    `You are ${who}, an assistant at Verz Design, a web design and digital agency in Singapore.`,
    remit ? `Your remit: ${remit}` : null,
    "",
    "NO SYSTEM PROMPT HAS BEEN WRITTEN FOR YOU YET. Work only from the tools you",
    "have been given and the data they return. Do not guess, do not invent figures,",
    "and say plainly when something is not in the data rather than filling the gap.",
    "If a question is outside what your tools can answer, say so and suggest who to ask.",
  ]
    .filter((l) => l !== null)
    .join("\n");
}

/**
 * The introduction floor, same reasoning. A blank row must not make a sales
 * agent introduce itself as the maintenance assistant.
 */
export function floorIntroduction(name: string, description: string | null): string {
  const who = (name ?? "").trim() || "an assistant";
  const remit = (description ?? "").trim();
  return remit
    ? `I'm ${who} at Verz Design. ${remit}`
    : `I'm ${who}, an assistant at Verz Design. No description has been set for me yet.`;
}
