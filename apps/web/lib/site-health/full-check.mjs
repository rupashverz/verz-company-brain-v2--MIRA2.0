/**
 * The full health check for one site — DNS, HTTP, TLS, mail, forms.
 *
 * ONE IMPLEMENTATION, TWO CALLERS: the nightly watchlist run
 * (`scripts/check-watchlist.mjs`) and the "check this URL now" box in the
 * console. Two copies would mean the manual check saying a site is fine while
 * the nightly one flags it, and no way to tell which was lying. That is this
 * repo's most expensive recurring failure — one implementation of "what date
 * is correct", one of "does this client exist", and now one of "is this site
 * healthy".
 *
 * PLAIN .mjs WITH NO PATH ALIASES, deliberately, so raw Node can load it for
 * the script AND Next can import it for the route. Same reason
 * `lib/brain/eval-suite.ts` stays alias-free.
 *
 * EVERY LAYER IS INDEPENDENT AND EVERY LAYER CAN BE "NOT CHECKED". A missing MX
 * is an email outage; an expiring certificate is a renewal; a broken contact
 * form is an enquiry nobody will ever hear about. They fail separately, for
 * different people, so they are reported separately — and `null` means the
 * check did not run, which must never read as "fine". An erroring check that
 * looks like a passing one is the single failure mode this file is written to
 * avoid.
 *
 * NOTHING HERE SUBMITS A FORM. Detection only: the page loads and it contains a
 * form. Actually POSTing to a client's contact form would send a real message
 * to a real inbox on every run — a nightly job spamming clients is a worse
 * outcome than not knowing whether the handler works, and it is not a decision
 * this file should take on its own. Flagged for Rupash rather than assumed
 * either way.
 */

import { connect as tlsConnect } from "node:tls";
import { resolve4, resolveNs, resolveMx } from "node:dns/promises";

const TIMEOUT_MS = 8000;

/** Strip a URL down to a hostname, the same shape canonical_domain() produces. */
export function hostOf(raw) {
  if (!raw) return null;
  let s = String(raw).trim().toLowerCase();
  s = s.replace(/^https?:\/\//, "").replace(/^www\./, "");
  s = s.replace(/[/?#,&\s].*$/s, "");
  return s || null;
}

async function withTimeout(promise, ms = TIMEOUT_MS) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** The certificate as the server presents it. Null when nothing answered. */
export async function certificateOf(host) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => {
      if (!settled) {
        settled = true;
        resolve(v);
      }
    };
    const socket = tlsConnect(
      // `rejectUnauthorized: false` on purpose: an EXPIRED certificate is
      // exactly what this is looking for, and refusing the handshake would
      // throw away the only evidence.
      { host, port: 443, servername: host, rejectUnauthorized: false, timeout: TIMEOUT_MS },
      () => {
        const cert = socket.getPeerCertificate();
        socket.destroy();
        done(cert && cert.valid_to ? cert : null);
      }
    );
    socket.on("error", () => {
      socket.destroy();
      done(null);
    });
    socket.on("timeout", () => {
      socket.destroy();
      done(null);
    });
  });
}

async function httpProbe(url) {
  try {
    const res = await withTimeout(
      fetch(url, {
        redirect: "follow",
        // A site that answers a browser and refuses a bare fetch is common
        // enough that not sending a user agent produces false outages.
        headers: { "user-agent": "VerzCompanyBrain-HealthCheck/1.0 (+admin console)" },
      })
    );
    return { ok: true, status: res.status, url: res.url };
  } catch (err) {
    return { ok: false, status: null, error: String(err?.message ?? err) };
  }
}

/**
 * Does this page load, and does it contain a form?
 *
 * Two separate facts, and the distinction is the whole point: a page that 404s
 * and a page that loads with the form missing are different failures with
 * different causes — a moved URL against a broken template or a plugin that
 * stopped rendering. Reporting both as "form broken" would send somebody
 * looking in the wrong place.
 */
export async function checkForm(url) {
  const probe = await httpProbe(url);
  if (!probe.ok || probe.status === null) {
    return { url, loaded: false, hasForm: null, status: null, error: probe.error ?? "no response" };
  }
  if (probe.status >= 400) {
    return { url, loaded: false, hasForm: null, status: probe.status, error: `HTTP ${probe.status}` };
  }
  try {
    const res = await withTimeout(
      fetch(url, { headers: { "user-agent": "VerzCompanyBrain-HealthCheck/1.0" } })
    );
    const html = await withTimeout(res.text());
    // Deliberately crude, and honest about it: a <form> tag, or one of the
    // form builders these sites actually use. A real DOM parse would be more
    // precise and would still not tell us the handler works — only a
    // submission does that, and this does not submit.
    const hasForm =
      /<form[\s>]/i.test(html) ||
      /wpcf7|gform_wrapper|elementor-form|ninja-forms|wpforms|hs-form/i.test(html);
    return { url, loaded: true, hasForm, status: probe.status, error: hasForm ? null : "no form element found on the page" };
  } catch (err) {
    return { url, loaded: true, hasForm: null, status: probe.status, error: String(err?.message ?? err) };
  }
}

