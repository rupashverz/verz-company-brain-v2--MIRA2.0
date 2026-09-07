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
 * IT CAN SUBMIT A FORM, AND ONLY WHEN TWO SWITCHES AGREE. Rupash asked for the
 * submission itself to be tested rather than only the rendering: a form that
 * looks perfect and silently drops every enquiry is the failure that costs
 * money, and rendering cannot see it. So submitForm() fills the form and posts
 * it — but only when the master setting is on AND that specific form is marked
 * for it. A nightly job posting to every client contact form is not something
 * one flag should be able to start.
 *
 * WHAT "WORKING" MEANS HERE, AND WHAT IT DOES NOT. This proves the site's own
 * handler ACCEPTED the submission — Contact Form 7 answering mail_sent, or a
 * 2xx without an error marker. It does NOT prove the email arrived: that means
 * reading the destination mailbox, and this system has no mail access at all
 * (R26 — Lark is the only channel). A handler that accepts and then fails to
 * deliver still passes here. Real, smaller than the gap it replaces, and said
 * out loud rather than implied by a green tick.
 *
 * A CAPTCHA IS NOT A FAILURE. Plenty of these forms sit behind reCAPTCHA or
 * Turnstile and cannot be submitted by anything automated. Reporting that as
 * "submission broken" would be a false alarm on every run forever, so it is
 * its own state: checked, and not submittable.
 */

import { connect as tlsConnect } from "node:tls";
import { resolve4, resolveNs, resolveMx } from "node:dns/promises";
import { randomUUID } from "node:crypto";
import { pickForm, taggedAddress } from "./form-ref.mjs";

const TIMEOUT_MS = 8000;
const UA = "VerzCompanyBrain-HealthCheck/1.0 (+admin console)";

/**
 * The identity of a watched SITE, which is not always a bare domain.
 *
 * A WordPress install frequently lives in a subdirectory —
 * `wp.verzinc.com/live_beacons` — and a host like that usually carries several
 * of them. `hostOf()` reduces every one of those to `wp.verzinc.com`, which is
 * correct for DNS and wrong for everything else: the watchlist is keyed on
 * this value, so two installs on one host would have collapsed into a single
 * row overwriting each other, the HTTP check would have tested the parent
 * directory instead of the site, and the plugin's REST endpoint would have
 * been looked for at the origin where it does not exist.
 *
 * So a site key keeps the path and `hostOf()` keeps its old job. Both are
 * needed and they answer different questions:
 *
 *   hostOf('wp.verzinc.com/live_beacons')     -> 'wp.verzinc.com'      (DNS, MX, TLS)
 *   siteKeyOf('wp.verzinc.com/live_beacons/') -> 'wp.verzinc.com/live_beacons'
 *
 * Normalised so the same site typed three ways is one row: scheme dropped,
 * `www.` dropped, host lowercased, query and fragment discarded, trailing
 * slash removed. Path CASE IS PRESERVED — a URL path is case-sensitive on
 * most servers, and lowercasing it would produce a 404 on exactly the kind of
 * mixed-case directory people actually create.
 */
