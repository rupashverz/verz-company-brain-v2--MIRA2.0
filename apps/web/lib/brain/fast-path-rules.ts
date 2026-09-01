/**
 * 16.A.6 — FAST-PATH ROUTER, the recognition + answer-composition half.
 *
 * Dependency-free by design, the same choice prefetch-candidates.ts already
 * made and for the identical reason: the thing most worth testing here — did
 * the ambiguity check actually refuse to guess — is exactly the thing that is
 * hardest to exercise live, so this half stays import-free (no `@/` aliases,
 * no Supabase) so a test can run it directly under raw Node without
 * credentials or a deployment. `fast-path.ts` is the thin, Supabase-dependent
 * other half: it calls `executeBrainTool` with the plan this file produces,
 * then hands the raw result back here to be interpreted into an answer or a
 * refusal to answer.
 *
 * ── THE SHAPES, MEASURED AGAINST REAL HISTORY, NOT GUESSED (16.A.6.1) ────────
 *
 * `node scripts/_tmp-investigate-fastpath-shapes.mjs` (throwaway, not
 * committed) read every real `ai_conversations` row with `source = 'human'`
 * — 64 rows, 40 distinct after normalising — and tagged each with a shape
 * heuristic. Small-talk aside ("ping", "hi", "who are you"), the two shapes
 * that actually recur are:
 *
 *   expiry_or_renewal   13 / 40 (32.5%) — "when does momentum.asia hosting
 *                       expire?" (x2), "When is SNM Hosting expiring?",
 *                       "When does Tan Wei Auto's domain expire?"
 *   contact_lookup       7 / 40 (17.5%) — "Who is our contact there in Tan
 *                       Wei Auto's?", "Contact person of pactrims.org?"
 *
 * A third shape the roadmap item names directly — hours/credits remaining —
 * appears 4/40 times and is built here anyway, on a narrower justification:
 * every one of those four real occurrences is COMPOUND ("what is their
 * contract value, AND how many service credit hours remain?"), asking for
 * two attributes in one sentence. 16.A.6.1 is explicit that combining
 * attributes is exactly what does NOT qualify, so the rule below is built to
 * require the question ask for hours ALONE — which means it correctly falls
 * through on all 4 real occurrences today (0/4 isolated hits). It stays
 * built rather than dropped because (a) it is 16.A.6.1's own second named
 * example, (b) it is one of the original nine Maintenance Brain v1 questions
 * this whole system exists to answer (man-hours), and (c) the marginal cost
 * is near zero — it shares its entity resolution and its tool call with the
 * contact rule. But report the 0/4 honestly rather than implying it is
 * pulling its weight today; see the roadmap entry for the real count.
 *
 * NOT built: a fourth rule. "hosting_where" (6/40) turned out on inspection
 * to be the SAME questions as the expiry-shaped ones ("when does X's hosting
 * expire" mentions "hosting" too) rather than a distinct shape, and
 * ticket-status (1/40) and comparison/judgement questions (1/40) are far too
 * thin to justify one — which is the same "don't build a rule nothing asks
 * for" instinct 16.A.7 already reached for prefetch candidates.
 *
 * ── WHY REGEX AND NOT A GROWING PHRASE LIST (16.A.6.2) ───────────────────────
 *
 * Three fixed shapes, each anchored on the specific phrasing that actually
 * recurred ("when does/is/will ... expire", "contact person of ...", "...
 * hours ... remain/left"), not a lexicon of synonyms grown to catch every
 * variant. A question phrased differently correctly does not match and falls
 * through to the model — which is the whole safety argument, not a gap in
 * this file.
 *
 * ── THE TWO-LAYER AMBIGUITY CHECK (16.A.6.2's "if the match is not
 * unambiguous, fall through") ─────────────────────────────────────────────────
 *
 * Layer 1, in `planFastPathRule` below: is the QUESTION TEXT itself
 * unambiguous — exactly one line-type keyword, no competing record-type
 * keyword, an extractable entity reference. Fails closed: 0 or 2+ keyword
 * hits, or no entity, means no plan at all.
 *
 * Layer 2, in `interpretFastPathResult` below: once the REAL DATA comes back,
 * is it STILL unambiguous — exactly one resolved client, exactly one site
 * on it (for a name-resolved expiry lookup), exactly one live line of the
 * requested type, exactly one active maintenance contract. A question can
 * pass layer 1 and still fail layer 2 (a client with two live hosting
 * lines, or two active maintenance contracts) — and layer 2 is what actually
 * protects against a wrong answer, because layer 1 cannot see the data.
 */

