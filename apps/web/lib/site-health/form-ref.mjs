/**
 * WHICH FORM DID WE ACTUALLY SUBMIT?
 *
 * ── THE DEFECT THIS EXISTS TO FIX (2026-09-03) ─────────────────────────────
 *
 * A watchlist entry names a URL. `seo.verzdesign.com` carries TWO Contact
 * Form 7 forms on its homepage and THREE on /contact-us/. So "the form at
 * this URL" was never one thing, and neither check recorded which of them it
 * picked. The night browser mode was switched on for one form, the two
 * methods disagreed on the same URL — POST said the site sent the enquiry,
 * the browser said no send was observed — and the disagreement was
 * UNINTERPRETABLE, because they may simply have filled different forms.
 *
 * Two facts make a disagreement mean something, and neither was recorded:
 * WHICH form was submitted, and HOW MANY were on the page to choose from.
 *
 * ── AND WHY THE HEURISTIC LIVES HERE NOW ───────────────────────────────────
 *
 * "Which form is the contact form" was written twice — once in
 * full-check.mjs's parseForm(), once in browser-check.mjs — and the second
 * copy shipped WITHOUT the fix the first one had already received (the first
 * form on a page is usually the search box). browser-check.mjs carries a
 * comment telling the next person to change both. A comment is not a
 * mechanism. This module is.
 *
 * Both callers now select through pickForm(), so the two methods cannot drift
 * apart again — which is the actual precondition for comparing their verdicts.
 */

/**
 * The form builders these sites actually run. Deliberately the same list both
 * paths used, unchanged: this move is about WHERE it lives, not about
 * quietly altering which form gets chosen tonight.
 */
export const FORM_MARKERS = /_wpcf7|wpforms|gform_|elementor-form|nf-form/i;

/**
 * A stable, human-recognisable name for one form, from its own markup.
 *
 * Ordered by how much a value survives the site being edited. A CF7 form's
 * `_wpcf7` hidden field is the form's POST ID — it survives re-theming, page
 * moves and being placed on a second page, which is exactly what a person
 * means by "the enquiry form". A DOM id is next. The action path is a weak
 * fallback and marked as such, because most WordPress forms post to
 * themselves and would all collapse to the same ref.
 *
 * Returns null rather than guessing when nothing identifies the form; the
 * caller then falls back to position, which is honest about being positional.
 */