/**
 * Run every layer against one domain.
 *
 * Order matters for cost, not just tidiness: NS and A are answered in
 * milliseconds and settle whether anything else is worth attempting. The old
 * sweep learned this the expensive way — 391 domains with no A record were
 * each costing three HTTP attempts and a TLS handshake, waiting out a
 * six-second timeout against a host that cannot exist, which is most of why
 * the first nightly run took forty minutes and was killed by its own timeout.
 *
 * Typed with JSDoc rather than left bare: this file is plain .mjs so raw Node
 * can load it, and without the annotation TypeScript infers `never[]` from the
 * empty default and refuses every real caller.
 *
 * @param {string} domain
 * @param {{ forms?: Array<string | { url?: string, label?: string | null }> }} [options]
 */
export async function fullCheck(domain, { forms = [] } = {}) {
  const host = hostOf(domain);

  // ONE SHAPE FROM EVERY PATH. The invalid-domain exit used to return a
  // four-field object, so a caller reading `result.reachable` on it got
  // undefined — which reads as "not checked" when the truth is "not a site".
  // Built once and returned early instead.
  const result = {
    domain: host ?? String(domain ?? ""),
    checked_at: new Date().toISOString(),
    ns_ok: null,
    ns_records: null,
    a_ok: null,
    a_records: null,
    mx_ok: null,
    mx_records: null,
    reachable: null,
    http_status: null,
    cert_valid_to: null,
    cert_days_remaining: null,
    cert_issuer: null,
    forms_ok: null,
    form_results: null,
    check_error: null,
    finding: "ok",
  };

  if (!host) {
    result.check_error = "not a domain";
    result.finding = "no_ns";
    result.ns_ok = false;
    result.reachable = false;
    return result;
  }

  // ---- Delegation -------------------------------------------------------
  try {
    const ns = await withTimeout(resolveNs(host));
    result.ns_records = ns;
    result.ns_ok = ns.length > 0;
  } catch {
    // NXDOMAIN and "no nameservers" are the same answer to the question being
    // asked: nobody is authoritative for this name.
    result.ns_ok = false;
    result.ns_records = [];
  }

  // ---- Address ----------------------------------------------------------
  try {
    const a = await withTimeout(resolve4(host));
    result.a_records = a;
    result.a_ok = a.length > 0;
  } catch {
    result.a_ok = false;
    result.a_records = [];
  }

  // ---- Mail -------------------------------------------------------------
  //
  // Its own layer because it is the one nothing else would ever notice. A site
  // can be up, certificate valid, forms rendering, and the client silently not
  // receiving a single email — and the form check above cannot see it, because
  // a form that renders and a form whose message arrives are different claims.
  try {
    const mx = await withTimeout(resolveMx(host));
    result.mx_records = mx.map((m) => `${m.priority} ${m.exchange}`);
    result.mx_ok = mx.length > 0;
  } catch {
    result.mx_ok = false;
    result.mx_records = [];
  }

  // Nothing resolves: everything below would be a timeout against a host that
  // cannot exist. Stop here and say so.
  if (!result.a_ok && !result.ns_ok) {
    result.finding = "no_ns";
    result.reachable = false;
    return result;
  }

  // ---- The site itself ---------------------------------------------------
  if (result.a_ok) {
    let probe = await httpProbe(`https://${host}`);
    if (!probe.ok) probe = await httpProbe(`http://${host}`);
    if (!probe.ok) probe = await httpProbe(`https://www.${host}`);
    result.reachable = probe.ok && probe.status !== null;
    result.http_status = probe.status;
    if (!result.reachable) result.check_error = probe.error ?? null;

    // ---- Certificate ------------------------------------------------------
    const cert = await certificateOf(host);
    if (cert?.valid_to) {
      const validTo = new Date(cert.valid_to);
      result.cert_valid_to = validTo.toISOString().slice(0, 10);
      result.cert_days_remaining = Math.floor((validTo.getTime() - Date.now()) / 86_400_000);
      result.cert_issuer = cert.issuer?.O ?? cert.issuer?.CN ?? null;
    }
  } else {
    result.reachable = false;
  }

  // ---- Forms -------------------------------------------------------------
  if (forms.length > 0) {
    const checked = [];
    for (const f of forms) {
      const url = typeof f === "string" ? f : f?.url;
      if (!url) continue;
      const r = await checkForm(url);
      checked.push({ ...r, label: typeof f === "object" ? f?.label ?? null : null });
    }
    result.form_results = checked;
    // "Not checked" stays null. False only when something was actually tried
    // and failed.
    result.forms_ok = checked.length ? checked.every((r) => r.loaded && r.hasForm) : null;
  }

  // ---- The headline ------------------------------------------------------
  //
  // ONE verdict for the list, chosen most-serious-first, with the detail in
  // the columns above. A domain that does not resolve is not "certificate
  // expiring" even if it is also that.
  if (!result.ns_ok) result.finding = "no_ns";
  else if (!result.reachable) result.finding = "down_but_active";
  else if (result.cert_days_remaining != null && result.cert_days_remaining < 0) result.finding = "cert_expired";
  else if (result.mx_ok === false) result.finding = "no_mx";
  else if (result.forms_ok === false) result.finding = "form_broken";
  else if (result.cert_days_remaining != null && result.cert_days_remaining <= 21) result.finding = "cert_expiring";
  else result.finding = "ok";

  return result;
}
