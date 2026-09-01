/**
 * ROADMAP 16.A.15 — LARK STREAMING, BY PATCHING AN INTERACTIVE CARD.
 *
 * The web half of 16.A.4 renders MIRA's answer as it is written. This is the
 * Lark half, and it is a genuinely different problem: the web client holds an
 * open socket and repaints for free, while Lark has no socket at all. The only
 * way a Lark message changes after it is sent is a fresh HTTPS call per change.
 *
 * ── THE OPEN QUESTION THE ROADMAP NAMED, ANSWERED WITH THE DOCUMENTED NUMBER ─
 *
 * "437 deltas on one real answer cannot become 437 card patches." Correct, and
 * the reason is a published cap rather than a feeling. From Lark's own
 * reference for the endpoint this file targets —
 * `PATCH /open-apis/im/v1/messages/:message_id`, "更新应用发送的消息卡片",
 * open.feishu.cn/document/server-docs/im-v1/message-card/patch:
 *
 *   • app-wide          1000 calls / minute, 50 calls / second
 *   • PER SINGLE MESSAGE  5 QPS  ("单条消息更新频控为 5 QPS")
 *   • body               ≤ 30 KB
 *   • age                the message must have been sent within 14 days
 *   • identity           the caller must be the sender
 *   • the card must declare `update_multi: true`, BEFORE and AFTER the patch
 *
 * The per-message cap is the one that binds: one answer is one card, so every
 * patch in a run lands on the same message and they all share those 5 QPS.
 *
 * WHAT WAS CHECKED AND DELIBERATELY NOT USED. Lark's CardKit v1 has a purpose
 * built streaming surface — `PUT /open-apis/cardkit/v1/cards/:card_id/elements/
 * :element_id/content`, a 10/s per-card-entity cap, a `sequence` counter for
 * ordering, and client-side typewriter pacing via `streaming_config`
 * (`print_frequency_ms`, default 70ms). It is the better tool and it is not
 * reachable: every CardKit route needs the `cardkit:card:write` scope, and the
 * live released version of MIRA 2.0 (oav_5656aa5a…) holds 27 scopes, none of
 * them that one. Granting it means a console change and a NEW VERSION RELEASE,
 * which only Rupash can do — and a scope granted without a release changes
 * nothing at all, which is the trap `lark:doctor` exists to catch. So this ships
 * on `im.v1.message.patch`, which `im:message` (held) already covers.
 *
 * Two other card endpoints were ruled out rather than overlooked.
 * `PUT /open-apis/im/v1/messages/:message_id` accepts `text` and `post` only —
 * it cannot touch an interactive card, and picking it is the obvious mistake.
 * `POST /open-apis/interactive/v1/card/update` needs a `c-…` token minted by a
 * card INTERACTION callback, lasts 30 minutes and permits two updates; nobody
 * clicks anything here, so there is no token to have.
 *
 * ── WHY THE THROTTLE IS A CLASS WITH NO I/O IN IT ───────────────────────────
 *
 * Everything below is pure and clock-injectable, so `evals/lark-card-stream.mjs`
 * can pour a thousand fixture deltas through it and COUNT the calls it would
 * have made. A throttle that can only be observed by watching a live chat is a
 * throttle nobody will ever assert on, and the assertion is the whole point:
 * the failure this guards against is invisible from the chat (Lark answers 200
 * and then rate-limits) and expensive when it happens.
 *
 * No imports, no path aliases, nothing non-erasable — raw Node loads this file
 * directly, the same arrangement as `lib/brain/eval-suite.ts`.
 */

/**
 * The published limits, as constants, so the arithmetic in the eval is checked
 * against the same numbers this file was designed to.
 *
 * These are FACTS ABOUT LARK, not settings. Changing one because a patch was
 * refused would be recording a guess as documentation, which is the shape
 * CLAUDE.md records for `maintenance_types` "25 rows" and the retracted
 * "4 of 3,583".
 */
export const LARK_CARD_PATCH_LIMITS = {
  /** `im.v1.message.patch`, per single message. The binding constraint. */
  perMessageQps: 5,
  /** `im.v1.message.patch`, app-wide. */
  appQps: 50,
  /** `im.v1.message.patch`, app-wide. */
  appPerMinute: 1000,
  /** Documented maximum request body. */
  maxBodyBytes: 30 * 1024,
  /** A message older than this can no longer be patched (error 230031). */
  maxMessageAgeDays: 14,
} as const;

