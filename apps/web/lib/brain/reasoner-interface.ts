/**
 * The Reasoner seam — ROADMAP 16.0.3 / §15.4.1.
 *
 * WHY THIS EXISTS AND WHY IT IS SMALL. 16.A.3 replaces the hand-written tool
 * loop with the Vercel AI SDK. That swap is only safe if there is a named
 * boundary with stated guarantees on both sides of it, because the thing being
 * replaced is the code that decides what MIRA is allowed to see. Without a
 * seam, "swap the reasoner" means "rewrite the middle of the request path and
 * hope".
 *
 * EXTRACTED FROM THE ONE WORKING IMPLEMENTATION, not designed on a blank page.
 * Every field below already exists as a positional parameter of
 * `answerQuestion`, which today takes SEVEN of them. Nothing here is
 * speculative: an options object is §15.3.1, and the guarantees are what the
 * existing loop already does.
 *
 * ── THE SIX GUARANTEES ─────────────────────────────────────────────────────
 *
 * Any implementation registered here MUST, and 16.C.2's conformance suite is
 * what will hold it to them:
 *
 *   1. TOOLS HONOURED. Only tools in `allowedTools` are offered to the model.
 *      The model is not told about the rest — it cannot call what it never
 *      saw, so someone without a capability gets an answer that simply does
 *      not mention it, rather than a refusal mid-sentence that reads like a
 *      malfunction.
 *
 *   2. REDACTION APPLIED. Field-level gating runs on every tool result before
 *      it reaches the model, driven by `capabilities`. This is check ⑤, and it
 *      is separate from guarantee 1 because a capability that maps onto a few
 *      FIELDS cannot be enforced by withholding the whole tool: hiding
 *      `client_360` to conceal a contract value would take contacts, websites
 *      and ticket history with it.
 *
 *   3. TRACE EMITTED. One entry per tool invocation, returned rather than
 *      written, so the reasoner keeps no opinion about persistence. **A run
 *      that FAILS must still surrender the trace it had built** — a model call
 *      that dies on round four after three tool calls is the most diagnostic
 *      thing this system produces, and it used to leave nothing behind.
 *
 *   4. USAGE ACCOUNTED. Input and output tokens summed across every round,
 *      including cached input. Not the last round's usage — the whole run's,
 *      or the spend cap counts a fraction of what was spent. Cost figures were
 *      once 34% overstated for a related reason.
 *
 *   5. PROMPT VERSION RECORDED. Whichever prompt actually ran comes back on
 *      the result. A verdict recorded against the wrong version is worse than
 *      no verdict, and the eval gate exists to attach one.
 *
 *   6. DEADLINE OBSERVED. Every outbound provider call carries an absolute
 *      deadline, and the run gives up inside it rather than being killed by the
 *      platform. Added 2026-08-24 with 15.4.3, and named by 16.C.2 all along —
 *      the interface had five guarantees and this was the missing one.
 *
 *      **Why it is a guarantee and not an implementation detail.** When Vercel
 *      kills the function mid-fetch nothing throws, so `ReasonerError` is never
 *      constructed and guarantee 3 never fires: the trace of the question that
 *      died — the most diagnostic thing this system produces — is lost
 *      precisely when it is most wanted. A reasoner that ignores the deadline
 *      therefore breaks guarantee 3 as well, which is why this belongs in the
 *      contract rather than in each implementation's notes.
 *
 *      **Measured, before it existed:** 17 of 751 logged answers exceeded
 *      `WALL_CLOCK_BUDGET_MS`, the slowest at 114,152ms — 34 seconds over
 *      budget and within six of the platform kill. The budget was checked
 *      between rounds, which bounds how many rounds START and nothing about how
 *      long one takes.
 *
 * ── WHAT THIS DELIBERATELY IS NOT ───────────────────────────────────────────
 *
 * There is no `reasoners` TABLE, and §13 says why: a registry row before the
 * interface has a second implementation is a column describing an intention.
 * This is a plain in-process map, and it becomes a table when something needs
 * to configure it per agent — which is 15.4.3, not today.
 *
 * Plain types, no path aliases, nothing non-erasable: raw Node loads this file
 * directly from the eval runner, the same arrangement as `lib/brain/eval-suite.ts`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { LlmUsage } from "@/lib/brain/llm/types";
import type { ToolTrace } from "@/lib/brain/trace";

export type ReasonerTier = "cheap" | "medium" | "strong";

/**
 * One options object rather than seven positional parameters (§15.3.1).
 *
 * The old signature was `(supabase, question, clientIdHint, allowedTools,
 * systemPrompt, capabilities, tier)`. Four of those are optional and three are
 * sets or strings, so a caller that passed `capabilities` where `allowedTools`
 * belonged would type-check cleanly and silently gate on the wrong thing.
 */
