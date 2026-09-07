/**
 * Submitting a form the way a customer actually does — in a real browser.
 *
 * WHY THIS EXISTS ALONGSIDE THE PLAIN POST. `submitForm()` in full-check.mjs
 * posts straight to the form's endpoint. That is cheap, runs anywhere, and
 * proves the handler and the mail step work — but it never executes the page's
 * JavaScript, so it cannot see the failures that live there: a form widget
 * that stops rendering after a theme update, a submit button wired to a
 * handler that throws, a CAPTCHA script blocked by a security plugin. Those
 * break the form for every real visitor while the endpoint stays perfectly
 * healthy, and a POST-only check calls that site fine.
 *
 * This drives the real page instead: real navigation, real JavaScript, real
 * field entry, real click. What it costs is a browser, which is why it is
 * OPTIONAL and per-form rather than the default — see the graceful exit below.
 *
 * PLAYWRIGHT IS AN OPTIONAL, DYNAMIC IMPORT ON PURPOSE. It cannot run on
 * Vercel's serverless functions, which is where this app is deployed today, so
 * making it a hard dependency would break the build for a feature that could
 * not run anyway. Instead the import is attempted at call time and its absence
 * is reported as "not attempted, here is why" — the same three-state shape the
 * rest of the checker uses, never a silent pass. Once the VPS exists:
 *
 *     npm i -D playwright && npx playwright install chromium
 *
 * and every form marked `method: "browser"` starts being checked for real,
 * with no code change here.
 */

import { randomUUID } from 'node:crypto';
import { pickForm, taggedAddress } from './form-ref.mjs';

const UA = 'VerzCompanyBrain-HealthCheck/1.0 (+admin console)';
const NAV_TIMEOUT = 20_000;
const SETTLE_MS = 2_500;

/**
 * Ask the site's own plugin what it did with this submission.
 *
 * Same contract the POST path uses, and for the same reason: reading "thank
 * you" off a rendered page is a guess that a theme printing an unconditional
 * confirmation block defeats entirely.
 */
async function confirmViaPlugin(pageUrl, secret, runToken, wpRoot) {
  if (!secret || !runToken) return null;
  try {
    // The install root, not the origin: a subdirectory WordPress serves
    // wp-json under its own directory.
    const origin = wpRoot || new URL(pageUrl).origin;
    const res = await fetch(`${origin}/wp-json/verz-health/v1/result?run=${encodeURIComponent(runToken)}`, {
      headers: { 'user-agent': UA, 'x-verz-health-check': secret },
    });
    if (!res.ok) return null;
    const json = await res.json().catch(() => null);
    const r = json && json.result;
    if (!r) {
      return {
        accepted: false,
        detail:
          "the site accepted the submission, but no email send was observed on any monitored path (wp_mail, PHPMailer/SMTP, the form plugin's own hooks, or a known email API)",
      };
    }
    if (r.mail_ok === false) {
      return { accepted: false, detail: `the site tried to send the email and failed: ${r.mail_error || 'no reason given'}` };
    }
    if (r.mail_attempted) {
      return {
        accepted: true,
        detail: r.to ? `the site sent the enquiry to ${r.to}` : 'the site attempted to send the enquiry',
        recipient: r.to || null,
      };
    }
    return null;
  } catch {
    return null;
  }
}

/** Same two throwaway files the POST path attaches, built the same way. */
function testFileBuffer(kind) {
  if (kind === 'pdf') {
    return {
      name: 'verz-health-check.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from(
        '%PDF-1.4\n' +
          '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n' +
          '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
          '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\n' +
          'trailer<</Root 1 0 R>>\n%%EOF\n',
        'utf8'
      ),
    };
  }
  return {
    name: 'verz-health-check.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    ),
  };
}

/**
 * Fill and submit the first form on a page, in a real browser.
 *
 * @param {string} url
 * @param {{ email?: string, message?: string, name?: string, secret?: string | null }} opts
 * @returns {Promise<object>} the same result shape submitForm() returns
 */
