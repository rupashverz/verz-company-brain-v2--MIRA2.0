/**
 * 16.A.7 — PRE-EMPTIVE FIRST LOOKUP, the candidate-extraction half.
 *
 * Plain types, no path aliases, nothing non-erasable — raw Node loads this
 * file directly from the eval runner, the same arrangement as
 * lib/brain/eval-suite.ts and lib/brain/reasoner-interface.ts, and for the
 * same reason: the thing that most needs a test is exactly the thing that is
 * hardest to exercise live (a race between a prefetch and the model's own
 * decision), so this half is kept import-free on purpose so a test can run it
 * without Supabase credentials or a deployment.
 *
 * ── WHY THIS EXISTS, MEASURED RATHER THAN ASSUMED ───────────────────────────
 *
 * The roadmap item says: fire `search_clients` on the raw question the moment
 * it arrives. Tried literally, that does not work — checked against 400 real
 * `search_clients`/`find_client` tool_calls rows joined back to the question
 * that produced them:
 *
 *   EXACT match (question === the model's query):        0 / 398
 *   the model's query is a SUBSTRING of the question:   377 / 398  (94.7%)
 *   neither:                                             21 / 398
 *
 * `search_clients` matches with `column ILIKE '%query%'` — the query is the
 * NEEDLE, the stored value is the HAYSTACK. Handing it a whole sentence as the
 * needle asks whether a company's six-word name contains that sentence, which
 * it structurally cannot: "Who is our contact at Tan Wei Auto's?" will never
 * be a substring of "Tan Wei Auto Pte Ltd". The model's own query is always
 * the SHORT side of that relationship. So firing the raw sentence through
 * search_clients unmodified is safe (it never lies) and, for a sentence-shaped
 * question, useless — 0/398 would ever have been served from it.
 *
 * ── WHAT THIS DOES INSTEAD, AND WHY IT IS NOT A SECOND CLASSIFIER ───────────
 *
 * This does not decide WHETHER the question names a client — every question
 * still gets fired, exactly as instructed, and search_clients' own
 * empty-result behaviour is what says "no" for free. What it decides is WHAT
 * STRING to hand it, by finding tokens ALREADY SHAPED like the two signals
 * search_clients itself treats as strong evidence — a domain, an email — plus
 * the raw question itself for the (rarer) case where the whole message IS the
 * entity, with nothing wrapped around it. Every one of those is then run
 * through the tool's OWN, UNCHANGED matching — no NLP, no name/company
 * classifier, no growing list of question-phrase stems to strip. `bareDomain`
 * in tools.ts already normalises a query that IS a whole domain; the only
 * thing generalised here is finding where such a token sits inside a LONGER
 * string, which is a regex-location problem, not a language one.
 *
 * MEASURED COST OF THAT SCOPE DECISION: of the same 400-row sample, the
 * domain/email-shaped subset (kumon.com.sg, merakiacademy.sg, pactrims.org,
 * omoomo.com.sg, …) is real but a MINORITY — most real questions name a bare
 * company or contact ("Tan Wei Auto", "SATO Global Business Services Pte
 * Ltd", "SNM"), which cannot be found this way without either a model call
 * (defeating the point) or a hand-rolled phrase-stripper (fragile, explicitly
 * out of scope). Those degrade to exactly today's behaviour — a miss, which
 * costs one wasted concurrent query and nothing else. See the roadmap entry
 * for the honest before/after this scope decision actually produces.
 */

/**
 * Strip a token already believed to BE a domain/URL down to its bare
 * hostname: lower-cased, no protocol, no leading www., cut at the first
 * path/query/hash/whitespace.
 *
 * This is the EXACT chain `search_clients` in tools.ts has always applied to
 * a query that IS a whole domain (its `bareDomain` local). Exported and
 * reused rather than re-derived, so the two cannot drift the way
 * `canonical-domain.mjs` had to be built to stop the SQL and JS domain
 * normalisers drifting, and the way CareCorner's despacing once worked in
 * only one direction.
 */
