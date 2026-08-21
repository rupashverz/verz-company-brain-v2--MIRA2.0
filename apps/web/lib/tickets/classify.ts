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

export function classifyTicket(subject: string | null | undefined): Classification {
  // FIRST, and deliberately. 67 renewal replies from 39 senders would
  // otherwise match a machine rule and be hidden from every human view.
  if (isReply(subject)) return { sourceClass: "human", rule: "reply" };

  const shaped = subjectShape(subject);
  for (const [phrase, rule] of MACHINE_RULES) {
    if (shaped.includes(phrase)) return { sourceClass: "machine", rule };
  }

  // Default HUMAN, not machine. An unrecognised ticket is somebody's problem
  // until proven otherwise; the cost of misfiling a real request as noise is
  // far higher than the cost of leaving an alert in the counts.
  return { sourceClass: "human", rule: null };
}
