/**
 * Verz's own domains — the .mjs twin of lib/verz-domains.ts, for the sync
 * scripts, which are raw Node and cannot import a path-aliased .ts module.
 *
 * TWO COPIES OF A LIST IS A DRIFT RISK AND IS ACKNOWLEDGED AS ONE. It is the
 * same trade the repo already made for canonical-domain (JS twin of the SQL
 * function) and for the Freshdesk resolution logic duplicated between the .mjs
 * script and the TS route: no clean import crosses that boundary. There are now
 * THREE statements of this list — here, lib/verz-domains.ts, and
 * is_verz_staff_email() in migration 0074 — and the database one is the
 * backstop that makes a drift in either JS copy harmless: the generated column
 * is computed by Postgres, so a domain missing from a script means a contact
 * written with the wrong role, not a contact that escapes the flag.
 *
 * Change one, change all three.
 */
export const VERZ_OWN_DOMAINS = [
  "verzdesign.com",
  "verzdesign.co",
  "verzconsulting.com",
  "verzdigital.com",
  "verzdigital.com.my",
  "verzdigital.com.ph",
  "verz1.com",
  "verzlab.com",
  "verzshop.com",
  "verztest.com",
];

export function isVerzOwnDomain(domain) {
  const d = String(domain ?? "").trim().toLowerCase().replace(/^@/, "");
  if (!d) return false;
  return VERZ_OWN_DOMAINS.includes(d) || VERZ_OWN_DOMAINS.some((own) => d.endsWith(`.${own}`));
}
