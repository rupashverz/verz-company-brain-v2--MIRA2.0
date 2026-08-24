/**
 * WHICH RESOLVED TICKETS ARE WORTH SYNTHESISING — ROADMAP 16.E.6.
 *
 * The item reads *"17,950 resolved HUMAN tickets against 16 knowledge
 * documents"*, which invites the obvious plan: feed 17,950 tickets to a model
 * and get knowledge out. **Measured, that plan is wrong in two directions at
 * once.** A third of the corpus is not knowledge at all, and of what is left,
 * 4,584 tickets are the only ticket of their kind — a shape that happened once
 * is a story, not a procedure. The numbers are in `scripts/synthesis-measure.mjs`
 * and re-derivable at any time; none of them is quoted from a document.
 *
 * ── ONE IMPLEMENTATION, THREE CALLERS ───────────────────────────────────────
 *
 * `scripts/synthesis-measure.mjs` measures with it, `scripts/synthesis-seed.mjs`
 * writes candidates with it, and `app/admin/synthesis/page.tsx` explains on
 * screen what each rule did. Two definitions of "what counts as a candidate" is
 * the failure this repo keeps re-learning (`readFixtureDates()`,
 * `v_service_expiry`, the merge detector), so the rules live here and nowhere
 * else.
 *
 * RAW-NODE LOADABLE, and `scripts/check-eval-imports.mjs` enforces it: no path
 * aliases, no extension-less local imports, no enums, no parameter properties.
 * Pure — no Supabase client, no env, no I/O. Rows in, plain objects out.
 *
 * ── THE UNIT OF SYNTHESIS IS A CLUSTER, NOT A TICKET ────────────────────────
 *
 * This is the design decision the whole item turns on. 17,950 tickets do not
 * become 17,950 documents; the corpus holds a few hundred recurring SHAPES —
 * "WordPress Version + Plugin Updates" arrives 141 times from 65 clients — and
 * each shape is at most one document. Choosing the cluster as the unit is also
 * what makes the Freshdesk cost bounded: a document needs a SAMPLE of bodies,
 * not every body, so the fetch is capped per cluster rather than per ticket
 * (1,120 fetches instead of 17,972 — see synthesis-fetch.mjs for the measured
 * per-call cost and the tenant's 40-per-minute ceiling).
 *
 * ── WHY THE SHAPE IS BUILT BY DOCUMENT FREQUENCY ────────────────────────────
 *
 * A Verz ticket subject is usually `<client name>: <what happened>`. Removing
 * the client name is what leaves a shape behind, and there is no list to remove
 * it with — Laravel's `client_name` is frequently a person, the same company is
 * spelled four ways, and `client_id` is null on 45% of the corpus. So the
 * client name is removed by the property that distinguishes it: **it is rare.**
 * A token appearing in fewer than MIN_DF subjects is treated as an entity and
 * dropped; what survives is the vocabulary the tickets share. Measured, that is
 * 359 tokens out of 5,698.
 *
 * **This is a coarse instrument and the code says so rather than pretending
 * otherwise.** 272 clusters collapse to a SINGLE surviving token — "website",
 * 300 tickets across 137 clients — which is a bucket, not a topic. Those are
 * excluded from the candidate set by `minTokens`, and reported, because a
 * candidate list that silently contained them would be asking a human to
 * approve a knowledge document about "website".
 */

export const SELECTOR_VERSION = "16.E.6-1";

export interface CorpusTicket {
  id?: string;
  freshdesk_ticket_id: string;
  client_id: string | null;
  website_id?: string | null;
  subject: string | null;
  category?: string | null;
  requester_email: string | null;
  created_at: string;
  resolved_at?: string | null;
}

export interface ExclusionRule {
  /** Stored on the run, so a count can be traced back to the rule that made it. */
  key: string;
  /** One sentence, shown on the review screen. */
  why: string;
  test: (t: CorpusTicket) => boolean;
}

const localPart = (email: string | null | undefined): string =>
  String(email ?? "").split("@")[0].toLowerCase();

export const senderDomain = (email: string | null | undefined): string =>
  typeof email === "string" && email.includes("@") ? String(email.split("@").pop()).toLowerCase() : "(none)";

