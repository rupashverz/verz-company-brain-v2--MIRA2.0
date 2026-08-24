/**
 * Is this ticket a person, or a machine?
 *
 * WHY THIS EXISTS. 30,240 tickets, and roughly 38% of them are automated mail:
 * uptime monitors, site-lockout notifications, security digests, update
 * managers, scan reports, OTP codes. ROADMAP 16.E.6 plans to synthesise
 * resolved tickets into knowledge, and without this it would ingest 4,470
 * copies of "Monitor is DOWN" as though they were support history. They also
 * distort every per-client ticket count: the heaviest "client" in the database
 * is a person's name holding 4,493 monitor alerts.
 *
 * WHY NOT BY SENDER, WHICH WAS THE FIRST INSTINCT. `INFRA_DOMAINS` already
 * excludes uptimerobot and friends as a *requester* when resolving a client,
 * and reusing that list here fails twice over:
 *
 *   - "site lockout notification" arrives from **20 different senders**, most
 *     of them the CLIENT'S OWN DOMAIN. A vendor list never sees them.
 *   - uptimerobot sends **68 different subject shapes**, so a "this sender is
 *     repetitive" heuristic scores it 39% and clears it — the largest machine
 *     sender in the table would have been missed by the detector I wrote first.
 *
 * The axis that actually works is the SUBJECT SHAPE. A machine writes the same
 * sentence with a different noun in it; a person does not.
 *
 * WHY A REPLY IS ALWAYS HUMAN, AND WHY THAT RULE EARNS ITS PLACE. The shape
 * "re: action required website renewal notice «domain»" appears 67 times from
 * **39 different senders** — those are clients replying to a renewal notice,
 * which is the single most valuable conversation in the table. A rule that
 * matched on shape alone would have classified the renewal replies as machine
 * noise and hidden them from 16.E.6. The `re:` guard runs FIRST for that
 * reason.
 *
 * ONE IMPLEMENTATION, TWO CALLERS. `sync-freshdesk.mjs` (raw Node) and the
 * Freshdesk webhook route (TypeScript) must agree, or a backfilled ticket and
 * a live one get different classes. Node strips types on import, so this file
 * is imported directly by both — the same arrangement as `lib/brain/eval-suite.ts`.
 * Keep it free of path aliases and non-erasable syntax or raw Node stops being
 * able to load it.
 */

export type TicketClass = "human" | "machine";

export interface Classification {
  /** What to store in `tickets.source_class`. */
  sourceClass: TicketClass;
  /**
   * Which rule decided, stored alongside so a wrong call is debuggable rather
   * than mysterious. `null` when nothing matched and the default applied.
   */
  rule: string | null;
}

/**
 * Normalise a subject to its SHAPE: domains and numbers become placeholders,
 * punctuation goes, case goes. "Monitor is DOWN: alpha.com" and "Monitor is
 * DOWN: beta.co.uk" collapse to the same string.
 */
