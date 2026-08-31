import { SseDecoder } from "../sse-frames";
import { toolLabel } from "../brain/tool-labels";
import { patchInteractiveCard } from "./lark";
import {
  CARD_STREAM_DEFAULTS,
  CardStreamThrottle,
  answerCard,
  cardFitsInPatch,
  progressCard,
  type CardStreamStats,
} from "./lark-card";

/**
 * ROADMAP 16.A.15 — the Lark consumer of `ReasonerEvent`.
 *
 * ── WHY THIS CONSUMES SSE RATHER THAN `onEvent` DIRECTLY ────────────────────
 *
 * The roadmap describes 16.A.15 as "a Lark-adapter job, not a reasoner one",
 * and it is — but the Lark webhook has never called the reasoner. It POSTs to
 * `/api/brain/ask` over HTTP with the service token, deliberately, so that
 * every gate in that gateway applies to a Lark question exactly as it applies
 * to a web one. `onEvent` is therefore not in scope here and must not be
 * reached for: doing so would mean the Lark path constructing its own security
 * context, which is the fifth gateway 16.F.10 spent a wave collapsing.
 *
 * So the event stream arrives the way it arrives for the browser — as the
 * server-sent events `/api/brain/ask` re-delivers `onEvent` as. Same three
 * kinds, same `final`-is-authoritative rule, one gateway.
 *
 * ── THE GUARANTEE THAT MAKES THIS SAFE TO SHIP ──────────────────────────────
 *
 * A card is an OPTIMISATION ON TOP OF A REPLY THAT ALREADY WORKS. Every failure
 * here — no card id, a patch refused, the card too large, the stream dying —
 * degrades to exactly what the Lark webhook did before this file existed: post
 * the answer as a text reply. `deliveredOnCard` is how the caller knows which
 * happened, and it is the ONLY thing the caller has to branch on.
 *
 * That is why this returns an outcome instead of posting the answer itself. The
 * webhook already owns "how does an answer reach Lark", including the
 * markdown-then-plain fallback and the refusal wording; a second place doing it
 * would be two places deciding what MIRA said out loud.
 */

export type LarkStreamOutcome =
  | {
      kind: "answered";
      answer: string;
      deliveredOnCard: boolean;
      stats: CardStreamStats;
      /**
       * 16.F.29. Returned so the CALLER can record it on `lark_events`, which
       * is what lets the NEXT message in this thread find this turn.
       *
       * It was already being read here for the rating buttons and then
       * dropped, which is how the thread fix came to be wired into the
       * blocking path only — the branch that does not run.
       */
      conversationId: string | null;
    }
  | {
      kind: "refused";
      reason: string;
      message: string;
      deliveredOnCard: boolean;
      stats: CardStreamStats;
    }
  | { kind: "failed"; detail: string; deliveredOnCard: boolean; stats: CardStreamStats };

export interface LarkStreamRequest {
  /** Absolute origin of this deployment — the same one the webhook already derives. */
  origin: string;
  serviceToken?: string;
  question: string;
  /** The asker's Lark open_id, so `/api/brain/ask` gates on the real person. */
  senderId: string | null;
  /** The card MIRA already sent. Patching it is the whole point. */
  cardMessageId: string;
  assistantName: string;
  /**
   * 16.F.29. The conversation this Lark THREAD is continuing, when it is
   * continuing one. Passed straight through to `/api/brain/ask`, which has
   * accepted it since 16.E.17.
   *
   * It arrives here rather than being looked up here because the webhook is
   * what knows about threads; this module knows about cards.
   */
  previousConversationId?: string | null;
  /** Overridable so a fixture run can pin the schedule. Defaults are the real ones. */
  minIntervalMs?: number;
  minChars?: number;
  maxPatches?: number;
}

/**
 * How many patches may fail in a row before the card is abandoned.
 *
 * Three, and the number matters less than the existence of the guard: once the
 * card is unreachable — deleted, past 14 days, a scope revoked — every further
 * patch is a wasted round trip inside a 120-second function, and the answer
 * still has to be delivered afterwards. Giving up early leaves time to do that.
 */