export function siteKeyOf(raw) {
  if (!raw) return null;
  let s = String(raw).trim();
  s = s.replace(/^https?:\/\//i, "").replace(/^www\./i, "");
  s = s.replace(/[?#].*$/s, "");
  s = s.replace(/\/+$/, "");
  if (!s) return null;
  const slash = s.indexOf("/");
  if (slash === -1) return s.toLowerCase();
  const host = s.slice(0, slash).toLowerCase();
  const path = s.slice(slash);
  if (!host) return null;
  return path === "/" ? host : host + path;
}

/** The address to actually fetch for a site key. */
export function urlOf(siteKey) {
  return "https://" + String(siteKey).replace(/^https?:\/\//i, "");
}

/**
 * Would anyone expect this site to receive email at its own domain?
 *
 * A missing MX on a client's real domain means their enquiries are bouncing —
 * worth waking somebody for. A missing MX on `wp.verzinc.com/live_beacons` is
 * simply what a staging host looks like, and reporting it nightly is how a
 * findings list becomes noise nobody opens.
 *
 * DELIBERATELY A SHORT LIST RATHER THAN A PUBLIC SUFFIX LIST. Getting this
 * exactly right needs the PSL and a dependency to keep it current; getting it
 * usefully right needs to know that `carecorner.org.sg` is an apex and
 * `wp.verzinc.com` is not. The multi-part suffixes below cover the endings
 * Verz's clients actually use. An unrecognised shape is treated as an apex —
 * failing toward reporting, because a missed real outage costs more than one
 * checkable false alarm.
 */
const MULTI_PART_SUFFIXES = [
  "com.sg", "org.sg", "net.sg", "edu.sg", "gov.sg", "per.sg",
  "com.au", "net.au", "org.au",
  "co.uk", "org.uk", "me.uk",
  "com.my", "com.hk", "com.cn", "co.jp", "co.id", "co.th", "com.ph", "com.tw",
];

export function expectsMail(siteKey) {
  // A subdirectory install is never itself a mail domain.
  if (!siteKey || String(siteKey).includes("/")) return false;
  const host = hostOf(siteKey);
  if (!host) return false;
  const labels = host.split(".");
  const suffix2 = labels.slice(-2).join(".");
  const expected = MULTI_PART_SUFFIXES.includes(suffix2) ? 3 : 2;
  return labels.length <= expected;
}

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
        headers: { "user-agent": UA },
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
      fetch(url, { headers: { "user-agent": UA } })
    );
    const html = await withTimeout(res.text());
    // Deliberately crude, and honest about it: a <form> tag, or one of the
    // form builders these sites actually use. A real DOM parse would be more
    // precise and would still not tell us the handler works — only a
    // submission does that, and this does not submit.
    const hasForm =
      /<form[\s>]/i.test(html) ||
      /wpcf7|gform_wrapper|elementor-form|ninja-forms|wpforms|hs-form/i.test(html);
    // ── "NO FORM" IS TWO ANSWERS AND ONLY ONE OF THEM IS THE SITE'S FAULT ──
    //
    // On the night of 2026-09-06 all three watched forms across TWO
    // UNRELATED SITES reported `no form element found on the page`, with
    // HTTP 200, and both sites were flagged form_broken in Lark. Fetched
    // again by hand the next morning, with this checker's own user agent,
    // every form was present: 2 on the homepage, 3 on each contact page.
    //
    // Two unrelated sites do not lose their forms on the same night and get
    // them back by morning. What changed was the RESPONSE SERVED TO THE
    // RUNNER -- a WAF, a rate limiter or a cache handing back a stripped
    // page with a 200 on it, most likely provoked by this checker's own
    // testing volume that afternoon.
    //
    // A full page that genuinely lost its form and a 4 KB block page are
    // opposite problems: one is a client emergency, the other is us being
    // throttled. Reporting them identically is what put two false alarms in
    // front of Rupash, and a form check that cries wolf stops being read.
    //
    // The page is not re-fetched to learn this -- the bytes are already in
    // hand. A real WordPress page runs to tens of kilobytes; anything under
    // 8 KB with no form in it is not a page that lost its form.
    const bytes = html.length;
    // WHAT WAS SERVED, in three public attributes of the page. Enough to
    // recognise an interstitial and not enough to be a data leak: a title,
    // an h1, and whether the markup looks like WordPress at all. A real page
    // on any of these sites carries wp-content in dozens of places.
    const titleOf = (h) => (h.match(/<title[^>]*>([^<]{0,120})/i) || [])[1]?.trim() ?? null;
    const h1Of = (h) => (h.match(/<h1[^>]*>([\s\S]{0,120}?)<\/h1>/i) || [])[1]?.replace(/<[^>]*>/g, "").trim() ?? null;
    const pageTitle = titleOf(html);
    const pageH1 = h1Of(html);
    const looksWordPress = /wp-content|wp-includes|wp-json/i.test(html);
    // MEASURED, not guessed. The interstitial the runner was served came to
    // 12,046 / 12,036 / 11,874 bytes on three different pages of two
    // unrelated sites. The real pages, fetched minutes later once the
    // throttling lifted, are 293,896 / 282,279 / 88,793. There is an order
    // of magnitude of empty space between those two clusters, and 25 KB
    // sits in the middle of it -- the first threshold was 8 KB, chosen
    // before any of this had been measured, and it let all three through.
    //
    // THE WORDPRESS TEST WAS REMOVED ON 2026-09-07, THE DAY AFTER IT WAS
    // ADDED. It read: a real page on these sites carries wp-content in dozens
    // of places, so a page without it is not that site's page. That is true
    // of the sites it was written against and false in general -- a client
    // site on any other platform trips it. `8nalytics.com`, 169 KB and
    // perfectly healthy, came back as "probably a block or cached page".
    //
    // It went in as the stronger half of this test on the strength of an
    // argument rather than a measurement, next to a threshold that HAD been
    // measured. The size test came from the real numbers and stays; this one
    // never had any and goes. `looksWordPress` is still recorded, because
    // knowing what was served is worth having -- it is just not a verdict.
    const looksBlocked =
      !hasForm &&
      (bytes < 25_000 ||
        /captcha|are you a robot|access denied|forbidden|rate limit|too many requests|cloudflare|ddos|security check|checking your browser|request blocked|unusual traffic/i.test(
          html.slice(0, 4000)
        ));
    return {
      url,
      loaded: true,
      hasForm,
      status: probe.status,
      bytes,
      pageTitle,
      pageH1,
      looksWordPress,
      // Not a form verdict. A page we were not properly served cannot say
      // anything about the form on it, in either direction.
      blocked: looksBlocked,
      error: hasForm
        ? null
        : looksBlocked
          ? `the page answered 200 with only ${bytes} bytes and no form markup - we were probably served a block, challenge or cached page rather than the real one`
          : "no form element found on the page",
    };
  } catch (err) {
    return { url, loaded: true, hasForm: null, status: probe.status, error: String(err?.message ?? err) };
  }
}


// ---------------------------------------------------------------------------
// Submitting
// ---------------------------------------------------------------------------

/** Pull the RIGHT <form> out of a page, with its fields. Regex, and honest about it. */
function parseForm(html, pageUrl, wantRef = null) {
  const blocks = [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/gi)].map((x) => x[0]);
  if (!blocks.length) return null;

  // THE FIRST FORM ON A PAGE IS USUALLY THE SEARCH BOX. A real contact page
  // carries three or four forms — search, a newsletter signup, the contact
  // form — and taking the first one meant submitting a search. Prefer the one
  // that is recognisably a contact form; fall back to the first only when
  // nothing identifies itself.
  // The choosing now lives in form-ref.mjs, SHARED with the browser path, and
  // it reports what it chose. The two methods disagreed on one URL and nobody
  // could tell whether they had even filled the same form; two identical
  // copies of this heuristic -- one of which had missed a fix the other got --
  // is how that happened. `wantRef` is the watchlist entry's selector when it
  // has one.
  const picked = pickForm(blocks, wantRef);
  const block = blocks[picked.index];

  const attr = (name) => {
    const re = new RegExp('<form\\b[^>]*?\\b' + name + '\\s*=\\s*["\']([^"\']*)["\']', 'i');
    const a = block.match(re);
    return a ? a[1] : null;
  };

  const fields = [];
  // Inputs, textareas and selects with their name, type and preset value.
  // HIDDEN FIELDS MATTER MOST: WordPress nonces and Contact Form 7's unit tag
  // live there, and a submission without them is rejected as spam — which
  // would look like a broken form rather than a wrong request.
  // SCANNED WITHIN THE CHOSEN FORM, not across the whole page. This used to
  // read every input on the document, so a search box's `s` and `post_type`
  // were posted alongside the contact fields.
  for (const tag of block.match(/<(input|textarea|select)\b[^>]*>/gi) || []) {
    const name = (tag.match(/\bname\s*=\s*["'][^"']+["']/i) || [null])[0];
    const nameVal = name ? name.replace(/^[^"']*["']|["']$/g, '') : null;
    if (!nameVal) continue;
    const typeM = tag.match(/\btype\s*=\s*["']([^"']+)["']/i);
    const valM = tag.match(/\bvalue\s*=\s*["']([^"']*)["']/i);
    const acceptM = tag.match(/\baccept\s*=\s*["']([^"']*)["']/i);
    fields.push({
      name: nameVal,
      type: (typeM ? typeM[1] : 'text').toLowerCase(),
      value: valM ? valM[1] : '',
      // Decides which test file to attach — a form asking for a CV should get
      // the PDF, not a 1x1 PNG it will reject on extension.
      accept: acceptM ? acceptM[1] : '',
      required: /\brequired\b/i.test(tag),
    });
  }

  // A <select> submits one of ITS OWN options. Sending free text produces
  // "Undefined value was submitted through this field" — a real CF7 rejection
  // that reads like a broken form. Options with no `value` attribute submit
  // their label, which is how most WordPress dropdowns are built.
  for (const sel of block.match(/<select\b[\s\S]*?<\/select>/gi) || []) {
    const name = (sel.match(/\bname\s*=\s*["']([^"']+)["']/i) || [])[1];
    if (!name) continue;
    const options = [];
    for (const opt of sel.matchAll(/<option\b([^>]*)>([\s\S]*?)<\/option>/gi)) {
      const valAttr = (opt[1].match(/\bvalue\s*=\s*["']([^"']*)["']/i) || [])[1];
      const label = opt[2].replace(/<[^>]*>/g, '').trim();
      options.push(valAttr !== undefined ? valAttr : label);
    }
    const field = fields.find((f) => f.name === name);
    if (field) {
      field.type = 'select';
      // Skip the placeholder — an empty value, or a first option that is
      // plainly an instruction rather than a choice.
      field.options = options.filter((o, i) => o !== '' && !(i === 0 && /please|select|choose|--/i.test(o)));
    }
  }

  let action = attr('action') || pageUrl;
  try {
    action = new URL(action, pageUrl).toString();
  } catch {
    action = pageUrl;
  }
  return {
    action,
    method: (attr('method') || 'post').toLowerCase(),
    enctype: (attr('enctype') || '').toLowerCase(),
    fields,
    // WHICH form this is, out of how many, and how it was chosen. Carried on
    // every submission result so a verdict can be COMPARED with the other
    // method's rather than merely read.
    ref: picked.ref,
    refSource: picked.refSource,
    formsOnPage: picked.total,
    chosenBy: picked.how,
    refMissed: picked.missed,
  };
}

