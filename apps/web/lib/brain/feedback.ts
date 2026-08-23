import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Was that answer any good?
 *
 * The system measures everything about an answer except whether it was right.
 * The eval suite covers nine fixed questions against a fixture client — a
 * regression detector, not a quality measure. It says nothing about the real
 * questions people ask about real clients, which is every question that
 * matters.
 *
 * This is the other half: a rating from the person who actually asked. See
 * migration 0051 for the storage decisions.
 */

/** How long after an answer a bare "wrong" is still read as feedback on it. */
export const FEEDBACK_WINDOW_MINUTES = 30;

/**
 * The earliest `created_at` still inside the feedback window, as an ISO string.
 *
 * A FUNCTION rather than the exported constant, because both callers do the
 * same arithmetic on it — `Date.now() - N * 60_000` then `.toISOString()` — and
 * exporting only the number leaves two copies of the sum to drift. The Lark
 * webhook used to write `30 * 60_000` inline under a comment saying it matched
 * "the same 30 minutes the rating window already uses", which is the drift
 * already half-happened: the intent was recorded and the link was not.
 */
export function feedbackWindowStart(): string {
  return new Date(Date.now() - FEEDBACK_WINDOW_MINUTES * 60_000).toISOString();
}

/**
 * Recognise a message that is ONLY feedback, and nothing else.
 *
 * THE WHOLE MESSAGE MUST BE THE TOKEN. "wrong" is feedback; "the hosting record
 * is wrong" is a question about a client, and reading it as a downvote would
 * swallow a real request in silence — much worse than missing a rating.
 *
 * So this matches the entire cleaned string against a closed set rather than
 * searching for keywords inside it. A phrase that is not in the set falls
 * through to the normal question path, which is the safe direction to fail.
 */
const POSITIVE = new Set([
  "👍", "👍🏻", "👍🏼", "👍🏽", "👍🏾", "👍🏿", "🙏", "💯", "✅",
  "thanks", "thank you", "thanks!", "ty", "perfect", "correct", "great",
  "nice", "helpful", "that helped", "spot on", "exactly", "yes correct",
  "good", "brilliant", "cheers",
]);

const NEGATIVE = new Set([
  "👎", "👎🏻", "👎🏼", "👎🏽", "👎🏾", "👎🏿", "❌",
  "wrong", "incorrect", "not right", "nope", "that's wrong", "thats wrong",
  "not correct", "no that's wrong", "unhelpful", "not helpful", "bad answer",
  "wrong answer", "that is wrong", "rubbish",
]);

export type Rating = 1 | -1;

/**
 * The rating this message expresses, or null if it is not pure feedback.
 *
 * Punctuation and case are stripped before matching, so "Thanks!" and "thanks"
 * are the same thing. Emoji are matched as-is because their skin-tone variants
 * are distinct code points and enumerating them is clearer than a regex over
 * modifier ranges.
 */
export function detectFeedback(raw: string): Rating | null {
  const text = raw.trim();
  // A long message is not a rating even if it happens to end in "wrong".
  if (!text || text.length > 40) return null;

  const cleaned = text.toLowerCase().replace(/[.!?,;:]+$/g, "").trim();
  if (POSITIVE.has(text) || POSITIVE.has(cleaned)) return 1;
  if (NEGATIVE.has(text) || NEGATIVE.has(cleaned)) return -1;
  return null;
}

/**
 * The answer this person most recently received, if it is recent enough and
 * has not already been rated.
 *
 * Scoped to the asker rather than the chat because `ai_conversations` records
 * who asked, not where — and "the last thing MIRA told ME" is the right
 * referent anyway: in a busy group, the previous message may be somebody
 * else's answer entirely.
 *
 * Returns null for an unknown asker, which means an unattributed question
 * cannot be rated. That is correct: with nobody to attribute the rating to,
 * there is no way to stop one person rating the same answer repeatedly.
 */
export async function findRateableConversation(
  supabase: SupabaseClient,
  employeeId: string | null,
  channel: string
): Promise<{ id: string; question: string } | null> {
  if (!employeeId) return null;
  const since = feedbackWindowStart();

  const { data } = await supabase
    .from("ai_conversations")
    .select("id, question, rating")
    .eq("requested_by_employee_id", employeeId)
    .eq("channel", channel)
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  // An already-rated answer is not re-rateable from a bare token. Changing a
  // rating is a deliberate act and belongs in the console, not in a chat where
  // a second "thanks" would silently overwrite a considered downvote.
  if (!data || data.rating != null) return null;
  return { id: data.id, question: data.question };
}

/**
 * Attach a rating to an answer. Returns false rather than throwing.
 *
 * A failure here must never break the chat: the person is trying to help, and
 * an error message about a rating in response to "thanks" is worse than losing
 * the rating.
 */
export async function recordFeedback(
  supabase: SupabaseClient,
  opts: { conversationId: string; employeeId: string | null; rating: Rating; note?: string | null }
): Promise<boolean> {
  try {
    const { error } = await supabase
      .from("ai_conversations")
      .update({
        rating: opts.rating,
        rated_by: opts.employeeId,
        rated_at: new Date().toISOString(),
        rating_note: opts.note?.trim() || null,
      })
      .eq("id", opts.conversationId);
    if (error) {
      console.warn(`[feedback] could not record rating: ${error.message}`);
      return false;
    }
    return true;
  } catch (err) {
    console.warn(`[feedback] could not record rating: ${String(err)}`);
    return false;
  }
}

/**
 * What MIRA says back when someone rates an answer.
 *
 * It always says something, deliberately. If the detector has misread a real
 * question as a rating, this is the only way the person finds out — a silent
 * misread would look like MIRA ignoring them. And a downvote asks for the one
 * thing that turns a data point into a fix: what they expected instead.
 */
export function feedbackAcknowledgement(rating: Rating): string {
  return rating === 1
    ? "Noted — logged as helpful. Thanks, that is genuinely how this gets better."
    : "Noted — logged as **unhelpful**, and Rupash will see it. If you have a moment, reply with what you expected instead; that is the part that actually leads to a fix.";
}
