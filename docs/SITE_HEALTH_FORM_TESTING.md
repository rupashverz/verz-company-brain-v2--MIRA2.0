# Testing a live contact form that sits behind a CAPTCHA

Most Verz client forms are protected by reCAPTCHA, hCaptcha or Turnstile. That
protection works — which means the health check could never submit them, and a
form that silently drops every enquiry looked identical to a healthy one.

This is how that gap is closed, and what it does and does not prove.

## The rule that shapes everything below

**A CAPTCHA exists to stop automated submissions, so no monitor can ever pass a
real one.** Nothing here defeats, solves or evades a CAPTCHA. What it does is
let the *site owner* — Verz, on sites Verz builds and maintains — grant one
pre-authorised caller an exemption from the human-check, using a secret only
Verz holds.

So the split is:

| Verified on every check | Not verified, ever |
|---|---|
| The page loads and the form renders | That the CAPTCHA widget itself still works for humans |
| Required fields, consent boxes, validation | |
| The form plugin's own processing and spam filtering | |
| The mail send is accepted by the handler | That the email reached a human inbox (see "What acceptance means") |

That is a large majority of the ways a contact form actually breaks.

## Two ways to submit, chosen per form

Set on **Platform → Site health → (a watched site) → Forms**.

**Direct POST** (default, works today). Posts straight to the form's handler.
Cheap, fast, runs on Vercel with no extra infrastructure. Proves the handler
and the mail step. Does **not** run the page's JavaScript, so it cannot see a
form widget that stopped rendering or a submit button wired to a broken script.

**Real browser** (needs the VPS). Drives the real page in Chromium: real
navigation, real JavaScript, real typing, real click. Catches the front-end
failures the POST path is blind to. Requires Chromium on the machine running
the check, so it is unavailable on Vercel — a form marked this way reports
*"browser checks need Playwright, which is not installed here"* rather than
silently passing.

To enable the browser path once the VPS exists:

```bash
npm i playwright && npx playwright install chromium
```

No code change; forms already marked `Real browser` start working.

## Setup

### 1. Generate the shared secret, once

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### 2. Give it to the Brain

Add to `apps/web/.env.local` and to Vercel:

```
SITE_CHECK_FORM_SECRET=<the value>
```

**Deliberately an environment variable, not a row in `settings`.** Migration
0061's own header states that table never holds secrets, and the Settings
screen renders every value in full. This particular value opens a client site's
CAPTCHA, so it belongs where `BRAIN_SERVICE_TOKEN` and the webhook secrets
already live.

### 3. Install the plugin on each client site

Copy `integrations/wordpress/verz-health-check.php` into the site's
`wp-content/mu-plugins/` folder (create it if missing). It loads automatically
and cannot be deactivated from the Plugins screen by accident.

Then add the same secret to that site's `wp-config.php`:

```php
define( 'VERZ_HEALTH_SECRET', 'the-same-value-as-above' );
```

Optional second lock — recommended once the VPS has a fixed IP:

```php
define( 'VERZ_HEALTH_ALLOWED_IPS', '203.0.113.10' );
```

Optional, only for **visible reCAPTCHA v2 checkbox** widgets, which a browser
check cannot tick:

```php
define( 'VERZ_HEALTH_TEST_KEYS', true );
```

This swaps in Google's own published always-pass test keys during a monitored
page load. Invisible widgets (reCAPTCHA v3, Turnstile) do not need it.

### 4. Turn submission testing on

**Platform → Settings**: set `SITE_CHECK_SUBMIT_FORMS` to `on` and
`SITE_CHECK_TEST_EMAIL` to a real Verz address.

### 5. Mark the forms

On each watched site, add the form URLs and tick **Test submission**, then pick
Direct POST or Real browser.

Nothing is submitted unless **all three** agree: the master setting is on, a
test address is set, and that specific form is marked. One switch was never
going to be allowed to start posting to every client's contact form.

## The platform is detected, not assumed

Typing a URL and pressing **Identify platform** (or adding a site, which runs
it automatically) fetches the page and reports what it is built on, with the
evidence that produced the answer:

| Detected | How | Exemption available |
|---|---|---|
| WordPress | `/wp-content/`, `/wp-includes/`, wp-json link tag, generator meta | Yes — the mu-plugin |
| Laravel | `laravel_session` / `XSRF-TOKEN` cookies | Yes — middleware, below |
| Shopify | `cdn.shopify.com`, `Shopify.theme`, `/cdn/shop/` | **No** — no server-side code allowed |
| Wix, Squarespace, Webflow | asset hosts, generator meta | **No** — same reason |
| Drupal, Joomla, Magento | generator meta, path conventions | Only with code access |
| Not recognised | — | Only with code access |

Confidence is three states, never a boolean. `confirmed` means a marker only
that platform emits. `likely` means a shared signal worth a human glance.
`unknown` is a real answer for a hand-built site and is not dressed up as
"custom". The evidence strings are shown in the console so a wrong answer can
be argued with rather than taken on trust.