/** reCAPTCHA, hCaptcha, Turnstile — anything that exists to stop exactly this. */
function captchaIn(html) {
  if (/g-recaptcha|grecaptcha|recaptcha/i.test(html)) return 'reCAPTCHA';
  if (/h-captcha|hcaptcha/i.test(html)) return 'hCaptcha';
  if (/cf-turnstile|turnstile/i.test(html)) return 'Turnstile';
  return null;
}

/**
 * A 1x1 PNG and a minimal one-page PDF, built in memory.
 *
 * GENERATED RATHER THAN COMMITTED as binary fixtures: a form with a required
 * file input used to be unsubmittable, so the whole check was skipped for
 * every quote/application form that asks for a document — which tends to be
 * the highest-value form on the site. Two bytes-worth of file is enough to
 * satisfy "a file was attached"; nothing here needs it to be a real document.
 */
function testFile(kind) {
  if (kind === 'pdf') {
    const pdf =
      '%PDF-1.4\n' +
      '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n' +
      '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
      '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\n' +
      'trailer<</Root 1 0 R>>\n%%EOF\n';
    return { blob: new Blob([pdf], { type: 'application/pdf' }), name: 'verz-health-check.pdf' };
  }
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  );
  return { blob: new Blob([png], { type: 'image/png' }), name: 'verz-health-check.png' };
}

/** Which of the two test files a given file input is most likely to accept. */
function fileKindFor(field) {
  const hint = ((field.accept || '') + ' ' + field.name).toLowerCase();
  if (/pdf|document|cv|resume|proposal|brief/.test(hint)) return 'pdf';
  return 'png';
}