/**
 * WHAT IS IN `v_ticket_corpus` THAT IS STILL NOT KNOWLEDGE.
 *
 * 16.0.7 classified machine mail by SUBJECT SHAPE against eleven named phrases
 * — monitor up/down, site lockout, security digest and seven more — and that
 * was the right axis for what it was after. It leaves two families behind, both
 * measured here on the live corpus:
 *
 *   1. **Automated mail whose shape is not on the list.** 1,720 tickets in the
 *      "human" corpus come from a `no-reply@`-style sender: 992 from Verz's own
 *      notification address, 184 from Grammarly's marketing list, 180 from the
 *      hosting vendor. `classify.ts` never looks at the sender, deliberately
 *      and for a good reason (site-lockout notices arrive from 20 different
 *      senders, most of them the client's own domain) — but the converse rule
 *      is cheap and catches a family the phrase list cannot.
 *   2. **Real mail from real people that is TRANSACTIONAL rather than
 *      instructive.** An invoice, a receipt, a renewal notice, an OTP, a
 *      passdown to the maintenance team. A person wrote it, it is resolved, and
 *      there is nothing in it a future support agent can learn.
 *
 * ORDER MATTERS AND FIRST MATCH WINS, so the counts partition the corpus rather
 * than overlapping. The order is from most certain to least: sender, then
 * envelope shape, then subject topic.
 *
 * **These rules do not delete anything and are not a second classification.**
 * They narrow a candidate list a human then approves. That is deliberate: every
 * one of them is a heuristic, `credential` and `internal-handover` in
 * particular will misfire, and the failure of a heuristic here costs a
 * candidate — not a ticket, and not an answer.
 */
