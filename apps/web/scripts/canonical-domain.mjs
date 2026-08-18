/**
 * Canonical domain normalization — the JS twin of the `websites.domain`
 * generated column (supabase/migrations/0011_websites_domain_validity.sql).
 *
 * THESE TWO MUST STAY IN EXACT AGREEMENT. The sync scripts build their
 * "does this website already exist" lookup key with this function and
 * compare it against the value Postgres computed. If the two normalize the
 * same input differently by even one character, the sync fails to find an
 * existing row and creates a duplicate client instead — silently, and only
 * on the subset of rows where they disagree.
 *
 * That is not hypothetical: an earlier version of this used `new URL()`,
 * which handles the malformed values in Laravel's real `project_url` data
 * differently from the SQL expression (URL() strips embedded newlines and
 * concatenates, the SQL cuts at the first one). A supposedly idempotent
 * re-run created 6 clients and 16 websites because of it.
 *
 * Laravel's project_url is frequently not a single URL at all. Real values
 * include several URLs in one field split by newlines, commas, spaces or
 * "&", and plain free text ("Mobile App", "All Multi9 projects",
 * "Released Live app in App Store"). Free text is why the validity check at
 * the end matters: without it "Released Live app in App Store" normalizes
 * to "released", which then behaves as a shared domain and false-matches
 * every unrelated client whose project_url also starts with that word.
 */

const MARKDOWN_LINK = /\[([^\]]*)\]\([^)]*\)/g;
// A domain is dot-separated alphanumeric/hyphen labels, each starting and
// ending alphanumeric. Requires at least one dot, which is what rejects the
// free-text values ("mobile", "released", "four", "https").
const LOOKS_LIKE_DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/**
 * Returns the canonical bare hostname, or null if the input doesn't contain
 * a usable domain. Never throws.
 */
export function canonicalDomain(raw) {
  if (raw == null) return null;
  let s = String(raw).replace(MARKDOWN_LINK, "$1").trim().toLowerCase();
  if (!s) return null;
  s = s.replace(/^https?:\/\//, "");
  s = s.replace(/^www\./, "");
  // Cut at the first character that can't be part of a hostname. Covers
  // path/query/fragment and every multi-value separator seen in real data.
  s = s.replace(/[/?#,&\s].*$/s, "");
  return LOOKS_LIKE_DOMAIN.test(s) ? s : null;
}

/**
 * Does this canonical domain end in a real public suffix?
 *
 * **NOT part of the SQL twin above, deliberately.** `canonicalDomain` must stay
 * byte-identical to `canonical_domain()` in Postgres (0011) or the sync creates
 * duplicate websites; `check-domain-parity.mjs` proves that and this function is
 * outside its scope. Nothing here changes what `canonicalDomain` returns.
 *
 * It exists because `LOOKS_LIKE_DOMAIN` accepts any dot-separated alphanumeric
 * labels, which is correct for a URL field but dangerous when applied to FREE
 * TEXT. Real company names in the Lark descriptions tokenise into things that
 * pass it and are not domains at all:
 *
 *   "Y.H.H Marine Engineering Pte Ltd"   -> y.h.h
 *   "S.K OVERSEAS PTE LTD"               -> s.k
 *   "STRAT.O.SPHERE CONSULTING PTE LTD"  -> strat.o.sphere
 *   "PACCOM.PTE.LTD"                     -> paccom.pte.ltd
 *
 * Creating websites from those is the same defect as "Released Live app in App
 * Store" reducing to `released` and then false-matching every client whose
 * project_url began with that word. Measured on the real data: this guard
 * rejects 11 such values and keeps all 123 genuine domains.
 *
 * An allowlist rather than a pattern, and knowingly incomplete: an unlisted
 * suffix means a domain is skipped and stays visible as missing, where a wrong
 * one means a junk website that behaves as a shared domain. Add suffixes as
 * real ones appear.
 */
const KNOWN_SUFFIX =
  /\.(com|net|org|biz|info|io|co|ai|asia|sg|my|hk|cn|jp|tw|kr|id|th|ph|vn|au|nz|uk|us|eu|in|tv|me|cc|shop|online|store|site|app|dev|tech|agency|company|solutions|group|edu|gov|estate)(\.[a-z]{2,3})?$/;

export function hasKnownSuffix(domain) {
  return domain != null && KNOWN_SUFFIX.test(String(domain));
}
