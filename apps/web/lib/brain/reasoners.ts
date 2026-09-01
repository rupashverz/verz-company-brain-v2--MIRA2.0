/**
 * The registered reasoners — ROADMAP 16.0.3.2.
 *
 * Two today, matching `settings.BRAIN_REASONER.allowed_values` exactly. That
 * match is asserted in CI by `npm run check:reasoners`, in both directions.
 *
 * WHY THE DIFY ENTRY EXISTS AT ALL, given the ADR defers Dify to Phase G. It
 * is not aspiration: `dify` is a live, selectable value today, and
 * `/api/brain/ask` has a real branch for it that hands the question to Dify's
 * Chat Messages API or returns 503 when it is unconfigured. Leaving it out of
 * the registry would make the assertion fail on a value somebody can genuinely
 * pick, so it is registered and described honestly as what it is: a handoff,
 * not a reasoner that honours the six guarantees.
 *
 * That distinction is the point of `honoursGuarantees`. A registry that
 * flattened the two would let a caller assume redaction had run when the
 * question had actually been posted to somebody else's service.
 */
import { answerQuestion } from "@/lib/brain/reasoner";
import type { ToolTrace } from "@/lib/brain/trace";
import { registerReasoner, type Reasoner, type ReasonerRequest, type ReasonerResult } from "@/lib/brain/reasoner-interface";

/**
 * The in-process loop that answers today. Wraps `answerQuestion` rather than
 * replacing it, so the two existing callers are untouched and this seam can be
 * proven before 16.A.3 swaps what is behind it.
 */
const direct: Reasoner = {
  key: "direct",
  description: "In-process tool loop. Honours all six guarantees.",
  async run(req: ReasonerRequest): Promise<ReasonerResult> {
    // 15.3.1: passed straight through. This used to unpack seven fields out of
    // `req` and hand them over positionally, which is the same object being
    // taken apart and rebuilt across one function boundary. `promptVersionId`
    // is the one field `AnswerQuestionOptions` does not carry, and guarantee 5
    // below is why.
    let r;
    try {
      r = await answerQuestion(req);
    } catch (err) {
      /* A SPENT BUDGET IS AN OUTCOME, NOT A CRASH — and this was a live
         regression introduced by 15.4.3 the same day, caught by the
         conformance suite rather than by a person.

         Before the deadline existed, a question that ran long simply ran long:
         17 of 751 answers exceeded the 85s budget, the slowest at 114 seconds,
         and the asker eventually got an answer. 15.4.3 made the abort real, so
         those same questions now throw `LlmError` from inside the provider —
         which `answerQuestion` wraps as `ReasonerError` and the route returns
         as a 502 `Reasoner failed: [moonshot] timed out after 21673ms`.

         So the fix made the mechanism correct and the EXPERIENCE worse for the
         2.3% of questions it fires on: a slow answer became an error page.

         `reasoner.ts` already has the right sentence for exactly this state,
         used when the budget is found spent BETWEEN rounds. What was missing
         is that the same thing happening INSIDE a round took a different exit.
         Handled here, at the seam, rather than in the loop: the loop's job is
         to reason, and translating an implementation failure into a result the
         caller can use is what a seam is for.

         **The trace still travels.** `ReasonerError` carries the path the run
         had taken, and guarantee 3 says a run that FAILS must still surrender
         it — a question that died mid-loop is the most diagnostic thing this
         system produces. Returning an answer here without the trace would fix
         one guarantee by breaking another. */
      const message = err instanceof Error ? err.message : String(err);
      const deadlineSpent =
        /request budget is spent|deadline exceeded/i.test(message);
      if (!deadlineSpent) throw err;

      const partial = (err as { trace?: ToolTrace[] }).trace ?? [];
      return {
        answer:
          "This is taking longer than usual to answer — likely a slow moment for the AI model. " +
          "Please try again in a minute, or narrow the question to one client.",
        model: "deadline:exceeded",
        usage: { inputTokens: 0, outputTokens: 0 },
        trace: partial,
        providerKey: undefined,
        promptVersionId: req.promptVersionId ?? null,
      };
    }
    return {
      answer: r.answer,
      model: r.model,
      usage: r.usage,
      trace: r.trace,
      providerKey: r.providerKey,
      // 6.15.5. FORWARDED, and it was not on the first attempt — this seam
      // rebuilds the result field by field, so a field the loop computes and
      // this object does not name is silently dropped. It shipped that way,
      // and `figure_check` was NULL on every row of a run that had computed it
      // correctly: the column read "not checked" about answers that were.
      //
      // The same shape this file's own header records about `usage`, which the
      // reasoner returned and the route threw away, leaving every cost figure
      // an estimate. A seam that enumerates is a seam that forgets.
      figureCheck: r.figureCheck,
      // Guarantee 5. `answerQuestion` does not read the prompt version — the
      // caller resolves it and passes the resulting prompt — so the seam
      // carries it back rather than inventing a lookup the loop does not do.
      promptVersionId: req.promptVersionId ?? null,
    };
  },
};

/**
 * NOT a reasoner in the sense the six guarantees mean. Registered because the
 * value is selectable, described so nobody mistakes it for one.
 */
const dify: Reasoner = {
  key: "dify",
  description:
    "Hands the question to Dify's Chat Messages API. A HANDOFF, not a guaranteeing reasoner — redaction, trace and usage are not ours once it leaves. 503s when unconfigured. Deferred to Phase G by the ADR.",
  async run(): Promise<ReasonerResult> {
    // Deliberately not implemented here. The Dify branch lives in
    // /api/brain/ask because it is a different request shape end to end, not a
    // drop-in for the loop. Routing it through this seam would imply the
    // guarantees hold, which is exactly the claim that must not be made.
    throw new Error(
      "The dify path is handled in /api/brain/ask, not through the Reasoner seam. " +
        "It does not honour the six guarantees; see lib/brain/reasoner-interface.ts."
    );
  },
};

registerReasoner(direct);
registerReasoner(dify);

/** Which registered keys honour the six guarantees. Only these are swappable. */
export const GUARANTEEING_REASONERS = new Set(["direct"]);

export { direct, dify };