/**
 * THE THROTTLE THIS REPO ACTUALLY RUNS, and the arithmetic that justifies it.
 *
 *   minIntervalMs 1000  ->  at most 1 patch/second on one card.
 *                           1 QPS against a documented 5 QPS per-message cap
 *                           is 20% of it — a 5x margin, and the margin is what
 *                           absorbs a burst that arrives faster than the model
 *                           usually writes.
 *
 *   minChars        24  ->  a patch that moves the text by less than a short
 *                           phrase is a round trip nobody can see. This is the
 *                           second gate, not the first: the interval alone
 *                           already bounds the rate, and this trims the calls
 *                           that would be wasted inside it.
 *
 *   maxPatches      45  ->  the hard ceiling, and the reason it is a ceiling
 *                           and not a calculation. At 1/s it is 45 seconds of
 *                           updating, which covers `PER_CALL_MS` — the 45s cap
 *                           on ONE model attempt — end to end. Past that the
 *                           card stops moving and the FINAL patch still lands,
 *                           because `final()` is not charged against this
 *                           budget. A ceiling that could swallow the answer
 *                           would be worse than no ceiling.
 *
 * WORST CASE, on the answer the roadmap names. "Tell me everything about Sree
 * Narayana Mission" streamed 437 deltas across a generation that ran to the 45s
 * per-call cap. Through this throttle that is: 1 card send + at most 45 patches
 * + 1 final patch = 47 calls, against 438. A 9.3x reduction, and the per-message
 * rate never exceeds 1 QPS of the permitted 5.
 *
 * APP-WIDE, stated honestly rather than dismissed. One answer contributes at
 * most 1 QPS and at most 47 calls, so the 50 QPS app cap is reached only at 50
 * simultaneously-streaming Lark answers and the 1000/minute cap at seventeen.
 * Real load is nothing like that — the busiest chat in `lark_events` carries 24
 * messages across four days — but seventeen is the number, and it is named here
 * rather than left as "comfortably under".
 */
export const CARD_STREAM_DEFAULTS = {
  minIntervalMs: 1000,
  minChars: 24,
  maxPatches: 45,
} as const;

export interface CardStreamOptions {
  minIntervalMs?: number;
  minChars?: number;
  maxPatches?: number;
  /** Injectable so a fixture run can drive time without sleeping. */
  now?: () => number;
}

/** What a patch would put on the card. Produced only when one is actually due. */
export interface CardFrame {
  /** The preview as it stands. Empty before the model writes any prose. */
  text: string;
  /** The tool line, when a tool round is running. */
  status: string | null;
  /** 1-based, and equal to the number of patches spent including this one. */
  patchNumber: number;
  /** True for the closing frame, which is never charged against the budget. */
  isFinal: boolean;
}

export interface CardStreamStats {
  deltas: number;
  resets: number;
  /** Patches this throttle authorised, EXCLUDING the final one. */
  patches: number;
  /** Refused because the interval had not elapsed. */
  throttled: number;
  /** Refused because too little had changed to be worth a round trip. */
  suppressed: number;
  /** Refused because the budget was spent. */
  exhausted: number;
  finalised: boolean;
}

/**
 * Turns an unbounded delta stream into a bounded patch schedule.
 *
 * Deliberately PULL, not push: it holds no timer and calls nothing. The adapter
 * asks `due()` after every event and from a heartbeat, and gets either a frame
 * to send or null. That is what makes a thousand fixture deltas a synchronous
 * loop rather than a test that has to sleep.
 */
export class CardStreamThrottle {
  private readonly minIntervalMs: number;
  private readonly minChars: number;
  private readonly maxPatches: number;
  private readonly clock: () => number;

  private text = "";
  private statusLine: string | null = null;

  /** Set by a semantic change — a retraction or a new tool — which must not be
   *  gated on character growth. A retraction SHRINKS the text, so a `minChars`
   *  test alone would leave the discarded preamble on the card. */
  private forced = false;

  private lastPatchAt: number | null = null;
  private lastText = "";
  private lastStatus: string | null = null;

  private s: CardStreamStats = {
    deltas: 0,
    resets: 0,
    patches: 0,
    throttled: 0,
    suppressed: 0,
    exhausted: 0,
    finalised: false,
  };

  constructor(options: CardStreamOptions = {}) {
    this.minIntervalMs = options.minIntervalMs ?? CARD_STREAM_DEFAULTS.minIntervalMs;
    this.minChars = options.minChars ?? CARD_STREAM_DEFAULTS.minChars;
    this.maxPatches = options.maxPatches ?? CARD_STREAM_DEFAULTS.maxPatches;
    this.clock = options.now ?? (() => Date.now());
  }

