import { ASSISTANT_NAME, ASSISTANT_EXPANSION } from "@/lib/assistant-name";
/**
 * MIRA's self-introduction — Rupash's copy, returned VERBATIM.
 *
 * WHY THIS IS NOT IN THE SYSTEM PROMPT
 *
 * "Who are you?" is the first thing everyone asks a new bot, and the answer is
 * the only part of MIRA that is really a piece of internal communication: it
 * sets expectations about what to ask, and it carries the caveats about not
 * relying on it blindly. Rupash wrote it deliberately.
 *
 * Handing that to the model would mean a paraphrase every time — different
 * wording, examples dropped, and eventually the caveats trimmed because they
 * are the least "useful"-looking part. Those caveats are the point. So an
 * identity question short-circuits before the model is called at all: exact
 * text, no token cost, no latency, and it cannot drift.
 *
 * The system prompt still says MIRA is MIRA, which covers the phrasings this
 * matcher deliberately does not catch (someone asking mid-sentence). Those get
 * a sensible model-written answer rather than nothing.
 */
export const MIRA_INTRODUCTION = `I'm ${ASSISTANT_NAME}, the ${ASSISTANT_EXPANSION} at Verz Design. I'm here to help you quickly find, understand, and retrieve maintenance-related information.

You can simply ask me a question in normal language, and I'll search the available records to provide the most relevant information.

Here's what I can help you with:

🔧 Maintenance & Service Credits
• Check whether a client's maintenance is active, expired, or expiring soon
• Check service credits and man-hours used or remaining
• Find client contacts and maintenance-related details
• Retrieve other relevant maintenance records
• Give you an overview of the services a client currently has with Verz Design

🔄 Renewals
• Check domain expiry and renewal information
• Check hosting expiry and renewal information
• Check SSL certificate expiry
• Identify maintenance that are expiring soon or have already lapsed
• Highlight upcoming renewals that may require attention

🎫 Support Tickets
• Find recent Freshdesk ticket history for a client
• Summarise previous support issues
• Help you understand what was reported, what was done, and the current status
• Check whether a client has previously reported a similar issue
• Find previous solutions or actions taken for recurring issues

📚 Internal SOPs (Still in Progress)
• Find Verz Design's internal processes and procedures
• Provide relevant maintenance SOPs
• Help with troubleshooting guides and recommended procedures
• Help you find the right process to follow for common maintenance situations

💡 Just Ask Me

You don't need to know where the information is stored or what record to look for. Just ask me naturally, as if you were asking a colleague.

For example:

"Tell me what services this client currently has with us."
"What maintenance plan does this client have and when does it expire?"
"How many service credits or man-hours does this client have remaining?"
"What domains, hosting and SSL services do we manage for this client?"
"What is expiring for this client in the next 3 months?"
"Show me this client's recent Freshdesk history."
"What were the main issues raised by this client in their last few tickets?"
"Has this client previously reported this issue?"
"What was done to resolve this issue previously?"
"Find the SOP for troubleshooting this issue."
"Has this client's maintenance already expired?"
"Give me a quick overview of everything we currently manage for this client."

You can also combine questions, for example:
"Tell me what services this client has with us, when they expire, and summarise their recent Freshdesk history."

⚠️ A Quick Note

1. I'm continuously learning. I'm being improved with feedback from the Maintenance Team, so I may not always get everything right. Please don't blindly rely on my answers, especially when making important decisions.

2. Please verify important information. I aim to provide accurate and useful information, but some records may be incomplete, outdated, or interpreted incorrectly. Please verify important details before taking action.

3. Help me get better. If you find an answer that is incorrect, incomplete, outdated, or could be improved, please share the feedback with my creator, Rupash Pratap. Your feedback helps me learn, improve, and become more useful and accurate for the team over time.`;

/**
 * Is this question asking who/what MIRA is, rather than asking it something?
 *
 * Matched against the WHOLE normalised message, never as a substring. "Who are
 * you" anchored is an identity question; the same words inside "who are you
 * going to contact about the SNM renewal" are not, and returning a wall of
 * boilerplate to that would be worse than useless.
 *
 * A bare greeting counts. Someone opening with "hello MIRA" is almost always
 * working out what this thing is for — that exact message was one of the first
 * ever sent to it — and an introduction is a better answer there than "Hello!
 * How can I help?", which tells them nothing they did not already know.
 */
const IDENTITY_PATTERNS: RegExp[] = [
  /^(who|what)\s+(are|r)\s+(you|u)(\s+mira)?$/,
  /^(who|what)\s+(is|s)\s+mira$/,
  /^(tell\s+me\s+)?about\s+(you|yourself|mira)$/,
  /^introduce\s+yourself$/,
  /^what\s+(can\s+you\s+do|do\s+you\s+do)(\s+for\s+me)?$/,
  /^what\s+can\s+(i|you)\s+ask(\s+you)?$/,
  /^(how\s+)?(can\s+)?you\s+help(\s+me)?$/,
  /^help$/,
  /^(hi|hello|hey|yo|hola)(\s+there)?(\s+mira)?$/,
  /^mira$/,
];

export function isIdentityQuestion(question: string): boolean {
  const normalised = question
    .toLowerCase()
    // Punctuation only — keeping letters, digits and spaces means "who are
    // you?" and "who are you ?" and "Who are you!!" all reduce to one form.
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!normalised || normalised.length > 60) return false;
  return IDENTITY_PATTERNS.some((p) => p.test(normalised));
}