/**
 * Fill a form with obviously-marked test values.
 *
 * Guessed from the field NAME and TYPE, because these forms have no schema
 * and never will. A field it cannot place gets the test message, which is
 * safe: the wording makes it unmistakable as an automated check rather than
 * a real enquiry.
 *
 * Returns URLSearchParams normally and FormData when the form has a file
 * input, because a multipart body is the only way to carry one — and sending
 * multipart unconditionally would change the request shape for every form
 * that does not need it.
 */
function fillFields(fields, opts) {
  const fileFields = fields.filter((f) => f.type === 'file');
  const body = fileFields.length || (opts && opts.forceMultipart) ? new FormData() : new URLSearchParams();

  for (const f of fileFields) {
    const { blob, name } = testFile(fileKindFor(f));
    body.append(f.name, blob, name);
  }

  for (const f of fields) {
    if (['submit', 'button', 'image', 'file', 'reset'].includes(f.type)) continue;
    const n = f.name.toLowerCase();

    // Preserve every hidden field EXACTLY. Nonces, form ids and unit tags
    // live here and a submission missing them is rejected.
    if (f.type === 'hidden') { body.set(f.name, f.value); continue; }

    // A dropdown takes one of its own options, never free text.
    if (f.type === 'select') {
      if (f.options && f.options.length) body.set(f.name, f.options[0]);
      continue;
    }
    if (f.type === 'checkbox' || f.type === 'radio') {
      // Consent boxes are usually required, and an unticked one is the most
      // common reason a genuine submission is refused. `acceptance` is in the
      // list because that is what Contact Form 7 names them — and CF7 enforces
      // them in its own config rather than with an HTML `required` attribute,
      // so the attribute check alone never ticked them.
      if (f.required || /consent|agree|privacy|terms|policy|acceptance/.test(n)) body.set(f.name, f.value || '1');
      continue;
    }
    if (f.type === 'email' || /e-?mail/.test(n)) { body.set(f.name, opts.email); continue; }
    // `number` is included deliberately: a field called `your-number` is a
    // phone box on most of these forms, and filling it with a paragraph of
    // message text is what makes an otherwise-healthy form reject us.
    if (f.type === 'tel' || f.type === 'number' || /phone|mobile|contact-?number|number/.test(n)) {
      body.set(f.name, '+6580000000');
      continue;
    }
    if (/company|organisation|organization/.test(n)) { body.set(f.name, 'Verz Design (automated check)'); continue; }
    if (/name/.test(n)) { body.set(f.name, opts.name); continue; }
    if (/subject|title/.test(n)) { body.set(f.name, 'Automated health check - please ignore'); continue; }
    body.set(f.name, opts.message);
  }
  return body;
}

/**
 * Ask the site what it actually DID with the submission.
 *
 * THIS IS WHAT MAKES A VERDICT CONFIDENT FOR EVERY PLATFORM, not just for
 * Contact Form 7. Reading "thank you" out of returned HTML is a guess, and it
 * is wrong in both directions: a theme that prints a thank-you block
 * unconditionally passes a dead form, and a site that answers with a bare
 * redirect fails a working one. The only fact worth having is whether the site
 * tried to send the mail, and that is a question the site can answer about
 * itself.
 *
 * Two contracts, tried in order, because the site-side is not always ours to
 * change in the same way:
 *
 *   1. A RESPONSE HEADER, `x-verz-health-result: accepted|failed`. Three lines
 *      for a hand-written PHP or Laravel form, and it needs no storage.
 *   2. A RUN TOKEN read back from the WordPress plugin, which records what
 *      wp_mail() was asked to do. Used because a full-page POST has usually
 *      begun output before mail is sent, so the header cannot be added
 *      reliably there.
 *
 * Silence is not failure and is not success: it returns null, and the caller
 * falls back to the wording guess it would have made anyway.
 */