const MAX_CONSECUTIVE_PATCH_FAILURES = 3;

export async function streamAnswerOntoCard(req: LarkStreamRequest): Promise<LarkStreamOutcome> {
  const throttle = new CardStreamThrottle({
    minIntervalMs: req.minIntervalMs ?? CARD_STREAM_DEFAULTS.minIntervalMs,
    minChars: req.minChars ?? CARD_STREAM_DEFAULTS.minChars,
    maxPatches: req.maxPatches ?? CARD_STREAM_DEFAULTS.maxPatches,
  });

  let cardAlive = true;
  let consecutiveFailures = 0;
  // Structural, not defensive. Two patches in flight can land out of order, and
  // an older frame arriving second would put text back on the card that the
  // model has already moved past. Every flush is awaited, and the heartbeat
  // below can fire during that await.
  let flushing = false;

  async function flushIfDue(): Promise<void> {
    if (!cardAlive || flushing) return;
    const frame = throttle.due();
    if (!frame) return;
    flushing = true;
    try {
      const card = progressCard(frame, req.assistantName);
      // A progress card that will not fit is simply skipped — the answer is
      // what has to fit, and `final` checks separately. Skipping costs a frame;
      // sending an oversized one costs a refusal and a retry budget.
      const patched = cardFitsInPatch(card)
        ? await patchInteractiveCard(req.cardMessageId, card)
        : false;
      if (patched) consecutiveFailures = 0;
      else if (++consecutiveFailures >= MAX_CONSECUTIVE_PATCH_FAILURES) {
        console.warn(
          `[lark/stream] giving up on card ${req.cardMessageId} after ${consecutiveFailures} failed patches — the answer will be posted as text`
        );
        cardAlive = false;
      }
    } finally {
      flushing = false;
    }
  }

  /**
   * A HEARTBEAT, AND IT IS NOT DECORATION.
   *
   * Without it the only thing that can trigger a patch is another event, and
   * the one moment a Lark card most needs updating is the moment events STOP:
   * the model writes a preamble, retracts it (`reset`), and then spends twenty
   * seconds in a tool round producing nothing. Event-driven alone, the
   * retracted preamble would sit on the card for that whole tool round — which
   * is precisely the screen-and-ledger disagreement `ReasonerEvent.reset`
   * exists to prevent, reintroduced in a channel that cannot repaint itself.
   *
   * It costs nothing when there is nothing to say: `due()` returns null when
   * neither the text nor the status has changed.
   */
  const heartbeat = setInterval(
    () => void flushIfDue(),
    req.minIntervalMs ?? CARD_STREAM_DEFAULTS.minIntervalMs
  );

  /**
   * The closing patch. Never throttled, never charged — see `final()`.
   *
   * `conversationId` is what puts 👍/👎 on the card, and it is passed ONLY
   * here: the progress card is patched a dozen times while the answer is being
   * written, and buttons on a half-finished answer would invite a rating of
   * something nobody has read yet. A refusal reaches this function with no id
   * — correctly, since there is no conversation row to attach an opinion to —
   * and `ratingActions` returns nothing for it rather than rendering a button
   * that silently discards the press.
   */
  async function settle(text: string, conversationId?: string | null): Promise<boolean> {
    if (!cardAlive) return false;
    const frame = throttle.final(text);
    const card = answerCard(frame.text, { conversationId });
    if (!cardFitsInPatch(card)) {
      console.warn(
        `[lark/stream] the finished answer exceeds Lark's 30KB card limit — posting it as text instead`
      );
      return false;
    }
    return patchInteractiveCard(req.cardMessageId, card);
  }

  try {
    const res = await fetch(`${req.origin}/api/brain/ask`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(req.serviceToken ? { "x-brain-service-token": req.serviceToken } : {}),
      },
      body: JSON.stringify({
        question: req.question,
        channel: "lark",
        employeeExternalId: req.senderId,
        stream: true,
        // 16.F.29. Omitted when absent rather than sent as null, matching what
        // every other caller of this endpoint sends.
        ...(req.previousConversationId ? { previousConversationId: req.previousConversationId } : {}),
      }),
    });

    // EVERY GATE THAT CARRIES AN HTTP STATUS IS DECIDED BEFORE THE STREAM
    // OPENS — 16.A.4.1 — so a refusal still arrives as an ordinary non-200 with
    // a JSON body, exactly as it did for the blocking call this replaces. The
    // discriminator is unchanged too: a refusal carries `reason`, a failure
    // does not, and handing somebody "the model timed out" as though it were a
    // decision about them is what 16.B.1.6 fixed.
    if (!res.ok || !res.body) {
      const payload = (await res.json().catch(() => ({}))) as { error?: string; reason?: string };
      if (payload.reason && payload.error) {
        const delivered = await settle(payload.error);
        return {
          kind: "refused",
          reason: payload.reason,
          message: payload.error,
          deliveredOnCard: delivered,
          stats: throttle.stats(),
        };
      }
      throw new Error(payload.error ?? `HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    const sse = new SseDecoder();
    let sawTerminal = false;
    let terminal: LarkStreamOutcome | null = null;

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      for (const frame of sse.push(decoder.decode(value, { stream: true }))) {
        let data: Record<string, unknown>;
        try {
          data = JSON.parse(frame.data) as Record<string, unknown>;
        } catch {
          continue;
        }

        if (frame.event === "delta") {
          throttle.delta(String(data.text ?? ""));
        } else if (frame.event === "reset") {
          throttle.reset();
        } else if (frame.event === "status") {
          const tool = data.tool;
          throttle.status(typeof tool === "string" ? toolLabel(tool) : null);
        } else if (frame.event === "final") {
          // THE ANSWER COMES FROM `final`, NOT FROM THE DELTAS. The preview is
          // a preview of a value the server already holds; patching the
          // concatenation instead would make this file the second place that
          // decides what MIRA said, and the two would disagree the first time a
          // chunk went missing.
          sawTerminal = true;
          const answer = String(data.answer ?? "");
          if (!answer) {
            terminal = {
              kind: "failed",
              detail: "empty answer",
              deliveredOnCard: false,
              stats: throttle.stats(),
            };
          } else {
            // The id the rating buttons attach to. `/api/brain/ask` reports it
            // from the row it actually wrote, so a turn whose conversation
            // insert failed carries null here and correctly gets no buttons.
            const conversationId =
              typeof data.conversationId === "string" ? data.conversationId : null;
            const delivered = await settle(answer, conversationId);
            terminal = {
              kind: "answered",
              answer,
              deliveredOnCard: delivered,
              stats: throttle.stats(),
              // 16.F.29. Carried out to the caller instead of being dropped
              // here. This value already existed for the rating buttons; not
              // returning it is what left the thread fix in the dead branch.
              conversationId,
            };
          }
        } else if (frame.event === "error") {
          sawTerminal = true;
          const reason = typeof data.reason === "string" ? data.reason : null;
          const message = String(data.error ?? "The answer failed.");
          if (reason) {
            const delivered = await settle(message);
            terminal = {
              kind: "refused",
              reason,
              message,
              deliveredOnCard: delivered,
              stats: throttle.stats(),
            };
          } else {
            terminal = {
              kind: "failed",
              detail: message,
              deliveredOnCard: false,
              stats: throttle.stats(),
            };
          }
        }
      }
      if (sawTerminal) break;
      await flushIfDue();
    }

    if (terminal) return terminal;

    // NO TERMINAL EVENT. Never treated as success, for the same reason the web
    // client refuses it: a truncated answer that reads as complete is the worst
    // outcome available, and on a card it would be a permanent one — the last
    // patched preview would simply sit there looking like the answer.
    return {
      kind: "failed",
      detail: sse.pending
        ? "the stream ended mid-frame, before MIRA finished answering"
        : "the stream closed before MIRA finished answering",
      deliveredOnCard: false,
      stats: throttle.stats(),
    };
  } catch (err) {
    return {
      kind: "failed",
      detail: err instanceof Error ? err.message : String(err),
      deliveredOnCard: false,
      stats: throttle.stats(),
    };
  } finally {
    clearInterval(heartbeat);
  }
}