export function subjectShape(subject: string | null | undefined): string {
  return (subject || "")
    .toLowerCase()
    .replace(/\b[a-z0-9-]+\.[a-z.]{2,}\b/g, " ")
    .replace(/\d+/g, " ")
    .replace(/[^\w ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Each rule is a named phrase that must appear in the shaped subject. Named,
 * because "machine" with no reason attached is un-auditable — and because when
 * one of these turns out to be wrong, the fix is to remove one line rather
 * than to reverse-engineer a regex.
 *
 * Every phrase below was taken from a measured shape with 50+ occurrences, not
 * imagined. The count at the end of each line is what it matched on
 * 2026-08-21.
 */
const MACHINE_RULES: ReadonlyArray<readonly [string, string]> = [
  ["monitor is down", "uptime-monitor-down"],              // 4,470 + 108 + 50
  ["monitor is up", "uptime-monitor-up"],                  // 4,446 + 107 + 52
  ["site lockout notification", "site-lockout"],           // 1,337, from 20 senders
  ["daily security digest", "security-digest"],            //   455, from 24 senders
  ["wordpress updates digest", "wp-updates-digest"],       //   215
  ["package update manager notification", "package-update"], // 128
  ["scheduled site scan report", "scan-report"],           //    98
  ["wp admin dashboard login otp", "wp-login-otp"],        //    91
  ["login confirmation code", "login-otp"],                //    44
  ["please moderate", "comment-moderation"],               //    49
  ["latest bike listed", "listing-notification"],          //    62
];

/**
 * A reply is a person, whatever it is replying to.
 *
 * Checked on the RAW subject rather than the shape, because shaping strips the
 * colon that makes "re:" unambiguous. "Re: " and "Fwd: " both count; a bare
 * word "re" inside a sentence does not.
 */
function isReply(subject: string | null | undefined): boolean {
  return /^\s*(re|fw|fwd)\s*:/i.test(subject || "");
}

/**
 * A sender that cannot receive a reply is not a person — 16.E.6, 2026-08-24.
 *
 * The rules below match the SUBJECT, and 16.0.7 says why that was the right
 * instrument: many automated notifications are indistinguishable from a real
 * request until you read the wording. What it never looked at is who sent them.
 *
 * **Measured: 1,718 of the 17,972 tickets in `v_ticket_corpus` — 9.6% — come
 * from a no-reply address.** 992 from Verz's own `no-reply@verzdesign.com`,
 * 184 from Grammarly's marketing list, 180 from the hosting panel. Every one is
 * currently classed HUMAN, so the corpus 16.E.6 synthesises from, the figure
 * 16.E.9 learns against, and the human-vs-machine split on the dashboard are
 * all about a tenth wrong in the same direction.
 *
 * **Why this is safe where a subject rule would not be.** The reason
 * `classifyTicket` defaults to human is that misfiling a real request as noise
 * costs more than leaving an alert in the counts. That argument does not apply
 * here: an address that announces it will not read a reply is not a person
 * asking for help, whatever the subject says. There is no false-positive class
 * to trade against — nobody at Verz raises a support ticket from
 * `no-reply@`.
 *
 * **Deliberately narrow.** Only the local part, and only forms that state the
 * intent outright. NOT `support@`, NOT `info@`, NOT `admin@` — those are
 * shared human mailboxes and this repo's own Freshdesk agents sit behind one.
 * NOT a domain rule either: `verzdesign.com` sends both the notifications and
 * the real work.
 */
const NO_REPLY_LOCAL = /^(no-?reply|do-?not-?reply|donotreply|notifications?|alerts?|mailer-daemon|postmaster|bounce)([.+-]|$)/i;

export function isNoReplySender(email: string | null | undefined): boolean {
  const at = String(email ?? "").trim().toLowerCase().indexOf("@");
  if (at <= 0) return false;
  const local = String(email).trim().toLowerCase().slice(0, at);
  if (NO_REPLY_LOCAL.test(local)) return true;
  // `googlebase-noreply@`, `something-no-reply@` — the marker is present but not
  // at the start. Matched on a boundary so `reply@` and `replyto@` are not
  // caught: those are addresses that DO accept a reply.
  return /(^|[.+_-])(no-?reply|do-?not-?reply|donotreply)([.+_-]|$)/i.test(local);
}

export function classifyTicket(
  subject: string | null | undefined,
  /**
   * Optional, and optional ON PURPOSE. Three callers pass a subject today and
   * one of them — the Freshdesk webhook — receives a payload where the
   * requester may not be resolved yet. A required parameter would make this a
   * breaking change to a live sync for the sake of a rule that simply does not
   * fire when the address is unknown.
   */
  requesterEmail?: string | null
): Classification {
  const fromNoReply = isNoReplySender(requesterEmail);

  // The reply exemption, but not for an address that cannot receive one. 67
  // renewal replies from 39 senders would otherwise match a machine rule and be
  // hidden from every human view — and a bounce or auto-acknowledgement often
  // arrives as "Re: your request", which is the case that must NOT be exempted.
  if (isReply(subject) && !fromNoReply) return { sourceClass: "human", rule: "reply" };

  // SUBJECT RULES BEFORE THE SENDER RULE, corrected after getting it the other
  // way round and measuring the result.
  //
  // Putting the sender first classifies the same tickets — `source_class` is
  // identical either way — but overwrites the RULE on every machine ticket that
  // also came from a no-reply address. The backfill relabelled 11,811 rows
  // `no_reply_sender`, of which only about 1,760 were genuinely new: roughly
  // ten thousand tickets lost `site-lockout`, `security-digest`, `login-otp`
  // and the rest — every specific thing anybody knew about them.
  //
  // `source_class_rule` is not decoration. It is how somebody asks "what IS all
  // this machine mail", and one bucket answers that with the single fact that
  // was already obvious from the address.
  const shapedSubject = subjectShape(subject);
  for (const [phrase, rule] of MACHINE_RULES) {
    if (shapedSubject.includes(phrase)) return { sourceClass: "machine", rule };
  }

  // The sender rule LAST among the machine tests: it catches what no subject
  // rule recognised, which is exactly the 1,718 tickets it exists for.
  if (fromNoReply) return { sourceClass: "machine", rule: "no_reply_sender" };

  // Default HUMAN, not machine. An unrecognised ticket is somebody's problem
  // until proven otherwise; the cost of misfiling a real request as noise is
  // far higher than the cost of leaving an alert in the counts.
  return { sourceClass: "human", rule: null };
}