async function confirmMailOutcome(pageUrl, secret, runToken, responseHeaders, wpRoot) {
  // 1. The header contract — any platform, no storage, no second request.
  const header = responseHeaders && responseHeaders.get && responseHeaders.get("x-verz-health-result");
  if (header) {
    const ok = /^accepted|sent|ok$/i.test(header.trim());
    return {
      source: "response header",
      accepted: ok,
      detail: `the site reported "${header.trim()}"`,
    };
  }

  if (!secret || !runToken) return null;

  // 2. The WordPress plugin's own record of the run.
  try {
    // THE INSTALL ROOT, NOT THE PAGE'S ORIGIN. A site at
    // `wp.verzinc.com/live_beacons` serves wp-json under that directory, and
    // the root cannot be inferred from a form's URL — `/live_beacons/contact/`
    // gives no way to tell which segment is the install. So the caller passes
    // it down from the watchlist entry, which is the one place that knows.
    const origin = wpRoot || new URL(pageUrl).origin;
    const res = await withTimeout(
      fetch(`${origin}/wp-json/verz-health/v1/result?run=${encodeURIComponent(runToken)}`, {
        headers: { "user-agent": UA, "x-verz-health-check": secret },
      }),
      10000
    );
    if (!res.ok) return null;
    const json = await res.json().catch(() => null);
    const r = json && json.result;
    if (!r) {
      // The plugin is installed and answered, and saw no send on ANY of its
      // four watch points. That is the most valuable finding this feature
      // produces — a form that accepted the request and quietly sent nothing —
      // so the paths that were watched are named rather than left implied.
      // A site sending by some fifth route would land here too, and naming
      // them is what lets a human tell those two apart.
      return {
        source: "site plugin",
        accepted: false,
        detail:
          "the site accepted the submission, but no email send was observed on any monitored path (wp_mail, PHPMailer/SMTP, the form plugin's own hooks, or a known email API)",
      };
    }
    if (r.mail_ok === false) {
      return {
        source: "site plugin",
        accepted: false,
        detail: `the site tried to send the email and failed: ${r.mail_error || "no reason given"}`,
      };
    }
    if (r.mail_attempted) {
      // `mail_ok` only exists on WordPress 5.9+, and an email plugin that
      // REPLACES the pluggable wp_mail() need not fire it at all — so its
      // absence is not a failure. Observed-and-not-reported-failed is the pass.
      const via = Array.isArray(r.observed_by) && r.observed_by.length ? r.observed_by.join(", ") : null;
      return {
        source: via ? `site plugin (${via})` : "site plugin",
        accepted: true,
        detail: r.to
          ? `the site sent the enquiry to ${r.to}${r.transport ? ` via ${r.transport}` : ""}`
          : "the site attempted to send the enquiry",
        recipient: r.to || null,
      };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Post a test message and report whether the site accepted it.
 *
 * Returns a STATE, never a bare boolean: accepted, rejected, blocked by a
 * captcha, or not attempted. Four different things to do next, and squashing
 * them into true/false is how "submission broken" comes to mean "there is a
 * reCAPTCHA on it" every night, forever.
 *
 * @param {string} url
 * @param {{ email?: string, message?: string, name?: string, secret?: string | null, wpRoot?: string | null, formLabel?: string | null }} opts
 */
export async function submitForm(url, opts) {
  const email = opts && opts.email;
  const name = (opts && opts.name) || 'Verz Health Check';
  const secret = (opts && opts.secret) || null;
  // The WordPress install root for this site, so REST calls land under a
  // subdirectory install rather than at the origin.
  const wpRoot = (opts && opts.wpRoot) || null;
  if (!email) return { attempted: false, reason: 'no test address configured' };

  // THE ONE HEADER THE WHOLE EXEMPTION RESTS ON. The site-side mu-plugin
  // (integrations/wordpress/verz-health-check.php) compares it against its own
  // copy in constant time and, only on a match, skips its CAPTCHA check for
  // this one request. Sent on the page load too, not just the submission,
  // because a visible v2 widget has to be swapped at RENDER time to be
  // passable at submit time.
  const headers = { 'user-agent': UA };
  // A per-submission id, so the site can record what it did with THIS request
  // and the checker can read exactly that back rather than the last thing that
  // happened to touch the mailer.
  const runToken = secret ? randomUUID().replace(/-/g, '') : null;

  // EVERY TEST MESSAGE IDENTIFIES ITS OWN FORM, and that is not decoration.
  // Two forms on one site produced byte-identical messages seconds apart —
  // same name, same address, same words — so a mail client threaded them, or
  // suppressed the duplicate outright, and two successful sends looked like
  // one. Which in turn read as "only one form is being tested" when both were.
  //
  // NO URL IN THE BODY, and that is the second lesson. The first version put
  // the form's address in the message and a real client form rejected it:
  // "Please enter your message in English only" — a content rule that a link
  // fails. Contact forms are the most filtered input on the internet, and
  // anything resembling a link is what those filters exist to catch. The
  // label and a short reference make a message unique without tripping any of
  // them, and the reference is still what ties an arrived email back to the
  // run row that recorded it.
  const ref = (runToken || randomUUID().replace(/-/g, '')).slice(0, 8);
  // THE REFERENCE ALSO GOES IN THE ADDRESS, because the body reference was
  // measured on 2026-09-05 not to survive the sites' own mail templates.
  // Kept in the body too: two places cost nothing, and a site that rejects a
  // tagged address must not lose the reference entirely.
  const replyTo = taggedAddress(email, ref);
  const label = opts && opts.formLabel ? ` (${opts.formLabel})` : '';
  const message =
    ((opts && opts.message) || 'Automated health check from Verz. Please ignore this message.') +
    `\n\nCheck ref: ${ref}${label}`;
  if (secret) {
    headers['x-verz-health-check'] = secret;
    headers['x-verz-health-run'] = runToken;
  }

  let html;
  let pageUrl = url;
  try {
    const res = await withTimeout(fetch(url, { headers }));
    pageUrl = res.url || url;
    html = await withTimeout(res.text());
  } catch (err) {
    return { attempted: false, reason: 'could not load the page: ' + (err && err.message ? err.message : err) };
  }

  const captcha = captchaIn(html);
  // A CAPTCHA WITH NO SECRET IS STILL A WALL, and reporting that as a failure
  // would be a false alarm every night. A CAPTCHA WITH a secret is a door we
  // have been given a key to: the attempt proceeds, and whether the site
  // actually honoured the exemption shows up in the result rather than being
  // assumed — a site missing the plugin simply refuses, and says so.
  if (captcha && !secret) {
    return {
      attempted: false,
      blockedBy: captcha,
      reason: captcha + ' present - a person can submit this, an automated check cannot',
    };
  }

  const form = parseForm(html, pageUrl, (opts && opts.formRef) || null);
  // ── A FORM THAT IS BUILT WHEN SOMEBODY CLICKS (R41) ────────────────────
  //
  // No <form> in the HTML, but the page is plainly carrying a form plugin's
  // assets or a popup framework: the markup is created by JavaScript when a
  // trigger is clicked, so reading the page can never find it. Confirmed on
  // a live client site 2026-09-07 -- zero forms in the DOM, click the
  // enquiry button, one form appears.
  //
  // WHY THIS NEEDED SAYING OUT LOUD. `hasForm` is true here, because it
  // accepts a plugin marker as well as a tag, so the page passes the render
  // check; and a submission that was never ATTEMPTED is not counted as
  // failed. So the site came out OK while its enquiry form was not tested at
  // all, and the only trace was 'no form element found to submit' buried in
  // one row's detail. That is the vacuous pass, and the whole reason nobody
  // should have to remember R41 exists.
  if (!form) {
    const builtByScript =
      /wpcf7|gform_wrapper|elementor-form|ninja-forms|wpforms|hs-form/i.test(html) ||
      /pum-|popmake|elementor-popup|data-elementor-open|data-bs-toggle=["']modal|data-toggle=["']modal/i.test(html);
    return {
      attempted: false,
      builtByScript,
      reason: builtByScript
        ? 'this page has no <form> in its HTML but is running a form plugin, so the form is built when a visitor clicks something - reading the page cannot test it, and the browser method cannot open it yet (R41)'
        : 'no form element found to submit',
    };
  }

  // WHICH FORM, carried on every verdict from here down. A pass that cannot
  // name the form it submitted cannot be compared with the browser check's
  // verdict on the same URL, which is the defect this closes.
  const refFacts = () => ({
    formRef: form.ref,
    formRefSource: form.refSource,
    formsOnPage: form.formsOnPage,
    formChosenBy: form.chosenBy,
    formRefMissed: form.refMissed,
    checkRef: ref,
  });

  // Contact Form 7 does not accept a plain POST to the page; it has its own
  // REST endpoint and answers with a status WORD, which is a far better
  // signal than guessing from returned HTML. Detected by the unit tag rather
  // than by the plugin's stylesheet, because a theme can ship the CSS
  // without the plugin.
  const cf7 = form.fields.find((f) => f.name === '_wpcf7');
  // CONTACT FORM 7'S REST ENDPOINT REFUSES urlencoded OUTRIGHT — "The request
  // payload format is not supported" — because its own JavaScript posts a
  // FormData. A form declaring multipart enctype needs the same. Sending
  // urlencoded here meant every CF7 site failed before validation even ran,
  // and the failure looked like a broken form rather than a wrong request.
  const forceMultipart = Boolean(cf7 && cf7.value) || form.enctype === 'multipart/form-data';
  // `replyTo` rather than `email`: the tagged address is what goes INTO the
  // form, so it becomes the enquirer's address on the message the site sends
  // and lands in a header no template can drop. It is delivered to the same
  // mailbox, and falls back to the plain address wherever tagging is not safe.
  const body = fillFields(form.fields, { email: replyTo, message, name, forceMultipart });
  // fetch sets its own multipart boundary, so the content-type must be left
  // alone for FormData — setting it by hand produces a boundary-less header
  // and the server reads an empty body.
  const isMultipart = typeof FormData !== 'undefined' && body instanceof FormData;
  const postHeaders = isMultipart
    ? { ...headers }
    : { ...headers, 'content-type': 'application/x-www-form-urlencoded' };

  try {
    if (cf7 && cf7.value) {
      const endpoint = (wpRoot || new URL(pageUrl).origin) + '/wp-json/contact-form-7/v1/contact-forms/' + cf7.value + '/feedback';
      const res = await withTimeout(
        fetch(endpoint, {
          method: 'POST',
          headers: postHeaders,
          body,
        }),
        15000
      );
      const json = await res.json().catch(() => null);
      const status = json && json.status ? json.status : null;
      // Even here the site's own account of what it sent is better evidence
      // than CF7's status word, because it names the recipient.
      const confirmed = await confirmMailOutcome(pageUrl, secret, runToken, res.headers, wpRoot);
      // CF7'S OWN REASON IS THE ACTIONABLE ONE AND MUST SURVIVE. When the site
      // plugin reports no send AND CF7 has said why — a rejected field, a
      // spam verdict, an unticked consent box — reporting only "no email send
      // was observed" describes the symptom and hides the cause. That cost two
      // wrong diagnoses before it was noticed, so both are now carried and
      // CF7's wording leads.
      const cf7Reason = json && json.message ? `${json.message}${(json.invalid_fields || []).length ? ' (' + json.invalid_fields.map((f) => f.field).join(', ') + ')' : ''}` : null;
      const detail =
        confirmed && !confirmed.accepted && status && status !== 'mail_sent' && cf7Reason
          ? `the form refused it — ${status}: ${cf7Reason}`
          : confirmed
            ? confirmed.detail
            : cf7Reason || 'HTTP ' + res.status;
      return { ...refFacts(),
        attempted: true,
        accepted: confirmed ? confirmed.accepted : status === 'mail_sent',
        status,
        detail,
        recipient: confirmed && confirmed.recipient ? confirmed.recipient : null,
        endpoint: 'contact-form-7',
        confident: true,
        confirmedBy: confirmed ? confirmed.source : null,
        via: captcha ? 'monitor exemption' : 'no captcha',
      };
    }

    const res = await withTimeout(
      fetch(form.action, {
        method: form.method === 'get' ? 'GET' : 'POST',
        headers: postHeaders,
        body: form.method === 'get' ? undefined : body,
        redirect: 'follow',
      }),
      15000
    );
    const text = await withTimeout(res.text()).catch(() => '');
    // A 2xx ALONE IS NOT ACCEPTANCE: plenty of forms re-render the page with
    // an error and a 200. Checked both ways round, and reported as unproven
    // when neither appears rather than guessed into a pass.
    const looksAccepted = /thank you|thanks|success|received|we will|submitted/i.test(text);
    const looksRejected = /error|required|invalid|failed|try again|spam/i.test(text);

    // THE SITE'S OWN ACCOUNT BEATS READING ITS HTML. This is what lifts every
    // other form plugin — WPForms, Gravity, Elementor, Ninja — and every
    // hand-written PHP or Laravel form up to the confident verdict that used
    // to be Contact Form 7's alone.
    const confirmed = await confirmMailOutcome(pageUrl, secret, runToken, res.headers, wpRoot);
    if (confirmed) {
      return { ...refFacts(),
        attempted: true,
        accepted: confirmed.accepted,
        status: res.status,
        detail: confirmed.detail,
        recipient: confirmed.recipient ?? null,
        endpoint: 'form action',
        confident: true,
        confirmedBy: confirmed.source,
        via: captcha ? 'monitor exemption' : 'no captcha',
      };
    }

    const accepted = res.ok && looksAccepted && !looksRejected;
    return { ...refFacts(),
      attempted: true,
      accepted,
      status: res.status,
      detail: accepted
        ? 'the site responded with a success message'
        : res.ok && looksRejected
          ? 'the site responded with an error message'
          : res.ok
            ? 'the site accepted the request but said nothing recognisable - treat as unproven'
            : 'HTTP ' + res.status,
      endpoint: 'form action',
      // Falling back to matching words in a page. A guess, labelled a guess,
      // so it cannot harden into a fact — install the plugin or set the
      // response header to turn this into a real answer.
      confident: false,
      via: captcha ? 'monitor exemption' : 'no captcha',
    };
  } catch (err) {
    return { ...refFacts(), attempted: true, accepted: false, detail: 'submission failed: ' + (err && err.message ? err.message : err) };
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
 * @param {{ forms?: Array<string | { url?: string, label?: string | null, submit?: boolean, method?: string }>, submit?: { email?: string, message?: string, secret?: string | null } | null }} [options]
 */
export async function fullCheck(domain, { forms = [], submit = null } = {}) {
  const host = hostOf(domain);
  // The site key keeps any subdirectory; the host does not. DNS, MX and TLS
  // are facts about the HOST, so they use `host`. Reachability and forms are
  // facts about the SITE, so they use this.
  const siteKey = siteKeyOf(domain);
  const hasPath = Boolean(siteKey && siteKey.includes("/"));

  // ONE SHAPE FROM EVERY PATH. The invalid-domain exit used to return a
  // four-field object, so a caller reading `result.reachable` on it got
  // undefined — which reads as "not checked" when the truth is "not a site".
  // Built once and returned early instead.
  const result = {
    // The SITE key, so a subdirectory install is stored and displayed as
    // itself rather than as its parent host — which is also what stops two
    // installs on one host overwriting each other's row.
    domain: siteKey ?? host ?? String(domain ?? ""),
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
    // A subdirectory install is fetched AT ITS PATH. The www. fallback is
    // skipped for those: `www.host/path` is a guess on top of a guess, and a
    // site specific enough to name a directory has already told us its address.
    let probe = await httpProbe(urlOf(siteKey));
    if (!probe.ok) probe = await httpProbe(`http://${siteKey}`);
    if (!probe.ok && !hasPath) probe = await httpProbe(`https://www.${host}`);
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
      const url = typeof f === "string" ? f : f && f.url;
      if (!url) continue;
      const r = await checkForm(url);
      const entry = { ...r, label: typeof f === "object" && f ? f.label ?? null : null };

      // SUBMISSION IS OPT-IN TWICE: the caller passes credentials (which the
      // nightly job only does when the master setting is on) AND this
      // particular form is marked for it. Either alone does nothing. A single
      // switch that starts posting to every client's contact form is not a
      // thing this should be able to do by accident.
      const wantsSubmit = typeof f === "object" && f && f.submit === true;
      // TWO WAYS TO SUBMIT, CHOSEN PER FORM. 'post' goes straight to the
      // handler — cheap, runs on Vercel, proves the handler and the mail step.
      // 'browser' drives the real page in Chromium and additionally catches
      // the front-end failures a POST cannot see, at the cost of needing a
      // machine that can run one. Default stays 'post' so nothing silently
      // starts requiring infrastructure that does not exist yet.
      const method = (typeof f === "object" && f && f.method === "browser") ? "browser" : "post";
      if (wantsSubmit && submit && submit.email && r.loaded) {
        const args = {
          email: submit.email,
          message: submit.message,
          secret: submit.secret || null,
          // The install root for THIS site, so a subdirectory WordPress is
          // asked about the submission at its own wp-json, not the origin's.
          wpRoot: urlOf(siteKey),
          // Named so two forms on one site produce distinguishable messages
          // without a URL in the body.
          formLabel: (typeof f === "object" && f && f.label) || null,
          // THE SELECTOR, when the watchlist entry carries one. Optional on
          // purpose: nothing has one today, and both methods still RECORD
          // which form they chose without it. Recording first is what lets
          // the console say "we submitted cf7:21580 on the homepage" instead
          // of asking somebody to go and look the id up in wp-admin.
          formRef: (typeof f === "object" && f && (f.ref || f.selector)) || null,
        };
        entry.method = method;
        if (method === "browser") {
          // Imported here rather than at the top so Playwright's module graph
          // never enters the serverless bundle for the POST-only path.
          const { submitFormInBrowser } = await import("./browser-check.mjs");
          entry.submission = await submitFormInBrowser(url, args);
        } else {
          entry.submission = await submitForm(url, args);
        }
      }
      checked.push(entry);
    }
    result.form_results = checked;

    // THREE STATES, NOT TWO, and the middle one is the point. A form behind a
    // reCAPTCHA cannot be submitted by anything automated — Verz's own contact
    // form is one — so counting that as a failure would raise a false alarm
    // every night forever. It renders, so it passes the render check, and the
    // submission is recorded as "not attempted, and here is why".

    // ── AND A PAGE WE WERE NOT SERVED IS NOT A VERDICT AT ALL ──────────
    //
    // FOUR states, because the third was still collapsing into the wrong
    // one. On 2026-09-06 all three watched forms across two unrelated sites
    // came back without form markup on a 200, both sites were flagged
    // form_broken in Lark, and by morning every form was present again when
    // fetched by hand with this checker's own user agent.
    //
    // Two unrelated sites do not lose their forms on one night and get them
    // back by breakfast. We were served a stripped page -- a WAF, a rate
    // limiter or a cache -- most likely provoked by this checker's own
    // testing volume hours earlier.
    //
    // So a blocked page yields forms_ok = NULL, not false. Null renders as
    // "not established" and raises nothing. Reporting it as a broken form
    // sends somebody to a client's website to look at a form that is fine,
    // and a check that does that twice stops being read at all -- which is
    // the same argument that kept browser mode off until R39 had a selector.
    const blocked = checked.filter((r) => r.blocked);
    // RENDERED IS ASKED ONLY OF FORMS THAT COULD BE READ. A form built by
    // script when a visitor clicks has no <form> in the HTML by definition, so
    // asking "did it render" of it always answers no -- and the site came out
    // form_broken with its enquiry form working perfectly. Verified against
    // 8nalytics.com on 2026-09-07: exactly that.
    const readable = checked.filter((r) => !(r.submission && r.submission.builtByScript));
    const rendered = readable.every((r) => r.loaded && r.hasForm);
    const submissionsTried = checked.filter((r) => r.submission && r.submission.attempted);
    const submissionsFailed = submissionsTried.filter((r) => !r.submission.accepted);
    // A FORM WE WERE ASKED TO TEST AND COULD NOT IS NOT A PASS. Marked for
    // submission, and the form is built by script when somebody clicks: the
    // page renders, nothing was attempted, nothing failed, and the site came
    // out green while its enquiry form went untested. Not a failure either --
    // the form is probably fine -- so it gets its own state, like every other
    // "we could not establish this" in here.
    const untestable = checked.filter((r) => r.submission && r.submission.builtByScript);
    result.forms_untestable = untestable.length;
    result.forms_blocked = blocked.length;
    result.forms_ok = !checked.length
      ? null
      : blocked.length
        ? null
        : // A form nobody could reach leaves the site UNESTABLISHED, never
          // passing and never failing. Passing would be the vacuous one --
          // green while the enquiry form was not tested at all.
          untestable.length && submissionsFailed.length === 0
          ? null
          : rendered && submissionsFailed.length === 0;
  }

  // ---- The headline ------------------------------------------------------
  //
  // ONE verdict for the list, chosen most-serious-first, with the detail in
  // the columns above. A domain that does not resolve is not "certificate
  // expiring" even if it is also that.
  //
  // NS IS NOT RE-TESTED HERE, AND THAT IS THE FIX FOR A FALSE ALARM ON EVERY
  // SUBDOMAIN. NS records are delegated at the zone apex, so `verzinc.com`
  // has them and `wp.verzinc.com` does not — the lookup returns nothing for
  // a perfectly healthy subdomain. Reaching this line at all means the A
  // record resolved (the no-NS-and-no-A case returned long ago), and a
  // domain cannot resolve without working delegation. So a failed NS lookup
  // here says something about our query, never about the site. It stays
  // recorded in `ns_ok` for anyone reading the detail; it is no longer a
  // verdict.
  if (!result.reachable) result.finding = "down_but_active";
  else if (result.cert_days_remaining != null && result.cert_days_remaining < 0) result.finding = "cert_expired";
  // MX ONLY COUNTS WHERE MAIL IS EXPECTED. A hosting subdomain and a
  // subdirectory install are not mail domains, and flagging them produces the
  // nightly false alarm that teaches people to stop reading the list — the
  // exact failure the 520-finding sweep died of.
  else if (result.mx_ok === false && expectsMail(siteKey)) result.finding = "no_mx";
  else if (result.forms_ok === false) result.finding = "form_broken";
  // NOT a finding, and deliberately BELOW form_broken so a real broken form
  // on another page of the same site still wins. This says only "we could
  // not see the form tonight" -- which is worth showing on the console and
  // is not worth waking anybody for, because the one time it happened it
  // was our own request volume being throttled, not two clients' websites
  // failing in the same hour.
  else if (result.forms_blocked > 0) result.finding = "form_not_seen";
  // BELOW both, for the same reason: this says only that a form could not be
  // tested, never that it is broken. It exists so the site does not read as
  // fully checked when one of its forms was never reached (R41).
  else if (result.forms_untestable > 0) result.finding = "form_after_click";
  else if (result.cert_days_remaining != null && result.cert_days_remaining <= 21) result.finding = "cert_expiring";
  else result.finding = "ok";

  return result;
}