export async function submitFormInBrowser(url, opts) {
  const email = opts && opts.email;
  // ONE REFERENCE SHAPE ACROSS BOTH METHODS. This path used to mint its own
  // `browser-xxxxxx` out of Math.random while the POST path used the first 8
  // hex of its run token: two spellings of the same idea, and an email
  // carrying one of them cannot be found by code looking for the other.
  const checkRef = randomUUID().replace(/-/g, '').slice(0, 8);
  // AND THE LABEL, which this path never put in the message at all: two forms
  // on one site produced byte-identical browser submissions, which is exactly
  // the duplicate-suppression trap the POST path already fixed once.
  // Same reasoning as the POST path: the body reference was measured not to
  // survive the sites' own mail templates, so it also goes in the address.
  const replyTo = taggedAddress(email, checkRef);
  const label = opts && opts.formLabel ? ` (${opts.formLabel})` : '';
  // Same reasoning as the POST path, including NO URL in the body: a link is
  // exactly what a contact form's content filters exist to reject, and one
  // real client form refused a message for containing one.
  const message =
    ((opts && opts.message) || 'Automated health check from Verz. Please ignore this message.') +
    `\n\nCheck ref: ${checkRef}${label}`;
  const personName = (opts && opts.name) || 'Verz Health Check';
  const secret = (opts && opts.secret) || null;
  const wpRoot = (opts && opts.wpRoot) || null;
  if (!email) return { attempted: false, reason: 'no test address configured' };

  let chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    // NOT a failure of the site. Said in those words because "not attempted"
    // and "broken" must never render the same on the health screen.
    return {
      attempted: false,
      reason: 'browser checks need Playwright, which is not installed here - run these on the VPS',
      needsBrowser: true,
    };
  }

  let browser;
  try {
    browser = await chromium.launch({ args: ['--no-sandbox'] });
    const runToken = secret ? randomUUID().replace(/-/g, '') : null;
    const context = await browser.newContext({
      userAgent: UA,
      // The same headers the POST path sends, on every request the page makes,
      // so the site-side plugin recognises the page load AND the submission.
      extraHTTPHeaders: secret
        ? { 'x-verz-health-check': secret, 'x-verz-health-run': runToken }
        : {},
    });
    const page = await context.newPage();

    // ── LISTEN TO WHAT THE FORM PLUGIN ACTUALLY SAYS ────────────────────
    //
    // Contact Form 7 answers its own AJAX submission with a status WORD and
    // the exact fields it rejected. That is the difference between a site
    // fault and ours, and this path was throwing it away: on 2026-09-07 the
    // browser check submitted seo.verzdesign.com's homepage form and CF7
    // replied `validation_failed`, `fULLName: Please fill out this field` --
    // a field THIS CHECKER had failed to fill. The verdict it produced was
    // "the site accepted the submission, but no email send was observed",
    // which reads as the client's form being broken. It is not; the form is
    // fine and the same page passes the direct POST method.
    //
    // A monitoring tool that reports its own mistakes as somebody else's
    // fault is worse than one that reports nothing.
    let pluginVerdict = null;
    page.on('response', async (res) => {
      if (!/contact-form-7\/v1\/contact-forms\/\d+\/feedback/.test(res.url())) return;
      try {
        const j = await res.json();
        if (j && j.status) pluginVerdict = j;
      } catch {
        /* not JSON; the page-wording fallback still applies */
      }
    });

    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT });
    if (!response || response.status() >= 400) {
      return {
        attempted: false,
        reason: 'the page did not load: HTTP ' + (response ? response.status() : 'no response'),
      };
    }
    // Forms injected by JavaScript need a moment; a fixed settle beats
    // guessing at a selector that differs per plugin.
    await page.waitForTimeout(SETTLE_MS);

    // THE FIRST FORM IS USUALLY THE SEARCH BOX — the same trap the POST path
    // already fixed, and this second implementation never got the fix. Two
    // copies of "which form is the contact form" is the duplication this repo
    // keeps paying for, so the marker list here is deliberately identical to
    // parseForm()'s in full-check.mjs. Change one, change the other.
    const all = page.locator('form');
    const total = await all.count();
    if (total === 0) {
      return { attempted: false, reason: 'no form element on the rendered page' };
    }
    // CHOSEN BY THE SHARED PICKER, not by a second copy of the same rules.
    // The comment here used to say `change one, change the other` -- and the
    // fix for `the first form is usually the search box` had landed in only
    // one of them. A comment is not a mechanism.
    //
    // Read from the RENDERED DOM rather than the source HTML, which is the
    // whole reason this path exists: a form built by JavaScript is here and
    // is not in what the POST path fetches.
    const outers = [];
    for (let i = 0; i < total; i++) {
      outers.push(await all.nth(i).evaluate((el) => el.outerHTML).catch(() => ''));
    }
    const picked = pickForm(outers, (opts && opts.formRef) || null);
    const form = all.nth(Math.max(picked.index, 0));
    // Carried onto every verdict below, so a disagreement with the POST
    // check on the same URL can be read as a real disagreement instead of
    // two methods possibly filling two different forms.
    const refFacts = {
      formRef: picked.ref,
      formRefSource: picked.refSource,
      formsOnPage: picked.total,
      formChosenBy: picked.how,
      formRefMissed: picked.missed,
      checkRef,
    };

    // ---- Fill, by the same name/type guesses the POST path uses -----------
    const inputs = await form.locator('input, textarea, select').all();
    let filled = 0;
    // Counted separately so the reason can say WHY nothing was filled: a form
    // with no fields and a form whose fields are all hidden are different.
    let hiddenFields = 0;
    // Every text value set, kept so it can be CHECKED before submitting.
    const typed = [];
    for (const el of inputs) {
      const type = ((await el.getAttribute('type')) || 'text').toLowerCase();
      const name = ((await el.getAttribute('name')) || '').toLowerCase();
      if (!name || ['submit', 'button', 'image', 'reset', 'hidden'].includes(type)) continue;
      if (!(await el.isVisible().catch(() => false)) && type !== 'file') {
        hiddenFields++;
        continue;
      }

      try {
        if (type === 'file') {
          const hint = ((await el.getAttribute('accept')) || '') + ' ' + name;
          await el.setInputFiles(testFileBuffer(/pdf|document|cv|resume/i.test(hint) ? 'pdf' : 'png'));
        } else if (type === 'checkbox' || type === 'radio') {
          const required = (await el.getAttribute('required')) !== null;
          if (required || /consent|agree|privacy|terms|policy/.test(name)) await el.check({ force: true });
        } else if (type === 'email' || /e-?mail/.test(name)) {
          await el.fill(replyTo);
          typed.push([el, replyTo]);
        } else if (type === 'tel' || /phone|mobile|contact-?number/.test(name)) {
          await el.fill('+6580000000');
          typed.push([el, '+6580000000']);
        } else if (/company|organisation|organization/.test(name)) {
          await el.fill('Verz Design (automated check)');
          typed.push([el, 'Verz Design (automated check)']);
        } else if (/name/.test(name)) {
          await el.fill(personName);
          typed.push([el, personName]);
        } else if (/subject|title/.test(name)) {
          await el.fill('Automated health check - please ignore');
          typed.push([el, 'Automated health check - please ignore']);
        } else {
          const tag = await el.evaluate((n) => n.tagName.toLowerCase());
          if (tag === 'select') {
            // Skip the placeholder option, which is usually index 0.
            const count = await el.locator('option').count();
            if (count > 1) await el.selectOption({ index: 1 });
          } else {
            await el.fill(message);
            typed.push([el, message]);
          }
        }
        filled++;
      } catch {
        // One awkward field must not abandon the whole check — the submit
        // below will report a genuine validation failure anyway.
      }
    }

    // ---- Submit ------------------------------------------------------------
    const before = page.url();
    // ── THE PAGE MAY HAVE EMPTIED THE FORM AGAIN ────────────────────────
    //
    // Measured on seo.verzdesign.com, 2026-09-07: fill fULLName and
    // your-email, read them straight back and both hold; read them again four
    // seconds later and BOTH ARE EMPTY. Something on that page re-renders the
    // form -- a slider, an animation, a theme script. The check filled five
    // fields, waited, submitted, and Contact Form 7 answered
    // `validation_failed: fULLName Please fill out this field`.
    //
    // The old verdict for that was "the site accepted the submission, but no
    // email send was observed", which reads as the client's form being broken.
    // It is not: the same form passes the direct POST method every night.
    //
    // A form that clears itself is ORDINARY -- sliders, tabs and popups all do
    // it -- so this is not a workaround for one site. Values are re-applied
    // immediately before the click, which is the only moment that matters.
    let refilled = 0;
    for (const [el, want] of typed) {
      try {
        if ((await el.inputValue()) !== want) {
          await el.fill(want);
          refilled++;
        }
      } catch {
        /* the field went away entirely; the submit below will report it */
      }
    }

    // ── NEVER SUBMIT A FORM WE FILLED NOTHING INTO ──────────────────────
    //
    // The gate above skips fields Playwright cannot see, which is right: a
    // field a visitor cannot reach is not one this should be typing into.
    // But nothing checked the total afterwards, so a form whose fields are
    // ALL invisible -- the ordinary shape of a closed popup -- was submitted
    // empty, refused by the site for missing required fields, and reported
    // as a BROKEN FORM. The direct POST method handles that same page
    // correctly, because it reads raw HTML and never applies CSS.
    //
    // So the browser path would have been WORSE than the cheap one on a case
    // the cheap one already gets right, and it would have looked like the
    // client's fault. Three states, not two: this is 'not attempted, and
    // here is why', which is what the whole checker is built on.
    if (filled === 0) {
      return {
        ...refFacts,
        attempted: false,
        fieldsFilled: 0,
        hiddenFields,
        reason: hiddenFields
          ? `the form has ${hiddenFields} field(s) and none of them are visible - it is probably inside a popup that has not been opened (see R41)`
          : 'no fillable fields were found on the form',
      };
    }

    const submit = form.locator('input[type=submit], button[type=submit], button:not([type])').first();
    if ((await submit.count()) === 0) {
      return { ...refFacts, attempted: false, reason: 'no submit control found on the form' };
    }
    await submit.click({ timeout: 10_000 }).catch(() => {});
    await page.waitForTimeout(6_000);

    const text = ((await page.locator('body').innerText().catch(() => '')) || '').slice(0, 5000);
    const navigated = page.url() !== before;

    // The site's own account first, the page's wording only as a fallback.
    // ── OUR FAULT, OR THE SITE'S? THE FORM PLUGIN ALREADY SAID. ─────────
    //
    // Read BEFORE the site-plugin confirmation, because it answers a
    // different and prior question: whether the submission was ever a fair
    // test. `validation_failed` means required fields arrived empty, and
    // this checker fills fields by guessing at their names -- so the
    // overwhelmingly likely cause is that it missed one, not that the form
    // is broken. `spam` means an anti-spam layer caught us, which is a
    // compliment to the site.
    //
    // Either way the honest verdict is NOT ATTEMPTED, naming the fields, so
    // nobody is sent to look at a working form. Measured on
    // seo.verzdesign.com 2026-09-07: CF7 replied validation_failed on
    // `fULLName`, and the old code reported "no email send was observed".
    if (pluginVerdict && pluginVerdict.status && pluginVerdict.status !== 'mail_sent') {
      const bad = (pluginVerdict.invalid_fields || []).map((f) => f.field).filter(Boolean);
      if (pluginVerdict.status === 'validation_failed' || pluginVerdict.status === 'spam') {
        return {
          ...refFacts,
          attempted: false,
          fieldsFilled: filled,
          formPluginStatus: pluginVerdict.status,
          reason:
            pluginVerdict.status === 'spam'
              ? "the site's anti-spam layer rejected this automated submission - the form itself was never tested"
              : `the form rejected the submission because ${bad.length ? bad.join(', ') : 'required field(s)'} arrived empty, which this checker failed to fill - it says nothing about the form`,
        };
      }
    }

    const confirmed = await confirmViaPlugin(url, secret, runToken, wpRoot);
    if (confirmed) {
      return {
        ...refFacts,
        attempted: true,
        accepted: confirmed.accepted,
        fieldsFilled: filled,
        detail: confirmed.detail,
        recipient: confirmed.recipient ?? null,
        endpoint: 'browser',
        confident: true,
        confirmedBy: 'site plugin',
        via: secret ? 'monitor exemption' : 'no exemption configured',
      };
    }

    const looksAccepted = /thank you|thanks|success|received|we will|submitted|message sent/i.test(text);
    const looksRejected = /error|required|invalid|failed|try again|spam|please fill/i.test(text);
    const accepted = looksAccepted && !looksRejected;

    return {
      ...refFacts,
      attempted: true,
      accepted,
      fieldsFilled: filled,
      detail: accepted
        ? 'the page showed a success message after submitting'
        : looksRejected
          ? 'the page showed an error after submitting'
          : navigated
            ? 'the page navigated but said nothing recognisable - treat as unproven'
            : 'nothing recognisable happened after clicking submit - treat as unproven',
      endpoint: 'browser',
      // Wording matched, not a status word from a plugin. Same honesty rule as
      // the POST path: a guess is labelled a guess.
      confident: false,
      via: secret ? 'monitor exemption' : 'no exemption configured',
    };
  } catch (err) {
    return { attempted: true, accepted: false, detail: 'browser check failed: ' + (err && err.message ? err.message : err) };
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}