export interface ReasonerRequest {
  supabase: SupabaseClient;
  question: string;
  /** The client the asker is currently looking at, if any. Context, not a filter. */
  clientIdHint?: string;
  /**
   * Which tools this asker may use, from lib/brain/access.ts. Undefined means
   * "no filtering" — the v1 behaviour, kept so the eval suite and any machine
   * caller behave exactly as before.
   *
   * The model is only SHOWN the permitted tools. It cannot call what it never
   * saw, so someone without the Money capability gets an answer that simply
   * does not mention prices, rather than a refusal mid-sentence that reads
   * like a malfunction.
   */
  allowedTools?: Set<string>;
  /**
   * The live system prompt, resolved by the caller via getAssistantConfig().
   *
   * Passed in rather than read here, so the loop stays pure with no opinion
   * about where configuration lives — and so the eval suite can pin a prompt
   * instead of racing whatever is currently in the database. Omitted means the
   * built-in, which is what every existing caller gets.
   */
  systemPrompt?: string;
  /**
   * The asker's capabilities, for FIELD-level gating inside a tool result.
   *
   * Separate from `allowedTools` because they solve different halves of the
   * same problem. A capability that maps onto a whole tool is enforced by not
   * showing the tool. Money maps onto a few FIELDS inside client_360, so it
   * has to be enforced inside the result — hiding the tool entirely to conceal
   * a contract value would take contacts, websites and ticket history with it.
   */
  capabilities?: Set<string>;
  /**
   * Which tier answers this question, from lib/brain/router.ts.
   *
   * Decided by the caller and fixed for the whole loop, not re-decided per
   * round. Switching model mid-conversation would mean a second model
   * inheriting the first one's tool calls and partial reasoning, which is a
   * different and worse behaviour than either model on its own.
   */
  tier?: ReasonerTier;
  /**
   * The conversation this turn belongs to — 16.A.2.
   *
   * The caller generates it BEFORE the loop starts, precisely so a question
   * that dies mid-loop still has an id to attach its trace to (0049). Passed in
   * rather than generated here for the same reason the prompt is: the loop has
   * no opinion about persistence, and the caller is the one that has to write
   * the row.
   *
   * Used only to decide whether this conversation keeps its tool payloads, and
   * that decision is deterministic on the id so every call in one chain agrees.
   */
  conversationId?: string | null;
  /** The prompt version being exercised, so the result can carry it back. */
  promptVersionId?: string | null;
}

/**
 * What `answerQuestion` takes — 15.3.1, replacing seven positional parameters.
 *
 * Deliberately `Omit`ted from ReasonerRequest rather than declared separately.
 * The two are the same argument list and a second declaration would drift; the
 * repo has paid for that shape more than once. The one field removed is
 * `promptVersionId`, and its absence here is load-bearing documentation:
 * guarantee 5 says the loop does NOT read the prompt version — the caller
 * resolves it into `systemPrompt` and the seam echoes the id back — so a type
 * that accepted it would be advertising a lookup that does not happen.
 */
export type AnswerQuestionOptions = Omit<ReasonerRequest, "promptVersionId">;

export interface ReasonerResult {
  answer: string;
  model: string;
  usage: LlmUsage;
  trace: ToolTrace[];
  /** Guarantee 5. Echoed back so a verdict cannot land on the wrong version. */
  promptVersionId?: string | null;
  /**
   * The vendor that served it. Optional on this interface because a handoff
   * reasoner genuinely does not know — Dify picks its own model, which is the
   * same reason it does not honour the trace or usage guarantees.
   */
  providerKey?: string;
}

export interface Reasoner {
  /**
   * Matches a value in `settings.BRAIN_REASONER.allowed_values`. The CI
   * assertion in `check-reasoners.mjs` compares the two sets in BOTH
   * directions — a registered reasoner nobody can select is as broken as a
   * selectable value that resolves to nothing, and one-directional checking is
   * exactly how `website_360` stayed unreachable for weeks.
   */
  key: string;
  /** One line, shown wherever the choice is offered. */
  description: string;
  run(req: ReasonerRequest): Promise<ReasonerResult>;
}

const registry = new Map<string, Reasoner>();

export function registerReasoner(r: Reasoner): void {
  if (registry.has(r.key)) throw new Error(`Reasoner "${r.key}" is already registered`);
  registry.set(r.key, r);
}

export function getReasoner(key: string): Reasoner | undefined {
  return registry.get(key);
}

export function registeredReasonerKeys(): string[] {
  return [...registry.keys()].sort();
}