  /** A fragment of assistant text, in order. Never reasoning, never arguments. */
  delta(text: string): void {
    if (!text) return;
    this.text += text;
    this.s.deltas++;
  }

  /**
   * `ReasonerEvent.reset` — discard every delta since the last one.
   *
   * The card is patched with the WHOLE preview each time rather than appended
   * to, so honouring a retraction is simply forgetting the buffer. What it must
   * not do is wait for growth: forcing the next patch is what stops a preamble
   * the model retracted from sitting on the card for the length of a tool round.
   */
  reset(): void {
    this.text = "";
    this.s.resets++;
    this.forced = true;
  }

  /** The tool line, or null to clear it. A semantic change, so it forces. */
  status(label: string | null): void {
    if (label === this.statusLine) return;
    this.statusLine = label;
    this.forced = true;
  }

  /**
   * Is a patch due right now? Returns the frame and CHARGES the budget, or null.
   *
   * Charging at decision time rather than after the HTTP call is the
   * conservative direction: the adapter awaits each patch, so the true interval
   * is `max(minIntervalMs, round-trip)` and the real call rate is always at or
   * below the modelled one.
   */
  due(): CardFrame | null {
    if (this.s.patches >= this.maxPatches) {
      this.s.exhausted++;
      return null;
    }
    const now = this.clock();
    if (this.lastPatchAt !== null && now - this.lastPatchAt < this.minIntervalMs) {
      this.s.throttled++;
      return null;
    }
    // Nothing a reader could see has changed. Not counted as suppression —
    // there was no patch to suppress.
    if (this.text === this.lastText && this.statusLine === this.lastStatus) return null;

    if (!this.forced && this.text.length - this.lastText.length < this.minChars) {
      this.s.suppressed++;
      return null;
    }

    this.s.patches++;
    this.lastPatchAt = now;
    this.lastText = this.text;
    this.lastStatus = this.statusLine;
    this.forced = false;
    return { text: this.text, status: this.statusLine, patchNumber: this.s.patches, isFinal: false };
  }

  /**
   * The closing frame. ALWAYS granted, never charged, never throttled.
   *
   * The answer is what the run is for; a rate limiter that could refuse it
   * would be a rate limiter that loses answers. The text is the authoritative
   * one from the `final` event, not the preview — same rule the web client
   * follows, and for the same reason: the deltas are a preview of a value the
   * server already holds.
   */
  final(answer: string): CardFrame {
    this.text = answer;
    this.statusLine = null;
    this.lastText = answer;
    this.lastStatus = null;
    this.lastPatchAt = this.clock();
    this.s.finalised = true;
    return { text: answer, status: null, patchNumber: this.s.patches + 1, isFinal: true };
  }

  stats(): CardStreamStats {
    return { ...this.s };
  }

  /** What is on the card right now, as far as this throttle knows. */
  preview(): string {
    return this.text;
  }
}

// ---------------------------------------------------------------------------
// The card itself
// ---------------------------------------------------------------------------

/**
 * THE ACKNOWLEDGEMENT WORDING IS NOT NEGOTIABLE, AND THIS IS WHY IT IS A
 * FUNCTION RATHER THAN A CARD FULL OF DECORATION.
 *
 * CLAUDE.md records this decision being made once already. The acknowledgement
 * was an emoji REACTION until 2026-08-17, and Rupash replaced it with the named
 * line `🔎 MIRA is on it...` after seeing the reaction in a real chat: Lark
 * reactions come from a fixed vocabulary, so "OnIt" rendered as an emoji that
 * said nothing about who reacted or why. *An unexplained emoji is not a quieter
 * acknowledgement, it is an ambiguous one.*
 *
 * A card that opened as a bare spinner would be exactly that mistake in new
 * clothes. So:
 *
 *   • The FIRST thing on the card is the same sentence, character for
 *     character, that a text acknowledgement sends today. Nothing about second
 *     zero changes.
 *   • Every intermediate state still names MIRA and says what she is doing —
 *     "Checking domain, hosting and SSL renewals" rather than a moving dot.
 *   • Only the final state drops the line, because by then the answer is on
 *     screen and the label has nothing left to disambiguate.
 *
 * The evolution is therefore in what happens AFTER the first second, which is
 * the part the original decision had no opinion about. It is the same trade
 * that decision made — remove ambiguity during the 20-40 second wait — carried
 * further, not reversed.
 */
