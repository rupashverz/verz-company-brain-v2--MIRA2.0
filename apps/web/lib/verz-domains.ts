/**
 * Verz's OWN domains, which must never identify a client.
 *
 * Rupash, 2026-08-19: searching `verzdesign.com` returned 14 clients, of which
 * 10 have nothing to do with Verz Design — Yeo Law, Gotafflair, AUDIOSG,
 * shopindot, Elly Noor, rhonda, Veezco, bluecheese, Yeo & Associates,
 * uat.mountfaberleisure.com.
 *
 * Every one is explained the same way: a VERZ STAFF MEMBER is recorded as the
 * contact on that client. `hou@verzdesign.com` (sales) is a contact on six
 * different clients, `henry@` on four, `jen@` on two. The search matches a bare
 * domain against contacts' mail domain — deliberately, because that is how
 * somebody finds Sree Narayana Mission by typing `snm.org.sg` — and Verz's own
 * address is the one domain where that inference is always wrong.
 *
 * THIS IS THE SAME RULE THE FRESHDESK SYNC ALREADY HAS. `INFRA_DOMAINS` there
 * excludes Verz's monitoring service, hosting panel and registrar, because they
 * appear as the REQUESTER on notification tickets and are never the client.
 * Same shape: an address that appears across many clients identifies US, not
 * them. It had not been applied to search.
 *
 * AN ALLOWLIST OF OUR OWN DOMAINS, not a denylist of suspicious ones. The list
 * only ever grows when Verz acquires a domain, and being wrong in the other
 * direction — omitting one — costs a noisy search rather than a wrong client.
 *
 * NOTE what this does NOT do: `verzdesign.com` is still a WEBSITE under VERZ
 * DESIGN PTE LTD, so searching it still finds Verz's own record through the
 * website path. Only the contact-mail-domain inference is suppressed.
 */
export const VERZ_OWN_DOMAINS = new Set([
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
]);

/**
 * Is this a domain of Verz's own, including a subdomain of one?
 * `sg5.verzdesign.com` and `demo.verzdesign.com` are Verz infrastructure too.
 */
export function isVerzOwnDomain(domain: string | null | undefined): boolean {
  const d = String(domain ?? "").trim().toLowerCase().replace(/^@/, "");
  if (!d) return false;
  if (VERZ_OWN_DOMAINS.has(d)) return true;
  return [...VERZ_OWN_DOMAINS].some((own) => d.endsWith(`.${own}`));
}
