/**
 * The words the console uses for each finding, shared by the server-rendered
 * history page and the browser-side findings table.
 *
 * DO NOT ADD "use client" HERE, and do not move this back into a file that has
 * it: the server cannot read a value out of a client file, and the history page
 * then fails for every site with a finding to show. `npm run
 * check:client-imports` guards it.
 */

/**
 * EVERY FINDING THE CHECKER CAN PRODUCE, and it must stay that way.
 *
 * This map held only the four verdicts of the OLD whole-database sweep, while
 * the watchlist checker emits `no_ns`, `no_mx`, `form_broken` and
 * `cert_expiring` as well. The fallback then rendered every unrecognised
 * finding as "certificate expiring" — so a site with a broken contact form or
 * missing mail records was reported, in confident wording, as an SSL problem.
 * A list that names the wrong fault is worse than one that says nothing,
 * because somebody acts on it.
 *
 * If you add a finding to full-check.mjs, add it here.
 */
export const LABELS: Record<string, { text: string; tone: "danger" | "warning" }> = {
  // Current checker
  no_ns: { text: "domain does not resolve", tone: "danger" },
  down_but_active: { text: "no response (may be blocking us)", tone: "warning" },
  cert_expired: { text: "certificate expired", tone: "danger" },
  cert_expiring: { text: "certificate expiring", tone: "warning" },
  no_mx: { text: "no mail records", tone: "danger" },
  form_broken: { text: "contact form failing", tone: "danger" },
  // WARNING, not danger, and worded as a statement about US rather than the
  // site. The page answered 200 and carried no form markup at all, which on
  // the one night it happened meant a stripped or throttled response rather
  // than two clients losing their forms in the same hour.
  form_not_seen: { text: "form not visible to us tonight", tone: "warning" },
  // Not a fault, and worded so nobody reads it as one. The form is built by
  // JavaScript when a visitor clicks something, so reading the page cannot
  // reach it. Shown rather than swallowed: a site whose enquiry form was
  // never tested must not render identically to one that passed.
  form_after_click: { text: "form opens on click — not tested", tone: "warning" },
  // Kept so rows from the old sweep still read correctly
  no_dns_but_active: { text: "domain does not resolve", tone: "danger" },
  live_but_expired: { text: "live, recorded expired", tone: "warning" },
};