export function acknowledgementLine(assistantName: string): string {
  return `🔎 ${assistantName} is on it...`;
}

export interface LarkCard {
  config: { wide_screen_mode: boolean; update_multi: boolean };
  elements: unknown[];
}

/**
 * `update_multi: true` is what makes a card patchable AT ALL, and Lark checks it
 * on the card being replaced AND on the replacement. Sending one without it
 * produces a card that can never be corrected — the failure would surface as a
 * permanently frozen "MIRA is on it...", which is worse than not streaming.
 *
 * So it is set here, in the one place cards are built, rather than at each call
 * site. Card 1.0 (`config` / `elements`) is used deliberately over card 2.0: it
 * is what `update_multi` is documented against and it renders on every client,
 * and this change already has one unverifiable surface too many.
 */
function card(elements: unknown[]): LarkCard {
  return { config: { wide_screen_mode: true, update_multi: true }, elements };
}

function md(content: string): unknown {
  return { tag: "div", text: { tag: "lark_md", content } };
}

function note(content: string): unknown {
  return { tag: "note", elements: [{ tag: "plain_text", content }] };
}

/**
 * The card as it stands mid-answer.
 *
 * Three shapes, and which one you get depends only on what is true:
 *
 *   nothing written yet   the named line alone — identical to today's text ack
 *   a tool is running     the named line, plus what it is doing, in words
 *   prose arriving        the prose, plus a note saying who is still writing
 *
 * The note in the third case is what stops a half-written answer reading as a
 * finished one. A reader who sees three sentences and no label has no way to
 * know a fourth is coming — and acting on half an answer about a renewal date
 * is the concrete version of that.
 */
export function progressCard(
  frame: { text: string; status: string | null },
  assistantName: string
): LarkCard {
  const ack = acknowledgementLine(assistantName);
  if (!frame.text) {
    return card(frame.status ? [md(ack), note(frame.status)] : [md(ack)]);
  }
  return card([md(frame.text), note(frame.status ?? `${ack} still writing…`)]);
}

/**
 * The finished answer. No label: there is nothing left to disambiguate.
 *
 * ── THE FOOTER GOES IN A `note`, WHICH IS THE ONLY REAL "SMALL" WE HAVE ─────
 *
 * Rupash, 2026-08-29, about the sources and disclaimer block: *"can you make
 * this in italic and small font with --- on top ... so that we know that this
 * is not the part of the real output."*
 *
 * Markdown cannot do it. `disclaimer.ts`'s header already establishes why the
 * text itself carries no styling markers: the web renderer supports `**bold**`
 * and nothing else, and Lark's `msg_type: "post"` fallback renders no markdown
 * at all, so `*italic*` would reach real colleagues as literal asterisks.
 *
 * A card `note` element is the actual mechanism — Lark renders it small and
 * grey — and `progressCard` above already uses it for exactly this kind of
 * secondary text. So the split happens HERE, at the surface that can render it,
 * rather than by putting markers in the answer that three surfaces disagree
 * about.
 *
 * SPLIT ON THE FIRST HORIZONTAL RULE, which is what the answer path emits to
 * open the footer. If there is no rule the whole thing is the answer, which is
 * the correct reading of a turn that produced no sources — a refusal, or a
 * cached answer written before the footer existed.
 */
export function answerCard(answer: string, opts?: { conversationId?: string | null }): LarkCard {
  const rate = ratingActions(opts?.conversationId);
  const at = answer.indexOf("\n---\n");
  if (at === -1) return card([md(answer), ...rate]);

  const body = answer.slice(0, at).trimEnd();
  const footer = answer.slice(at + 5).trim();

  // A footer with no body would render as a card that is entirely grey small
  // print. Cannot happen through the live path — the footer is appended to an
  // answer — but a malformed input should degrade to showing everything rather
  // than to showing it all as a footnote.
  if (!body || !footer) return card([md(answer), ...rate]);

  return card([md(body), note(footer), ...rate]);
}