import { findDomainCandidates, findEmailCandidates } from "./prefetch-candidates.ts";

export type FastPathLineType = "domain" | "hosting" | "ssl";

/** A reference to the one entity a rule resolved from the question text. */
export type FastPathEntityRef =
  /** A bare domain string — usable with EITHER website_360({domain}) or find_client({query}). */
  | { mode: "domain"; value: string }
  /** A name or email — only find_client's broader search can resolve this. */
  | { mode: "query"; value: string };

export interface FastPathPlan {
  rule: "expiry" | "contact" | "hours";
  toolName: "website_360" | "find_client";
  toolArgs: Record<string, unknown>;
  /** Only set for rule "expiry" — which service-line type the question asked about. */
  lineType?: FastPathLineType;
}

// ---------------------------------------------------------------------------
// Entity extraction, shared across all three rules.
// ---------------------------------------------------------------------------

/**
 * A domain or email token found anywhere in the question — the same
 * domain/email detection 16.A.7 already built and proved safe for exactly
 * this purpose (a query that IS the whole entity reference). Reused, not
 * reimplemented, so the two cannot drift on what counts as a domain.
 */
function extractDomainOrEmail(question: string): FastPathEntityRef | null {
  const domains = findDomainCandidates(question, 1);
  if (domains.length) return { mode: "domain", value: domains[0] };
  const emails = findEmailCandidates(question, 1);
  if (emails.length) return { mode: "query", value: emails[0] };
  return null;
}

/** A bare name captured between `does|is|will` and the given line-type keyword pattern. */
function captureNameBeforeKeyword(question: string, keywordAlternation: string): string | null {
  const re = new RegExp(
    `\\bwhen\\s+(?:does|is|will)\\s+([a-z0-9][\\w .,&'-]{1,60}?)(?:'s)?\\s+(?:${keywordAlternation})\\b`,
    "i"
  );
  const m = question.match(re);
  if (!m) return null;
  const name = m[1].trim();
  return name.length >= 2 ? name : null;
}