export function formRef(html) {
  if (typeof html !== "string" || !html) return null;

  const cf7 = html.match(/name\s*=\s*["']_wpcf7["'][^>]*\bvalue\s*=\s*["'](\d+)["']/i)
    || html.match(/\bvalue\s*=\s*["'](\d+)["'][^>]*name\s*=\s*["']_wpcf7["']/i);
  if (cf7) return { ref: `cf7:${cf7[1]}`, source: "the Contact Form 7 form id" };

  const gf = html.match(/name\s*=\s*["']gform_submit["'][^>]*\bvalue\s*=\s*["'](\d+)["']/i);
  if (gf) return { ref: `gform:${gf[1]}`, source: "the Gravity Forms form id" };

  const wpf = html.match(/name\s*=\s*["']wpforms\[id\]["'][^>]*\bvalue\s*=\s*["'](\d+)["']/i);
  if (wpf) return { ref: `wpforms:${wpf[1]}`, source: "the WPForms form id" };

  // A DOM id, but only the form tag's own — not one belonging to a field
  // inside it, which is why this reads the opening tag alone.
  const open = html.match(/<form\b[^>]*>/i)?.[0] ?? "";
  const id = open.match(/\bid\s*=\s*["']([^"']+)["']/i);
  if (id && id[1].trim()) return { ref: `id:${id[1].trim()}`, source: "the form's DOM id" };

  const action = open.match(/\baction\s*=\s*["']([^"']*)["']/i);
  if (action && action[1].trim()) {
    let path = action[1].trim();
    try {
      path = new URL(path, "https://x.invalid").pathname;
    } catch {
      /* relative junk stays as written */
    }
    return { ref: `action:${path}`, source: "the form's action path (weak — most forms post to themselves)" };
  }

  return null;
}

/**
 * Compare a ref a HUMAN typed against one this module generated.
 *
 * Forgiving on purpose. Somebody reading the console sees "cf7:21580", but
 * what they read on the site itself is `wpcf7-f21580-p12-o1`, and what they
 * would naturally type is "f21580" or "21580". Rejecting those would make the
 * feature feel broken for the one person it exists to serve, so all four
 * spellings match the same form — while a ref naming a DIFFERENT id still
 * does not match, which is the only thing this must get right.
 */
export function refMatches(wanted, actual) {
  if (!wanted || !actual) return false;
  const norm = (s) =>
    String(s)
      .trim()
      .toLowerCase()
      .replace(/^wpcf7-/, "")
      .replace(/^(cf7|gform|wpforms|id|action)\s*[:=]\s*/, "")
      .replace(/^f(?=\d)/, "")
      .replace(/-p\d+-o\d+$/, "");
  return norm(wanted) === norm(actual);
}

/**
 * Choose the form to submit, and say why it was chosen.
 *
 * `wanted` is the optional selector on the watchlist entry. When it is set
 * and matches, that form wins and both methods are pointed at the SAME form —
 * which is the whole purpose. When it is set and matches NOTHING, this does
 * not silently fall back to the heuristic: it reports `missed`, because a
 * selector that stopped matching (the form was rebuilt, the page changed)
 * must not degrade quietly into "we checked some other form and it was fine".
 *
 * @param {string[]} blocks outerHTML of every <form> on the page, in order
 * @param {string|null} wanted a ref from the watchlist entry, or null
 * @returns {{index:number,ref:string|null,refSource:string|null,total:number,
 *            how:'selector'|'marker'|'first',missed:boolean}}
 */
export function pickForm(blocks, wanted = null) {
  const total = Array.isArray(blocks) ? blocks.length : 0;
  const at = (i) => {
    const r = formRef(blocks[i]);
    return {
      index: i,
      ref: r?.ref ?? `index:${i}`,
      refSource: r?.source ?? "position on the page — nothing in the markup identifies this form",
      total,
    };
  };
  if (!total) return { index: -1, ref: null, refSource: null, total: 0, how: "first", missed: false };

  if (wanted) {
    for (let i = 0; i < total; i++) {
      const r = formRef(blocks[i]);
      if (r && refMatches(wanted, r.ref)) return { ...at(i), how: "selector", missed: false };
    }
    // Fall through to the heuristic, but SAY the selector missed.
    const idx = blocks.findIndex((b) => FORM_MARKERS.test(b));
    return idx >= 0
      ? { ...at(idx), how: "marker", missed: true }
      : { ...at(0), how: "first", missed: true };
  }

  const idx = blocks.findIndex((b) => FORM_MARKERS.test(b));
  return idx >= 0 ? { ...at(idx), how: "marker", missed: false } : { ...at(0), how: "first", missed: false };
}

/**
 * PUT THE REFERENCE WHERE A MAIL TEMPLATE CANNOT DROP IT.
 *
 * ── WHAT THE FIRST LIVE RUN MEASURED (2026-09-05) ──────────────────────────
 *
 * Every test submission printed `Check ref: <8 hex>` into the message body,
 * and the mailbox check then looked for it. It never found one. The mailbox
 * was reachable, the mail was arriving, nothing was in spam -- and after
 * decoding the delivered message every way it can be encoded, THE SUBMITTED
 * BODY WAS NOT IN IT AT ALL.
 *
 * That is not a fault in the sites. A contact form's notification is a
 * TEMPLATE the site owner writes, and a template that does not include the
 * message tag simply does not carry it. Matching on the body assumed every
 * site in the world lays its email out the way we do.
 *
 * ── SO THE REFERENCE MOVES INTO THE ADDRESS ────────────────────────────────
 *
 * `verzaiagent+a1b2c3d4@gmail.com` is delivered to `verzaiagent@gmail.com`
 * and appears in the message HEADERS -- To, or Reply-To, or both. Headers are
 * not a template: they are how the message was addressed, so they survive any
 * layout the site chose. IMAP `SEARCH TEXT` covers headers as well as body,
 * so nothing about the search has to change.
 *
 * ── AND WHY THIS IS NOT DEFAULT-ON FOR EVERY ADDRESS ───────────────────────
 *
 * Sub-addressing is valid under RFC 5233 but not universal, and an address a
 * provider rejects would turn a healthy form into a nightly failure -- the
 * expensive direction. Gmail and Google Workspace are the case that is certain
 * and the case in use here, so that is what it is enabled for. Anything else
 * keeps the plain address and the body reference, exactly as before.
 */
export function taggedAddress(email, ref) {
  if (!email || !ref) return email;
  const at = email.lastIndexOf("@");
  if (at < 1) return email;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1).toLowerCase();
  // Never double-tag: an address somebody already tagged is theirs, and
  // appending a second + would change which mailbox it reaches on providers
  // that read only the first tag.
  if (local.includes("+")) return email;
  if (!/^(gmail|googlemail)\.com$/.test(domain) && !/\.?google\.com$/.test(domain)) return email;
  return `${local}+${ref}@${email.slice(at + 1)}`;
}