/**
 * 👍 / 👎 ON THE ANSWER CARD — the fix for a measured problem, not a flourish.
 *
 * Rupash, 2026-08-30: *"Mira-lark -> can also use 👍/👎 buttons to rate"*.
 *
 * The problem it solves was found by building the rating filter for 2.11.2.4:
 * **zero of 1,893 answers have ever been rated.** Not because the mechanism is
 * broken — `app/chat.tsx` renders thumb buttons and the Lark webhook already
 * runs `detectFeedback` — but because of where people are. Measured by door:
 * `mira-api` 1,664 (machines), **`mira-lark` 206 (the humans)**, `mira-web` 23.
 * The only surface with buttons carried 23 of 1,893 turns, and in Lark the sole
 * way to rate was typing a bare "wrong" or "thanks" within thirty minutes,
 * which nobody was told. **An undiscoverable gesture is not a feedback
 * channel.**
 *
 * ── NO BUTTONS WITHOUT SOMETHING TO ATTACH THE RATING TO ────────────────────
 *
 * Returns an empty array when there is no `conversationId`. A button that
 * cannot record anything is worse than no button: it takes a real opinion from
 * a real person and drops it, and they have no way to tell. That happens for a
 * refusal or an error, neither of which has a conversation row.
 *
 * ── THE `value` PAYLOAD COMES BACK VERBATIM ─────────────────────────────────
 *
 * Lark echoes it in the `card.action.trigger` event, so it carries everything
 * the handler needs and nothing it does not: the conversation and the score.
 * **No employee id and no open_id** — the person is whoever Lark says pressed
 * it, taken from the event's own `operator`, never from a payload the client
 * round-trips. A card `value` is client-supplied data on the way back.
 */
export function ratingActions(conversationId: string | null | undefined): unknown[] {
  const id = String(conversationId ?? "").trim();
  if (!id) return [];
  const button = (content: string, rating: 1 | -1) => ({
    tag: "button",
    text: { tag: "plain_text", content },
    type: "default",
    value: { kind: "rate", conversation_id: id, rating },
  });
  return [{ tag: "action", actions: [button("👍 Helpful", 1), button("👎 Wrong", -1)] }];
}

/**
 * The card as it looks AFTER somebody has rated it.
 *
 * The buttons are replaced rather than left in place, because a button that
 * stays tappable after it has been pressed invites a second press that changes
 * nothing and says nothing — and on a signal being built from zero, "did that
 * register?" is exactly the doubt that stops people using it again. The note
 * says which way it went, so the record is visible to everyone in the group
 * rather than only to whoever pressed.
 */
export function ratedCard(answer: string, rating: 1 | -1, by: string): LarkCard {
  const base = answerCard(answer);
  if (rating === 1) {
    return card([...base.elements, note(`👍 marked helpful by ${by}. Thank you — this is what the answers are tuned on.`)]);
  }
  // ── 16.F.53 — THE DOWNVOTE HAS TO ASK ──────────────────────────────────
  //
  // Rupash, 2026-09-01: *"when pressed 👎, system should ask the correct
  // answer if they know so that it can self correct later."*
  //
  // The TEXT path already asked — `feedbackAcknowledgement` has said "reply
  // with what you expected instead" since 0051. **The BUTTON path never
  // did**, and the button is the one on every card. So the capture wired in
  // 16.F.39 was armed by a press that told nobody it had been armed, which
  // is why `teaching_corrections` held zero rows: the mechanism was waiting
  // for a reply nobody had been invited to write.
  //
  // IT SAYS WHAT HAPPENS NEXT, not just "tell us more". A person asked for
  // effort deserves to know it reaches a review queue rather than a void —
  // and the 30 minutes is `FEEDBACK_WINDOW_MINUTES`, quoted rather than
  // implied, because a reply after it is silently not captured.
  return card([
    ...base.elements,
    note(
      `👎 marked wrong by ${by}. Thank you — this is the useful one. **If you know what it should have said, reply in this thread** ` +
        `and it goes to Rupash for review. Nothing changes until he approves it. (Within 30 minutes, or it is not picked up.)`
    ),
  ]);
}

/**
 * Would this card be refused for size?
 *
 * 30 KB is Lark's documented body limit and MIRA's answers run a median of 296
 * characters, so this fires approximately never — which is the reason to check
 * it rather than the reason to skip it. A patch refused for size arrives as a
 * non-zero body code on an HTTP 200, and the visible symptom is a card frozen
 * on "is on it...", i.e. exactly the failure mode this whole item exists to
 * remove. The caller falls back to a plain text reply instead.
 *
 * Measured against the serialised `content` field, not the object, because that
 * string is what is actually sent — and in UTF-8 bytes, not characters, because
 * a client name in Chinese is three bytes per character.
 */
export function cardFitsInPatch(c: LarkCard): boolean {
  return new TextEncoder().encode(JSON.stringify(c)).length <= LARK_CARD_PATCH_LIMITS.maxBodyBytes;
}