/** A bare name captured after one of the contact-lookup trigger phrases. */
function captureNameForContact(question: string): string | null {
  const patterns = [
    /\bcontact\s+person\s+(?:of|for|at)\s+([a-z0-9][\w .,&'-]{1,60}?)\s*[?.!]*$/i,
    /\bwho\s+is\s+(?:our|the|their)\s+contact(?:\s+there)?\s+(?:in|at|for|of)\s+([a-z0-9][\w .,&'-]{1,60}?)(?:'s)?\s*[?.!]*$/i,
    /\bcontact\s+(?:there\s+)?(?:in|at|for)\s+([a-z0-9][\w .,&'-]{1,60}?)(?:'s)?\s*[?.!]*$/i,
  ];
  for (const re of patterns) {
    const m = question.match(re);
    if (m && m[1].trim().length >= 2) return m[1].trim();
  }
  return null;
}

/** A bare name captured around an hours/credits-remaining question. */
function captureNameForHours(question: string): string | null {
  const patterns = [
    /\bhow\s+many\s+(?:service[\s-]?credit\s+)?hours?\s+does\s+([a-z0-9][\w .,&'-]{1,60}?)\s+have\b/i,
    /\bfor\s+([a-z0-9][\w .,&'-]{1,60}?)[\s,-]+(?:what|how\s+many)\b/i,
    /\bdoes\s+([a-z0-9][\w .,&'-]{1,60}?)(?:'s)?\s+(?:hours|credits)\b/i,
  ];
  for (const re of patterns) {
    const m = question.match(re);
    if (m && m[1].trim().length >= 2) return m[1].trim();
  }
  return null;
}

// A JUDGEMENT WORD ANYWHERE MEANS THE QUESTION IS NOT ASKING FOR A STORED
// ATTRIBUTE — 16.A.6.1's own exclusion ("is this client at risk?"), caught
// by the eval rather than assumed: "Does ACE's hours remain low?" matches
// the hours trigger below (hours ... remain) and captures "ACE" as an
// entity just as cleanly as a genuine hours-remaining question, and the
// fast path would have answered with a bare number that never addresses
// what was actually asked — a NUMBER is not a JUDGEMENT about that number,
// and handing one back dressed as an answer to the other is exactly
// "confidently wrong at speed". Checked once, for all three rules, rather
// than three times, so a new rule inherits the exclusion by construction.
const JUDGEMENT_WORDS_RE =
  /\b(?:low|high|good|bad|enough|sufficient|too\s+(?:many|few|much|little)|running\s+(?:low|out)|at\s+risk|worst|best|okay|ok|fine|healthy|concerning|worried|worrying)\b/i;

// ---------------------------------------------------------------------------
// Rule 1 — expiry date for one service line on one resolved site.
// ---------------------------------------------------------------------------

/**
 * ── WIDENED 2026-09-01 FROM THE REAL CORPUS, NOT FROM IMAGINATION ──────────
 *
 * The original opener was `when does|is|will`, and §6.16.5's own note says the
 * rules should come from reading what people actually asked rather than
 * guessing the top three. R42's corpus made that possible: of 87 real
 * questions, the fast path covered 9. Sixteen of the remaining 78 carry expiry
 * intent, and they are phrased as often without the "when" opener as with it:
 *
 *   "hosting of snm expiring on ?"
 *   "SNM domain expiring on which date ?"
 *   "What is the domain expiry date of ADJ"
 *   "what is the expiry of verzdesign.com domain?"
 *
 * These are the SAME question the rule already answers, refused on word order.
 *
 * ONLY FIVE OF THE SIXTEEN ARE ADDED, and the other eleven are the point of
 * the exercise. They stay out because they are genuinely different questions:
 * aggregates across all clients ("which hosting expiring today?", "any records
 * that expired in 2024 or earlier?"), a follow-up needing the previous turn
 * ("and when does it expire?"), two asks in one ("what hosting does CareCorner
 * have AND when does it expire?"), and a comparison ("which of CareCorner's
 * services expire soonest?"). A fast path that answered those would be fast
 * and wrong, and a wrong answer in 0.9s is worse than a right one in 20.
 *
 * The existing guards do most of that work unchanged — JUDGEMENT_WORDS_RE
 * still refuses "soonest" and "good", COMPETING_RECORD_TYPE_RE still refuses
 * "hosting AND maintenance". What the added alternatives deliberately do NOT
 * match is a bare "expiring" or "expired": `expiring on` and `expiry of|for`
 * both require the preposition that marks a question about ONE named thing,
 * which is exactly what separates "snm hosting expiring on?" from "which
 * hosting expiring today?".
 */
const EXPIRY_OPENER_RE =
  /\bwhen\s+(?:does|is|will)\b|\bexpiring\s+on\b|\bexpiry\s+(?:date\s+)?(?:of|for)\b/i;

// A different RECORD TYPE mentioned alongside the line-type keyword means the
// question is combining two facts (e.g. "SNM hosting AND MAINTENANCE
// expiring?", a real question in the sample) — 16.A.6.1's own exclusion,
// found by reading the real question that would otherwise have matched.
const COMPETING_RECORD_TYPE_RE = /\b(?:maintenance|contract|plan|credits?|hours?)\b/i;

const LINE_TYPE_KEYWORDS: Array<{ re: RegExp; lineType: FastPathLineType; pattern: string }> = [
  { re: /\bdomain\b/i, lineType: "domain", pattern: "domain" },
  { re: /\bhosting\b/i, lineType: "hosting", pattern: "hosting" },
  { re: /\b(?:ssl|certificate|cert)\b/i, lineType: "ssl", pattern: "ssl|certificate|cert" },
];

function planExpiry(question: string): FastPathPlan | null {
  if (!EXPIRY_OPENER_RE.test(question)) return null;
  if (COMPETING_RECORD_TYPE_RE.test(question)) return null;

  const matchedTypes = LINE_TYPE_KEYWORDS.filter((k) => k.re.test(question));
  const distinctTypes = new Set(matchedTypes.map((k) => k.lineType));
  if (distinctTypes.size !== 1) return null; // 0 = nothing to look up; 2+ = which one?
  const { lineType, pattern } = matchedTypes[0];

  const entity = extractDomainOrEmail(question) ?? (() => {
    const name = captureNameBeforeKeyword(question, pattern);
    return name ? ({ mode: "query", value: name } as const) : null;
  })();
  if (!entity) return null;

  const toolName = entity.mode === "domain" ? "website_360" : "find_client";
  const toolArgs = entity.mode === "domain" ? { domain: entity.value } : { query: entity.value };
  return { rule: "expiry", toolName, toolArgs, lineType };
}

// ---------------------------------------------------------------------------
// Rule 2 — the client's contact on file.
// ---------------------------------------------------------------------------

const CONTACT_TRIGGER_RES = [
  /\bcontact\s+person\s+(?:of|for|at)\s+/i,
  /\bwho\s+is\s+(?:our|the|their)\s+contact\b/i,
  /\bcontact\s+(?:there\s+)?(?:in|at|for)\s+/i,
];

// Excludes "who i can contact for domain renewal" / "who handles maintenance
// renewals" — real questions in the sample that are asking who at VERZ
// handles renewals (an escalation-routing question, answered from
// escalation.ts/the system prompt), not who the client's own contact is.
const INTERNAL_ROUTING_RE = /\b(?:renew\w*|escalat\w*|handles?)\b/i;

function planContact(question: string): FastPathPlan | null {
  if (!CONTACT_TRIGGER_RES.some((re) => re.test(question))) return null;
  if (INTERNAL_ROUTING_RE.test(question)) return null;

  const entity = extractDomainOrEmail(question) ?? (() => {
    const name = captureNameForContact(question);
    return name ? ({ mode: "query", value: name } as const) : null;
  })();
  if (!entity) return null;

  return { rule: "contact", toolName: "find_client", toolArgs: { query: entity.value } };
}

// ---------------------------------------------------------------------------
// Rule 3 — service-credit hours remaining, alone (see file header: 0/4 real
// occurrences today, all compound and correctly excluded by this same check).
// ---------------------------------------------------------------------------

const HOURS_TRIGGER_RE =
  /\b(?:service[\s-]?credit\s+)?hours?\b.{0,40}\b(?:remain\w*|left|balance|have)\b|\b(?:remain\w*|left|balance)\b.{0,40}\bhours?\b/i;

// The compound shape every real occurrence takes — asking for hours AND a
// money figure in one sentence. That combines two attributes, which
// 16.A.6.1 says does not qualify, and money additionally needs the
// capability check the slow lane already applies via redaction — safer to
// let the whole compound question fall through than to answer half of it.
const MONEY_IN_QUESTION_RE = /\b(?:contract\s+value|price|worth|cost|how\s+much)\b/i;

function planHours(question: string): FastPathPlan | null {
  if (!HOURS_TRIGGER_RE.test(question)) return null;
  if (MONEY_IN_QUESTION_RE.test(question)) return null;

  const entity = extractDomainOrEmail(question) ?? (() => {
    const name = captureNameForHours(question);
    return name ? ({ mode: "query", value: name } as const) : null;
  })();
  if (!entity) return null;

  return { rule: "hours", toolName: "find_client", toolArgs: { query: entity.value } };
}

/**
 * Try each rule in a fixed order and return the first plan, or null if none
 * of the three shapes match. Order does not matter for correctness today —
 * the trigger phrases do not overlap — but is fixed rather than data-driven
 * so a match is always reproducible from the same question text.
 */
export function planFastPathRule(question: string): FastPathPlan | null {
  const q = String(question ?? "").trim();
  if (!q) return null;
  if (JUDGEMENT_WORDS_RE.test(q)) return null;
  return planExpiry(q) ?? planContact(q) ?? planHours(q);
}

// ---------------------------------------------------------------------------
// Interpretation — turning the REAL tool result into an answer, or refusing.
// Pure functions: no Supabase, so every ambiguity case below is testable by
// handing in a hand-built object, without a live database.
// ---------------------------------------------------------------------------

interface FastPathSite {
  domain: string | null;
  clientName: string | null;
  domains: Array<Record<string, unknown>>;
  hosting: Array<Record<string, unknown>>;
  ssl: Array<Record<string, unknown>>;
}

/**
 * website_360 and find_client (client_360) return DIFFERENT shapes for "the
 * one site this question is about" — this reconciles them into one shape, or
 * returns null when the result is not a single resolved site.
 *
 * BOTH tools signal "not a single answer" the same way: a `matches` array
 * (present for 0 candidates as `{matches:[]}`, and for 2+ as
 * `{matches:[...], note}` — never present on a genuine single-record
 * success), or an `error` key. Checked first, uniformly, before either shape
 * is assumed.
 */
function resolveSiteFromToolResult(toolResult: unknown): FastPathSite | null {
  if (!toolResult || typeof toolResult !== "object") return null;
  const r = toolResult as Record<string, unknown>;
  if (Array.isArray(r.matches)) return null; // 0 or 2+ candidates — ambiguous either way
  if (typeof r.error === "string") return null;

  // website_360's success shape: a `website` key, never present on client_360.
  if (r.website && typeof r.website === "object") {
    const website = r.website as Record<string, unknown>;
    const client = r.client as Record<string, unknown> | null | undefined;
    return {
      domain: typeof website.domain === "string" ? website.domain : null,
      clientName: client && typeof client.name === "string" ? client.name : null,
      domains: Array.isArray(r.domains) ? (r.domains as Array<Record<string, unknown>>) : [],
      hosting: Array.isArray(r.hosting) ? (r.hosting as Array<Record<string, unknown>>) : [],
      ssl: Array.isArray(r.ssl) ? (r.ssl as Array<Record<string, unknown>>) : [],
    };
  }

  // find_client's success shape: client_360 fields, including `sites`.
  const sites = r.sites;
  if (!Array.isArray(sites) || sites.length !== 1) return null; // 0 or 2+ sites — which one?
  const s = sites[0] as Record<string, unknown>;
  const client = r.client as Record<string, unknown> | null | undefined;
  const matched = r.matched as Record<string, unknown> | null | undefined;
  const summary = r.summary as Record<string, unknown> | null | undefined;
  return {
    domain: typeof s.domain === "string" ? s.domain : null,
    clientName:
      (client && typeof client.name === "string" && client.name) ||
      (matched && typeof matched.name === "string" && matched.name) ||
      (summary && typeof summary.client_record_name === "string" && summary.client_record_name) ||
      null,
    domains: Array.isArray(s.domains) ? (s.domains as Array<Record<string, unknown>>) : [],
    hosting: Array.isArray(s.hosting) ? (s.hosting as Array<Record<string, unknown>>) : [],
    ssl: Array.isArray(s.ssl) ? (s.ssl as Array<Record<string, unknown>>) : [],
  };
}

const LINE_TYPE_LABEL: Record<FastPathLineType, string> = {
  domain: "Domain registration",
  hosting: "Hosting",
  ssl: "SSL certificate",
};

/** Today in Singapore, and the same day-diff formula client360.ts's contractStatus already uses. */
function daysUntil(dateStr: string): number {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Singapore" }).format(new Date());
  return Math.round((Date.parse(`${dateStr}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
}

function daysWords(days: number): string {
  if (days < 0) return `${Math.abs(days)} day${Math.abs(days) === 1 ? "" : "s"} ago`;
  if (days === 0) return "today";
  return `in ${days} day${days === 1 ? "" : "s"}`;
}

/**
 * THE ONE LINE THIS ANSWER RESTS ON, or null when the question cannot be
 * answered from exactly one.
 *
 * Extracted 2026-08-29 so the answer and its CITATION select the same record
 * rather than each deciding for itself. Rupash reported the bug that made this
 * necessary: asking "when is SNM hosting expiring?" cited five Laravel
 * maintenance records and Freshdesk, none of which the answer used. The fast
 * path reads one hosting line out of a whole client_360 payload, and citing
 * the payload credited the answer to everything that came back with it.
 *
 * Two readers, one definition. A citation helper that re-derived "which line"
 * with its own copy of this expression would drift from the answer it claims
 * to source, which is this repo's most repeated failure.
 */
export function selectExpiryLine(
  lineType: FastPathLineType,
  site: FastPathSite
): Record<string, unknown> | null {
  const arr = site[lineType === "domain" ? "domains" : lineType === "hosting" ? "hosting" : "ssl"];
  // 0 or 2+ live lines of this type — which one? The fast path declines rather
  // than picking, which is why this returns null instead of arr[0].
  if (!Array.isArray(arr) || arr.length !== 1) return null;
  return arr[0] as Record<string, unknown>;
}

/**
 * What the fast path actually read, for the citation line.
 *
 * A service line lives in the Lark renewals Base, so this names Lark and
 * nothing else — which is the whole point of the fix. The answer used one row;
 * the footer now says one row.
 */
export function fastPathCitations(
  plan: { rule: string; lineType?: FastPathLineType | null },
  toolResult: unknown
): Array<{ system: "lark"; label: string; ref?: string }> {
  if (plan.rule !== "expiry" || !plan.lineType) return [];
  const site = resolveSiteFromToolResult(toolResult);
  if (!site) return [];
  const line = selectExpiryLine(plan.lineType, site);
  if (!line) return [];
  const ref = typeof line.lark_record_id === "string" ? line.lark_record_id : undefined;
  const label = String(site.domain ?? line.domain_linked ?? line.description ?? "service line");
  // No record id means nothing to point a person at, and a citation nobody can
  // follow is worse than none — the rule citations.ts is built on.
  return ref ? [{ system: "lark", label, ref }] : [];
}

export function buildExpiryAnswer(lineType: FastPathLineType, site: FastPathSite): string | null {
  const line = selectExpiryLine(lineType, site);
  if (!line) return null;
  const expiresAt = line.expires_at;
  if (typeof expiresAt !== "string" || !expiresAt) return null;

  const label = LINE_TYPE_LABEL[lineType];
  const domain = site.domain ?? "this site";
  const days = daysUntil(expiresAt);
  const status = typeof line.status === "string" ? line.status : null;
  const renewNote = typeof line.renew_note === "string" && line.renew_note.trim() ? line.renew_note.trim() : null;
  const provider = typeof line.provider === "string" && line.provider.trim() ? line.provider.trim() : null;
  const verifiedAt = typeof line.verified_at === "string" ? line.verified_at : null;

  let answer =
    `${label} for ${domain}${site.clientName ? ` (${site.clientName})` : ""} expires on ${expiresAt} — ${daysWords(days)}.`;
  if (status) answer += ` Status: ${status}.`;
  if (renewNote) answer += ` Renewal note on file: "${renewNote}".`;
  if (provider) answer += ` Provider: ${provider}.`;
  answer += verifiedAt
    ? ` This date has been independently verified as of ${verifiedAt}.`
    : ` This date is as recorded in our renewals system, not independently re-verified against the live registrar/certificate — use live_site_check for that.`;
  answer +=
    "\n\nAnswered directly from our records (service_lines) — no AI model was involved in composing this reply.";
  return answer;
}

export function buildContactAnswer(toolResult: unknown): string | null {
  if (!toolResult || typeof toolResult !== "object") return null;
  const r = toolResult as Record<string, unknown>;
  if (Array.isArray(r.matches)) return null;
  if (typeof r.error === "string") return null;

  const summary = r.summary as Record<string, unknown> | undefined;
  const contact = summary?.primary_contact as { name?: string; email?: string; phone?: string } | null | undefined;
  if (!contact || !contact.name) return null; // nobody on file — let the slow lane phrase that

  const matched = r.matched as Record<string, unknown> | undefined;
  const clientName =
    (typeof summary?.client_record_name === "string" && summary.client_record_name) ||
    (typeof matched?.name === "string" && matched.name) ||
    "this client";

  let answer = `The contact on file for ${clientName} is ${contact.name}`;
  if (contact.email) answer += ` (${contact.email})`;
  if (contact.phone) answer += `, ${contact.phone}`;
  answer += ".";
  const contactCount = typeof summary?.contact_count === "number" ? summary.contact_count : null;
  if (contactCount && contactCount > 1) {
    answer += ` ${contactCount} contacts are on file in total for this client; this is the one flagged primary, or the best available with an email if none is flagged.`;
  }
  answer += "\n\nAnswered directly from our contact records — no AI model was involved in composing this reply.";
  return answer;
}

export function buildHoursAnswer(toolResult: unknown): string | null {
  if (!toolResult || typeof toolResult !== "object") return null;
  const r = toolResult as Record<string, unknown>;
  if (Array.isArray(r.matches)) return null;
  if (typeof r.error === "string") return null;

  const summary = r.summary as Record<string, unknown> | undefined;
  const maintenance = summary?.maintenance as Record<string, unknown> | undefined;
  const current = maintenance?.current_contract;
  if (!Array.isArray(current) || current.length !== 1) return null; // 0 or 2+ active contracts — which one?
  const plan = current[0] as Record<string, unknown>;
  if (typeof plan.hours_remaining !== "number") return null;

  const matched = r.matched as Record<string, unknown> | undefined;
  const clientName =
    (typeof summary?.client_record_name === "string" && summary.client_record_name) ||
    (typeof matched?.name === "string" && matched.name) ||
    "this client";
  const creditType = plan.credit_type;
  const creditTypeWords =
    creditType === "paid"
      ? "PAID service credits the client bought"
      : creditType === "free"
        ? "FREE credits included in the maintenance package"
        : "credits of an unrecorded type";

  let answer =
    `${clientName} has ${plan.hours_remaining} hour${plan.hours_remaining === 1 ? "" : "s"} remaining` +
    `${typeof plan.hours_contracted === "number" ? ` of ${plan.hours_contracted} contracted` : ""}` +
    ` on their current maintenance contract` +
    `${typeof plan.plan_type === "string" ? ` (${plan.plan_type})` : ""}` +
    `${typeof plan.ends_on === "string" ? `, running until ${plan.ends_on}` : ""}.` +
    ` These are ${creditTypeWords}.`;
  if (typeof plan.hours_caveat === "string" && plan.hours_caveat.trim()) {
    answer += ` ${plan.hours_caveat.trim()}`;
  }
  answer += "\n\nAnswered directly from the maintenance record — no AI model was involved in composing this reply.";
  return answer;
}

/** The single interpretation entry point fast-path.ts calls after the tool runs. */
export function interpretFastPathResult(plan: FastPathPlan, toolResult: unknown): string | null {
  if (plan.rule === "expiry") {
    const site = resolveSiteFromToolResult(toolResult);
    if (!site || !plan.lineType) return null;
    return buildExpiryAnswer(plan.lineType, site);
  }
  if (plan.rule === "contact") return buildContactAnswer(toolResult);
  return buildHoursAnswer(toolResult);
}

// Exported for the eval's synthetic-data edge cases, which construct a
// FastPathSite directly rather than a full tool payload.
export { resolveSiteFromToolResult };
export type { FastPathSite };
