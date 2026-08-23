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
 * not a reasoner that honours the five guarantees.
 *
 * That distinction is the point of `honoursGuarantees`. A registry that
 * flattened the two would let a caller assume redaction had run when the
 * question had actually been posted to somebody else's service.
 */
import { answerQuestion } from "@/lib/brain/reasoner";
import { registerReasoner, type Reasoner, type ReasonerRequest, type ReasonerResult } from "@/lib/brain/reasoner-interface";

/**
 * The in-process loop that answers today. Wraps `answerQuestion` rather than
 * replacing it, so the two existing callers are untouched and this seam can be
 * proven before 16.A.3 swaps what is behind it.
 */
const direct: Reasoner = {
  key: "direct",
  description: "In-process tool loop. Honours all five guarantees.",
  async run(req: ReasonerRequest): Promise<ReasonerResult> {
    // 15.3.1: passed straight through. This used to unpack seven fields out of
    // `req` and hand them over positionally, which is the same object being
    // taken apart and rebuilt across one function boundary. `promptVersionId`
    // is the one field `AnswerQuestionOptions` does not carry, and guarantee 5
    // below is why.
    const r = await answerQuestion(req);
    return {
      answer: r.answer,
      model: r.model,
      usage: r.usage,
      trace: r.trace,
      providerKey: r.providerKey,
      // Guarantee 5. `answerQuestion` does not read the prompt version — the
      // caller resolves it and passes the resulting prompt — so the seam
      // carries it back rather than inventing a lookup the loop does not do.
      promptVersionId: req.promptVersionId ?? null,
    };
  },
};

/**
 * NOT a reasoner in the sense the five guarantees mean. Registered because the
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
        "It does not honour the five guarantees; see lib/brain/reasoner-interface.ts."
    );
  },
};

registerReasoner(direct);
registerReasoner(dify);

/** Which registered keys honour the five guarantees. Only these are swappable. */
export const GUARANTEEING_REASONERS = new Set(["direct"]);

export { direct, dify };
