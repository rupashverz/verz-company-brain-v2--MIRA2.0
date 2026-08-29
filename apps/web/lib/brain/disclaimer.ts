/**
 * Rupash's note 12 — "the info should have some kind of very very small italic
 * font saying that this is AI Generated responses and may get wrong blah blah
 * as a note."
 *
 * ── IT IS APPENDED BY CODE, NEVER ASKED OF THE MODEL ────────────────────────
 *
 * The obvious-looking home is `channels.config.formatting_rules`, which is
 * already appended to the system prompt at request time. That would be wrong,
 * and `introduction.ts`'s own header predicts why: a caveat carried in a prompt
 * is a caveat the model paraphrases, shortens, or drops on the turns where it
 * feels least "useful" — which are exactly the confident, wrong answers where
 * it matters most. A disclaimer that appears 90% of the time is not a
 * disclaimer; it is a habit.
 *
 * Same reasoning `message_templates` (0063) uses to keep MIRA's refusals out of
 * an editable table: *"a refusal that could be edited is a refusal that could be
 * softened."* This is that argument applied to an accuracy notice.
 *
 * ── WHY THE WORDING IS NOT NEW ──────────────────────────────────────────────
 *
 * It is condensed from `introduction.ts`, which Rupash already approved and
 * which today reaches only the handful of people who ask MIRA who she is.
 * Somebody asking when a client's SSL expires has never seen it. Reusing his
 * words rather than inventing a legal-sounding sentence keeps one voice, and
 * means nobody has to approve a second one.
 *
 * ── WHY IT IS SHORT ─────────────────────────────────────────────────────────
 *
 * A notice people stop reading protects nobody. Answers here are median ~300
 * characters, so a three-line disclaimer would frequently be longer than the
 * answer it qualifies and would train everyone to skip the last block — which
 * is where escalation routing also lands.
 *
 * ── WHAT EACH SURFACE CAN ACTUALLY RENDER ───────────────────────────────────
 *
 * "Very very small italic" is not available everywhere, so this does not
 * pretend to be:
 *   Lark card      `lark_md` — renders bold; a `note` element gives small grey
 *                  text and is the closest thing to his ask.
 *   Lark text      the `post`/`md` fallback does NOT render markdown at all
 *                  ("asterisks show up as asterisks"), so markers must stay
 *                  minimal or they become literal punctuation.
 *   Web chat       `components/markdown.tsx` supports **bold only** — there is
 *                  no italic rule and no font-size control.
 *
 * So the text carries no styling markers of its own. Making it visually small
 * is each surface's job, and where a surface cannot, plain text is still
 * correct. Wrong-looking punctuation would be worse than unstyled text.
 */

/**
 * Appended verbatim to every model-produced answer. Deliberately a constant and
 * not a setting: see the header.
 */
export const AI_DISCLAIMER =
  "AI-generated from Verz's own records — it can be wrong or out of date, so check anything you're about to act on.";

/** The separator, kept here so every caller produces the identical shape. */
const SEPARATOR = "\n\n---\n\n";

/**
 * Append the notice to an answer.
 *
 * IDEMPOTENT ON PURPOSE. The fan-out path composes an answer from several
 * legs and there are two delivery modes over one payload, so "called twice"
 * is a live possibility rather than a hypothetical — and two disclaimers read
 * as a bug in a way one reads as care.
 *
 * Returns the answer untouched when it is empty: a refusal, an error string or
 * a blank has no model-generated claim to qualify, and stamping "AI-generated"
 * on a hardcoded refusal would be false. Every refusal in this system is a
 * fixed string produced by code, never by a model.
 */
export function withDisclaimer(answer: string | null | undefined): string {
  const text = (answer ?? "").trim();
  if (!text) return text;
  if (text.includes(AI_DISCLAIMER)) return text;

  // ONE HORIZONTAL RULE, NOT TWO (2026-08-29). The provenance and citation
  // lines now open the footer with their own `---`, so adding a second here
  // would draw a rule, print two source lines, then draw ANOTHER rule before
  // this sentence — which reads as two separate footers and undoes the point
  // of the separator, that everything below it is machinery rather than answer.
  //
  // Checked against the text rather than passed in as a flag: this function is
  // called from several places including the fan-out path, and a flag is one
  // more thing a caller can forget while the text is always right there.
  const alreadySeparated = /\n---\n/.test(text);
  return alreadySeparated
    ? `${text}\n${AI_DISCLAIMER}`
    : `${text}${SEPARATOR}${AI_DISCLAIMER}`;
}
