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
 *   1. TOOLS HONOURED. Only tools in `security.allowedTools` are offered to
 *      the model. The model is not told about the rest — it cannot call what
 *      it never saw, so someone without a capability gets an answer that
 *      simply does not mention it, rather than a refusal mid-sentence that
 *      reads like a malfunction.
 *
 *   2. REDACTION APPLIED. Field-level gating runs on every tool result before
 *      it reaches the model, driven by `security.capabilities`. This is check
 *      ⑤, and it is separate from guarantee 1 because a capability that maps
 *      onto a few FIELDS cannot be enforced by withholding the whole tool:
 *      hiding `client_360` to conceal a contract value would take contacts,
 *      websites and ticket history with it.
 *
 *      **16.F.10 made both of these read from ONE object rather than two
 *      optional, identically-typed, independently-passed sets.** A reasoner
 *      cannot now honour guarantee 1 against one asker's rights and guarantee
 *      2 against another's, because there is only one thing to read.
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
import type { SecurityContext } from "@/lib/brain/security-context";

export type ReasonerTier = "cheap" | "medium" | "strong";

/**
 * ── 16.A.4 — WHAT A RUN CAN SAY WHILE IT IS STILL RUNNING ───────────────────
 *
 * A seventh guarantee is NOT being added here, and that is deliberate. These
 * events are a PROGRESS REPORT, never the answer: every one of the six
 * guarantees is about what a run produces and records, and a caller that
 * ignores this callback entirely — which is every caller but the web chat's SSE
 * mode — gets a byte-identical result. Anything that made the answer depend on
 * having consumed a stream would have made the stream load-bearing, and a
 * progress channel that is load-bearing is a second source of truth about what
 * MIRA said.
 *
 *   delta  A fragment of assistant TEXT, exactly as the model produced it, in
 *          order. Never reasoning, never tool-call arguments — see `onDelta` in
 *          lib/brain/llm/types.ts for why the adapter refuses to forward those.
 *
 *   tool   A tool is being called. Name and round only; never arguments, and
 *          never results. The tool NAMES are already visible to this asker (the
 *          model was offered exactly the tools they may use), so this discloses
 *          nothing the request did not already grant — which is not true of the
 *          arguments, which can carry a client name, or the results, which are
 *          the thing redaction exists for.
 *
 *   reset  DISCARD EVERY `delta` RECEIVED SINCE THE LAST `reset`. A model is
 *          allowed to write a sentence and then call a tool, and nothing says
 *          which is coming until the round ends. Without this, that preamble
 *          would sit above the real answer on screen while
 *          `ai_conversations.answer` recorded only the answer — a screen and a
 *          ledger disagreeing about what was said, which is the failure this
 *          repo keeps re-learning under other names.
 *
 * The transport-level guarantee that makes all of this safe is stated where it
 * is implemented, in `/api/brain/ask`: the stream ends with the authoritative
 * answer, and the client REPLACES its accumulated preview with it. So a bug in
 * any of the three event kinds costs a flicker, never a wrong answer left on
 * screen.
 */
export type ReasonerEvent =
  | { type: "delta"; text: string }
  | { type: "tool"; name: string; round: number }
  | { type: "reset" };

/**
 * One options object rather than seven positional parameters (§15.3.1), and
 * since 16.F.10 ONE SECURITY CONTEXT rather than two same-typed siblings
 * inside it.
 *
 * The 15.3.1 signature was `(supabase, question, clientIdHint, allowedTools,
 * systemPrompt, capabilities, tier)`. Four of those are optional and three are
 * sets or strings, so a caller that passed `capabilities` where `allowedTools`
 * belonged would type-check cleanly and silently gate on the wrong thing.
 * 15.3.1 fixed the POSITIONS. It did not fix the pair: `allowedTools?:
 * Set<string>` and `capabilities?: Set<string>` sat here as siblings of the
 * identical type, so `{ allowedTools: caps, capabilities: tools }` still
 * compiled, and — worse — OMITTING either was legal and meant UNFILTERED, not
 * "none". 16.F.10 replaces both with one `security` object that the gateway
 * builds and nothing downstream re-derives. See `lib/brain/security-context.ts`.
 */