export const EXCLUSIONS: ReadonlyArray<ExclusionRule> = [
  {
    key: "fixture",
    why: "Seeded test rows, not real tickets — a non-numeric Freshdesk id, or the all-zero fixture client.",
    test: (t) =>
      !/^\d+$/.test(String(t.freshdesk_ticket_id ?? "")) ||
      String(t.client_id ?? "").startsWith("00000000-0000-0000-0000-0000000000"),
  },
  {
    key: "automated-sender",
    why: "From a no-reply/notification/alert address. 1,720 of these are still classed human, because classify.ts matches subject shape and never looks at the sender.",
    test: (t) =>
      /^(no-?reply|do-?not-?reply|noreply\d*|notification|notifications|alerts?|mailer-daemon|postmaster|bounce|automated|auto)/i.test(
        localPart(t.requester_email)
      ),
  },
  {
    key: "auto-reply",
    why: "Out-of-office, bounce, calendar acknowledgement, or an empty subject placeholder. The envelope, not the conversation.",
    test: (t) =>
      /^\s*(automatic reply|out of office|undeliverable|delivery status notification|auto[- ]?reply|read:|accepted:|declined:|\(no subject)/i.test(
        t.subject ?? ""
      ) ||
      /\b(undelivered mail returned|mail delivery (failed|subsystem)|returning message to sender)\b/i.test(t.subject ?? ""),
  },
  {
    key: "billing",
    why: "Invoice, receipt, quote or payment. Commercial paperwork — and the family most likely to carry a contract value into a document anyone can read.",
    test: (t) =>
      /\b(invoices?|receipts?|quotations?|payment|statement of account|billing|bill notice|purchase order|credit note|xero)\b/i.test(
        t.subject ?? ""
      ) || /\b(quote|bill|inv)\s+[a-z]?\d/i.test(t.subject ?? ""),
  },
  {
    key: "renewal-notice",
    why: "A renewal or expiry reminder. The renewal PROCESS is knowledge; 671 copies of the notice are not.",
    test: (t) =>
      /\b(renewal notice|going to expire|expiring soon|expire today|expire soon|renewal reminder|action required)\b/i.test(
        t.subject ?? ""
      ),
  },
  {
    key: "credential",
    why: "OTPs, login details, password resets, security alerts. Nothing to learn, and the one family whose bodies must never be summarised anywhere.",
    test: (t) =>
      /\b(otp|one[- ]time password|login details|login credentials|authentication code|verification code|password reset|reset password|confirmation code|security alert|new cpanel)\b/i.test(
        t.subject ?? ""
      ),
  },
  {
    key: "internal-handover",
    why: "Passdown/handover between Verz teams, leave notices, greetings. Internal choreography rather than a problem and its fix — the single largest exclusion at 1,814.",
    test: (t) =>
      /\b(passdown|pass down|passdwon|pass-down|handover|hand over|on leave|greetings|invit(e|ing) you to join)\b/i.test(
        t.subject ?? ""
      ),
  },
  {
    key: "routine-report",
    why: "A scheduled report or digest. Its CONTENT is a status snapshot of one site on one day, which ages out immediately.",
    test: (t) =>
      /\b(maintenance review|review\/report|routine maintenance report|monthly report|weekly report|scheduled site scan|digest)\b/i.test(
        t.subject ?? ""
      ),
  },
  {
    key: "marketing",
    why: "Vendor marketing that landed in the support inbox. 184 of them are Grammarly.",
    test: (t) =>
      /(grammarly|is here—|unsubscribe|webinar|newsletter|black friday|% off|special offer)/i.test(
        `${t.subject ?? ""} ${t.requester_email ?? ""}`
      ),
  },
  {
    key: "no-subject",
    why: "Under eight characters of subject. Nothing to shape and nothing to cluster on.",
    test: (t) => String(t.subject ?? "").trim().length < 8,
  },
];

/**
 * Words carried by so many subjects that they say nothing, plus the corporate
 * suffixes every Singapore company name ends in. Removed BEFORE document
 * frequency is counted, so they cannot become the single token a cluster is
 * named after.
 */
const STOP = new Set(
  ("a an and the of for to in on at is are was were be been it this that with from by re fw fwd our your you we i us my " +
    "their his her its as or if not no yes please kindly pls thanks thank hi hello dear regards new sg pte ltd com www")
    .split(" ")
);

/**
 * A subject reduced to the tokens that might be shared with another subject.
 *
 * Domains go first and whole: `www.athena-holdings.com` must not survive as
 * three tokens, and stripping punctuation before domains would produce exactly
 * that. Reply prefixes go because "Re: website is down" and "website is down"
 * are the same shape — a distinction 16.0.7 needs (a reply is always a person)
 * and this does not.
 */
export function subjectTokens(subject: string | null | undefined): string[] {
  return String(subject ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/^\s*((re|fw|fwd|automatic reply)\s*:\s*)+/i, "")
    .replace(/\[\s*verz\s*#\s*\d+\s*\]/gi, " ")
    .replace(/\b[a-z0-9][a-z0-9-]*(\.[a-z0-9-]+)+\b/g, " ")
    .replace(/\d+/g, " ")
    .replace(/[^\w ]+/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !STOP.has(t));
}

export interface SelectionParams {
  /** A token in fewer than this many subjects is treated as an entity and dropped. */
  minDocFrequency: number;
  /** A cluster smaller than this is not a pattern. */
  minSize: number;
  /** Distinct clients (or sender domains, when client_id is null) the shape must span. */
  minParties: number;
  /** Surviving tokens the shape key must have. 1 produces buckets like "website". */
  minTokens: number;
  /** Bodies fetched per approved cluster. The cost lever. */
  sampleCap: number;
}

export const DEFAULT_PARAMS: SelectionParams = {
  minDocFrequency: 25,
  minSize: 5,
  minParties: 3,
  minTokens: 2,
  sampleCap: 12,
};

export interface Cluster {
  shapeKey: string;
  label: string;
  ticketCount: number;
  distinctClients: number;
  distinctSenderDomains: number;
  firstSeen: string;
  lastSeen: string;
  freshdeskIds: string[];
  sampleFreshdeskIds: string[];
  sampleSubjects: string[];
  /** Fails one of the thresholds — kept in the result so the near-misses are visible. */
  isCandidate: boolean;
  /** Which threshold it failed, for the screen. Null when it is a candidate. */
  rejectedBy: string | null;
}

export interface Selection {
  params: SelectionParams;
  selectorVersion: string;
  corpusRows: number;
  excluded: Record<string, number>;
  excludedTotal: number;
  keptRows: number;
  /** Tickets with no surviving token at all — no shape to cluster on. */
  unshaped: number;
  vocabulary: number;
  vocabularyBeforeCutoff: number;
  clusters: Cluster[];
  candidates: Cluster[];
  singletons: number;
  candidateTickets: number;
  /** Bodies a full pass over the approved candidates would fetch. */
  sampledFetches: number;
}

/**
 * The whole selection, as data.
 *
 * Every intermediate count is returned rather than printed, because the seeder
 * writes them onto the run row and the screen shows them. A figure that exists
 * only inside a console log is a figure the next person re-derives differently.
 */
export function selectCandidates(
  tickets: ReadonlyArray<CorpusTicket>,
  params: SelectionParams = DEFAULT_PARAMS
): Selection {
  const excluded: Record<string, number> = {};
  for (const rule of EXCLUSIONS) excluded[rule.key] = 0;

  const kept: CorpusTicket[] = [];
  for (const t of tickets) {
    const hit = EXCLUSIONS.find((r) => r.test(t));
    if (hit) excluded[hit.key]++;
    else kept.push(t);
  }

  // Document frequency over the KEPT rows only. Counting it over the whole
  // corpus would let 1,720 notification subjects vote on what counts as shared
  // vocabulary, which is the population this step just removed.
  const df = new Map<string, number>();
  const perTicket = kept.map((t) => {
    const uniq = [...new Set(subjectTokens(t.subject))];
    for (const tok of uniq) df.set(tok, (df.get(tok) ?? 0) + 1);
    return uniq;
  });

  const byShape = new Map<string, Cluster>();
  let unshaped = 0;
  kept.forEach((t, i) => {
    const surviving = perTicket[i].filter((tok) => (df.get(tok) ?? 0) >= params.minDocFrequency).sort();
    if (surviving.length === 0) {
      unshaped++;
      return;
    }
    // Capped at ten tokens: a long subject that shares eleven common words with
    // nothing else is its own cluster either way, and an uncapped key makes the
    // stored shape unreadable on screen.
    const shapeKey = surviving.slice(0, 10).join(" ");
    let c = byShape.get(shapeKey);
    if (!c) {
      c = {
        shapeKey,
        label: t.subject ?? "",
        ticketCount: 0,
        distinctClients: 0,
        distinctSenderDomains: 0,
        firstSeen: t.created_at,
        lastSeen: t.created_at,
        freshdeskIds: [],
        sampleFreshdeskIds: [],
        sampleSubjects: [],
        isCandidate: false,
        rejectedBy: null,
      };
      byShape.set(shapeKey, c);
      // Two parallel sets per cluster, dropped before the object is returned.
      (c as unknown as { _clients: Set<string> })._clients = new Set<string>();
      (c as unknown as { _domains: Set<string> })._domains = new Set<string>();
    }
    c.ticketCount++;
    if (t.client_id) (c as unknown as { _clients: Set<string> })._clients.add(t.client_id);
    (c as unknown as { _domains: Set<string> })._domains.add(senderDomain(t.requester_email));
    c.freshdeskIds.push(String(t.freshdesk_ticket_id));
    // The SHORTEST subject wins as the label: it is the one carrying least
    // client-specific decoration, so it reads closest to the shape itself.
    if ((t.subject ?? "").length < c.label.length) c.label = t.subject ?? c.label;
    if (c.sampleSubjects.length < 5) c.sampleSubjects.push(t.subject ?? "");
    if (t.created_at < c.firstSeen) c.firstSeen = t.created_at;
    if (t.created_at > c.lastSeen) c.lastSeen = t.created_at;
  });

  const clusters = [...byShape.values()].map((c) => {
    const withSets = c as unknown as { _clients: Set<string>; _domains: Set<string> };
    c.distinctClients = withSets._clients.size;
    c.distinctSenderDomains = withSets._domains.size;
    delete (c as unknown as Record<string, unknown>)._clients;
    delete (c as unknown as Record<string, unknown>)._domains;

    // WHY `max` AND NOT `distinctClients` ALONE. client_id is null on 45% of
    // the corpus — Freshdesk's own company field is empty and the domain never
    // matched a website — so a shape genuinely spanning twenty organisations
    // can show `distinctClients: 0`. The sender's mail domain is the fallback
    // evidence of breadth, and it is the weaker of the two, so it is used only
    // when it is the larger. Both numbers are stored, and the screen shows
    // both, because "20 domains, 0 clients" is itself worth seeing.
    const parties = Math.max(c.distinctClients, c.distinctSenderDomains);
    const tokens = c.shapeKey.split(" ").length;

    if (c.ticketCount < params.minSize) c.rejectedBy = "too-few-tickets";
    else if (parties < params.minParties) c.rejectedBy = "one-party";
    else if (tokens < params.minTokens) c.rejectedBy = "shape-too-broad";
    c.isCandidate = c.rejectedBy === null;

    // Evenly spread across the cluster rather than the first N, so the sample
    // spans its whole date range instead of one week in 2022.
    const step = Math.max(1, Math.floor(c.freshdeskIds.length / params.sampleCap));
    for (let i = 0; i < c.freshdeskIds.length && c.sampleFreshdeskIds.length < params.sampleCap; i += step) {
      c.sampleFreshdeskIds.push(c.freshdeskIds[i]);
    }
    return c;
  });

  clusters.sort((a, b) => b.ticketCount - a.ticketCount);
  const candidates = clusters.filter((c) => c.isCandidate);

  return {
    params,
    selectorVersion: SELECTOR_VERSION,
    corpusRows: tickets.length,
    excluded,
    excludedTotal: tickets.length - kept.length,
    keptRows: kept.length,
    unshaped,
    vocabulary: [...df.values()].filter((v) => v >= params.minDocFrequency).length,
    vocabularyBeforeCutoff: df.size,
    clusters,
    candidates,
    singletons: clusters.filter((c) => c.ticketCount === 1).length,
    candidateTickets: candidates.reduce((s, c) => s + c.ticketCount, 0),
    sampledFetches: candidates.reduce((s, c) => s + c.sampleFreshdeskIds.length, 0),
  };
}