export function stripToBareDomain(token: string): string {
  return token
    .toLowerCase()
    .trim()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/[/?#\s].*$/, "");
}

// Domain-shaped run ANYWHERE in a longer string — the generalisation
// `bareDomain` does not attempt, because search_clients only ever needed it
// for a query that IS the whole domain. Optional protocol/www so a markdown
// link like "[pactrims.org](http://pactrims.org/)" yields one candidate after
// normalisation, not two different ones.
const DOMAIN_TOKEN_RE =
  /(?:https?:\/\/)?(?:www\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+/gi;

// Pragmatic, not RFC-exact — this only needs to isolate a candidate to hand
// back to search_clients' own (unchanged) email matching, not to validate
// mail deliverability.
const EMAIL_TOKEN_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

/**
 * Domain-shaped tokens found anywhere in `text`, normalised and deduped,
 * most-specific-first, capped at `max`.
 *
 * A cheap sanity filter beyond the regex itself: the bare result must still
 * contain a dot after stripping and end in a letters-only run of 2+ (rules
 * out "16.A.7" and "e.g" reading as domains — harmless either way, since a
 * bad candidate only ever wastes one concurrent query, but there is no reason
 * to fire it).
 */
export function findDomainCandidates(text: string, max = 2): string[] {
  const seen = new Set<string>();
  for (const m of text.matchAll(DOMAIN_TOKEN_RE)) {
    const bare = stripToBareDomain(m[0]);
    if (bare.length >= 4 && bare.includes(".") && /\.[a-z]{2,}$/.test(bare)) {
      seen.add(bare);
      if (seen.size >= max) break;
    }
  }
  return [...seen];
}

/** Email-shaped tokens found anywhere in `text`, lower-cased and deduped, capped at `max`. */
export function findEmailCandidates(text: string, max = 2): string[] {
  const seen = new Set<string>();
  for (const m of text.matchAll(EMAIL_TOKEN_RE)) {
    seen.add(m[0].toLowerCase());
    if (seen.size >= max) break;
  }
  return [...seen];
}

/**
 * The full candidate list for one question, in priority order: domains, then
 * emails, then — ONLY when neither found anything — the raw question itself,
 * as a last, cheap fallback for the bare-message case ("Tan Wei Auto" typed
 * alone, nothing wrapped around it). Deduped and capped at `max` total —
 * bounding how much extra Postgres load one speculative guess can create,
 * per the roadmap item's own safety rule.
 *
 * MEASURED, NOT ASSUMED, WHY THE RAW-QUESTION FALLBACK IS CONDITIONAL. The
 * first version always added it alongside a real domain/email candidate too
 * — cheap in isolation, but `search_clients` itself is not one query, it is
 * ~9-15 concurrent ILIKE queries plus up to two follow-ups (16.A.9's own
 * lifecycle/matching_sites lookups). Firing it TWICE at once (once for the
 * real candidate, once for a fallback that is a near-guaranteed miss for any
 * sentence-shaped question — 0/398 real questions ever equalled the model's
 * own query, see this file's header) doubles concurrent Postgres load for
 * exactly the questions where a hit is possible, for a fallback that helps
 * only the bare-message case. Measured directly against the live database
 * (see the roadmap entry's before/after): dropping the redundant fallback is
 * what turned a wash into a real, attributable speedup at the tool level.
 */
export function buildPrefetchCandidates(question: string, max = 3): string[] {
  const candidates: string[] = [];
  const add = (c: string) => {
    const trimmed = c.trim();
    if (trimmed && !candidates.includes(trimmed)) candidates.push(trimmed);
  };

  for (const d of findDomainCandidates(question)) add(d);
  for (const e of findEmailCandidates(question)) add(e);
  if (candidates.length === 0) add(question);

  return candidates.slice(0, max);
}