export interface ReasonerRequest {
  supabase: SupabaseClient;
  question: string;
  /** The client the asker is currently looking at, if any. Context, not a filter. */
  clientIdHint?: string;
  /**
   * 16.E.17 wiring. `resolveSessionMemory`'s own `.contextLine` — a POINTER
   * to a prior turn's already-permission-checked entity, never a fetched
   * value (see `lib/brain/session-memory.ts`'s header). Same treatment as
   * `clientIdHint`: appended to the first user message, never asserted as
   * fact, and the model is instructed to re-resolve it through its own gated
   * tool call rather than trust it verbatim.
   */
  sessionContext?: string;
  /**
   * WHO IS ASKING AND WHAT THEY MAY SEE — 16.F.10. Built ONCE by the gateway,
   * never re-derived here, never influenced by anything the model produced.
   *
   * REQUIRED, and that is the point. It replaced two OPTIONAL fields —
   * `allowedTools?: Set<string>` and `capabilities?: Set<string>` — whose
   * absence meant *unfiltered*, so a caller that simply forgot one shipped an
   * unredacted answer and compiled cleanly. The console's prompt tester
   * genuinely wanted that, and nothing distinguished its deliberate omission
   * from an accidental one. It now says so out loud via
   * `unrestrictedSecurityContext(reason, origin)`.
   *
   * Two guarantees this interface makes about it, both exercised by
   * `evals/security-context.mjs`:
   *
   *   TOOLS. `security.allowedTools` is the ONLY set the model is offered.
   *   Undefined means unrestricted — the long-standing contract, unchanged, so
   *   machine callers behave exactly as before. The model cannot call what it
   *   never saw, so someone without the Money capability gets an answer that
   *   simply omits prices rather than a refusal mid-sentence.
   *
   *   FIELDS. `security.capabilities` drives field-level redaction inside a
   *   tool result. Separate from the tool set because they solve different
   *   halves of one problem: a capability mapping onto a whole tool is enforced
   *   by withholding the tool, but Money maps onto a few FIELDS inside
   *   client_360, so hiding the tool to conceal a contract value would take
   *   contacts, websites and ticket history with it.
   */
  security: SecurityContext;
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
  /**
   * 16.A.4 — where progress goes while the run is still running.
   *
   * OPTIONAL, AND ABSENT IS THE DEFAULT FOR EVERY CALLER THAT EXISTED BEFORE
   * IT. When it is not supplied the run makes exactly the provider request it
   * always made (`onDelta` is what turns streaming on at the adapter, and it is
   * only built when this is present), so n8n, the Lark webhook, the console's
   * prompt tester and eleven evals are untouched by this field existing.
   *
   * NOT part of `ReasonerResult`, and not a guarantee. See `ReasonerEvent`.
   */
  onEvent?: (event: ReasonerEvent) => void;
  /**
   * 16.A.13.3 — WHEN THE TURN STARTED, as `Date.now()` at the top of the
   * request, so the wall-clock budget bounds the span that actually matters.
   *
   * The budget in reasoner.ts used to run from the moment the LOOP started,
   * which is after identity resolution, the rate-limit check, the prefetch and
   * routeQuestion()'s own real model call. `ai_conversations.latency_ms`, the
   * platform's 120s kill and the person waiting all measure the REQUEST
   * instead — and the gap between the two, measured over the 31 turns that
   * spent the budget, is 6,667ms at its fastest and 21,684ms at its worst. So
   * "85 seconds" was a 92-to-107 second wait, and the ceiling could not be
   * compared against the thing it was protecting.
   *
   * An INSTANT, not a duration, for 15.4.3.4's reason: a duration is re-based
   * by every layer that passes it on, and three layers each honouring "thirty
   * seconds" is ninety seconds nobody agreed to.
   *
   * OPTIONAL, and absent means the loop times itself exactly as it always has.
   * The console's prompt tester and the evals do not supply it; the gateway
   * does. A caller that forgets it gets the old behaviour rather than an
   * unbounded one, which is the direction this repo fails in.
   */
  turnStartedAt?: number;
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
  /**
   * 6.15.5 — dates and amounts in the answer that appear in NO tool result
   * from this turn.
   *
   * Optional, and absent is not "clean": a reasoner that does not compute it
   * (the Dify handoff cannot — it does not see its own tool results) leaves it
   * undefined, and `checked: 0` from one that DOES compute it means the answer
   * quoted no figures at all. Three states, because collapsing them would let
   * "not checked" render as "checked and fine", which is the shape this
   * repository has recorded four times.
   */
  figureCheck?: { checked: number; unsupported: string[] };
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