Verified against seven real sites before shipping, including two live Verz
clients — which immediately turned up one worth knowing: **beautylanguage.com
is Magento**, so no exemption can be installed there and its forms can only
ever be render-checked.

## Prove the setup, do not trust it

**Check this site's setup** (in the forms editor) asks the client site
directly, with the real secret, and reports one of three outcomes:

- **Ready** — plugin installed, secret recognised, and this site's form plugin
  is one the exemption covers.
- **Partly ready** — plugin installed and recognised, but the site runs a form
  plugin with no verified CAPTCHA hook (Gravity, Elementor). Protected forms
  there are still skipped. This is the state a boolean would lose, and it is
  the common one.
- **Not ready** — with the actual reason: no secret on this system, or the site
  answered 404.

A 404 deliberately covers two causes — plugin missing, or a different
`VERZ_HEALTH_SECRET` on that site — because the plugin answers 404 to a wrong
secret on purpose, and the check says both rather than guessing one.

## Laravel sites

Verz controls these codebases, so the same exemption is a few lines of
middleware. Register it before the CAPTCHA check that guards the form:

```php
// app/Http/Middleware/VerzHealthCheck.php
public function handle($request, Closure $next)
{
    $secret = config('services.verz_health.secret'); // from .env
    $sent   = (string) $request->header('X-Verz-Health-Check', '');

    if ($secret && $sent && hash_equals($secret, $sent)) {
        // Same contract as the WordPress plugin: skip ONLY the human-check.
        // Validation, throttling and the mail send all still run.
        $request->attributes->set('verz_health_monitor', true);
    }

    return $next($request);
}
```

Then, wherever the CAPTCHA is verified:

```php
if (! $request->attributes->get('verz_health_monitor')) {
    // existing reCAPTCHA / Turnstile verification, unchanged
}
```

Apply the same four gates the WordPress plugin uses: fail closed with no
secret, `hash_equals` rather than `===`, an optional IP allowlist, and a rate
limit so a leaked secret cannot become a relay.

## Which form plugins are covered

| Plugin | Exemption | Status |
|---|---|---|
| Contact Form 7 | `wpcf7_spam` filter | Verified against CF7's documented behaviour |
| WPForms | `wpforms_process_bypass_captcha` | WPForms documents this filter for automated testing |
| Gravity Forms | — | **Not covered.** No documented CAPTCHA-skip filter; needs per-site work |
| Elementor Pro | — | **Not covered.** Same reason |

Gravity and Elementor are listed as gaps rather than quietly assumed to work.
Both can be added per-site without editing the plugin, by hooking the filter it
exposes for exactly this:

```php
add_filter( 'verz_health_skip_captcha', 'verz_health_is_monitor' );
```

The plugin's own `/wp-json/verz-health/v1/status` endpoint (secret-gated; a
wrong secret gets a 404) reports which of these four are active on that site,
so "the plugin is missing" and "the form is broken" stop looking the same.

## Safety, and what happens if the secret leaks

Four independent gates, each failing closed:

1. **No secret defined on the site** → no exemption. Installing the file alone
   changes nothing.
2. **Wrong or missing header** → no exemption. Compared with `hash_equals`,
   constant-time, so the secret cannot be recovered a character at a time by
   measuring response times.
3. **IP allowlist set and unmatched** → no exemption.
4. **Rate limit** → at most 12 monitored submissions per hour, per site, even
   with a valid secret. This is the one that bounds a leak: it caps abuse at a
   handful of messages rather than an open relay into a client's inbox.

The exemption skips **only** the CAPTCHA. Every other spam check, validation
rule and required field still applies, so a leaked secret does not turn the
form into an unfiltered pipe.

If the secret does leak: change `SITE_CHECK_FORM_SECRET` and the
`VERZ_HEALTH_SECRET` on each site. Until both match again, protected forms
report as protected and are skipped — which is a degraded check, not an open
door.

## What "acceptance" means, precisely

A pass proves the site's handler **accepted** the submission — Contact Form 7
answering `mail_sent`, or a success message on the page. It does **not** prove
the email arrived in anyone's inbox: that needs reading the destination
mailbox, and this system has no mail access at all.

So a handler that accepts and then silently fails to deliver still passes here.
That is a real remaining gap, smaller than the one it replaces, and it is
stated rather than implied by a green tick. Closing it means routing test
messages to a monitoring mailbox the Brain reads over IMAP and matching a token
per submission — worth doing, and deliberately not smuggled into this change.

## File uploads

A form with a file input used to be unsubmittable, so the check was skipped
entirely for quote and application forms — often the highest-value form on the
site. Both paths now attach a generated throwaway file: a 1×1 PNG, or a minimal
one-page PDF when the field's `accept` or name suggests a document. Generated
in memory rather than committed as binary fixtures.
