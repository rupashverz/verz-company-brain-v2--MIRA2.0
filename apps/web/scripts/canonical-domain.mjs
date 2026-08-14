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
