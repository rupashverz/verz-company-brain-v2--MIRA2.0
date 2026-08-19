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

## Which forms are covered

**All of them, on WordPress.** v1 of the plugin hooked Contact Form 7 and
WPForms individually, which left Gravity Forms, Elementor, Ninja Forms and
anything written next uncovered — and neither Gravity nor Elementor publishes a
CAPTCHA-skip filter to hook even if we wanted one.

v2 exempts one layer lower. Every CAPTCHA integration, in every plugin, must do
the same single thing to work at all: POST the token to its vendor's
`siteverify` endpoint and read `success` back. The widget alone protects
nothing — that is the vendors' own guidance. WordPress routes every outbound
request through `pre_http_request`, a core filter whose documented purpose is
short-circuiting exactly this. So the plugin answers the verification call the
way the vendor would have, **for monitor requests only**:

| Form plugin | Covered |
|---|---|
| Contact Form 7 | Yes (plus a second, plugin-specific filter) |
| WPForms | Yes (plus a second, plugin-specific filter) |
| Gravity Forms | Yes |
| Elementor Pro Forms | Yes |
| Ninja Forms, Fluent Forms, Formidable | Yes |
| Anything released next | Yes, without a change here |

One hook, every plugin. The two per-plugin filters are kept underneath as a
second layer, since they are verified and cost nothing — if a plugin ever
verifies a token without an HTTP call, those still hold.

## Custom PHP, Laravel, and anything hand-built

Two small additions to the app, and it gets the same treatment as WordPress.

**1. Recognise the monitor and skip only the human-check.** Middleware, or a
few lines at the top of the form handler:

```php
// app/Http/Middleware/VerzHealthCheck.php
public function handle($request, Closure $next)
{
    $secret = config('services.verz_health.secret'); // from .env
    $sent   = (string) $request->header('X-Verz-Health-Check', '');

    if ($secret && $sent && hash_equals($secret, $sent)) {
        // Skip ONLY the human-check. Validation, throttling, spam rules and
        // the mail send all still run.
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

**2. Report what actually happened**, with one response header. This is what
turns a guess into a fact:

```php
return response($html)->header(
    'X-Verz-Health-Result',
    $mailWasSent ? 'accepted' : 'failed'
);
```

Apply the same four gates the WordPress plugin uses: fail closed with no
secret, `hash_equals` rather than `===`, an optional IP allowlist, and a rate
limit so a leaked secret cannot become a relay.

## Why the verdict is now a fact rather than a guess

The old check read the returned page and looked for "thank you". That is wrong
in **both** directions: a theme that prints a confirmation block
unconditionally passes a dead form, and a site that answers with a bare
redirect fails a working one.

Now the site is asked what it actually did. On WordPress the plugin watches
`wp_mail()` — the function every form plugin and almost every hand-written PHP
form ends up calling — and records the outcome against a per-submission run
token that the checker reads back. On any other platform the
`X-Verz-Health-Result` header does the same job.

That produces three genuinely different answers where there used to be one
guess:

| What the site did | Reported as |
|---|---|
| Sent the mail | **Accepted**, naming the recipient — *"the site sent the enquiry to enquiries@client.com"* |
| Tried and failed | **Failed**, with the real reason — *"SMTP connect() failed"* |
| Accepted the request and never called the mailer at all | **Failed** — *"the site accepted the submission but never attempted to send an email"* |

The third row is the failure worth building all of this for: a form that
returns a perfect thank-you page and silently drops every enquiry. It is
verified in the test suite against a fixture that returns exactly that.

Naming the recipient catches a quieter one — a form still working perfectly,
delivering to an address nobody has read in two years.

If neither contract is available (no plugin, no header), the check falls back
to matching words in the page and **labels itself unconfident**, so a guess
cannot harden into a fact.

## Does this work on sites that send via SMTP?

**Yes — and via an email API too.** The send is watched at four independent
layers, because one is not enough and the reason is worth knowing.

`wp_mail()` is a **pluggable** function: a plugin is allowed to redeclare it
and skip WordPress's own implementation entirely. That splits real sites into
two groups which behave very differently:

| Setup | What happens to `wp_mail()` | Seen by |
|---|---|---|
| **SMTP plugin** (WP Mail SMTP in SMTP mode, Post SMTP, FluentSMTP, a hand-rolled `phpmailer_init`) | Left intact; PHPMailer is reconfigured underneath it | `wp_mail` filter **and** `phpmailer_init` |
| **API sender** (SendGrid, Mailgun, Postmark, Brevo, Resend) | Often **replaced**, posting to an HTTP API with no PHPMailer at all | the outbound API call, and the form plugin's own hook |

A replacement is under no obligation to fire core's `wp_mail_succeeded` /
`wp_mail_failed`, so relying on those alone would report a perfectly healthy
form on a SendGrid site as *"never attempted to send an email"* — a false
alarm, which is the most expensive kind of wrong this system can produce.

So four layers, and the result records which ones fired:

1. **`wp_mail` filter** — core path, and well-behaved replacements that still
   call it.
2. **`phpmailer_init`** — every SMTP plugin, even one that replaced `wp_mail`
   but still uses PHPMailer.
3. **The form plugin's own action** — `wpcf7_mail_sent`,
   `wpforms_process_complete`, `gform_after_submission`,
   `ninja_forms_after_submission`, `elementor_pro/forms/new_record`.
   Independent of transport entirely.
4. **Outbound calls to known email APIs** — observed on their way past and
   **never intercepted**; the message goes exactly where it was going.

A pass names the layers that saw it (*"site plugin (wp_mail, phpmailer)"*) and
the transport where known (*"sent the enquiry to info@client.com via
api.sendgrid.com"*), so the evidence is inspectable rather than a bare tick.

And when **nothing** is observed, the failure message names all four paths that
were watched, rather than flatly asserting the site sent nothing. A site
sending by some fifth route would land there too, and saying what was checked
is what lets a human tell a genuine silent drop from an unusual mail setup.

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

## What a pass means, precisely

With the plugin or the header contract in place, a pass proves the site
**handed the message to its mail layer** — `wp_mail()` was called and did not
report an error, or the app said `accepted`. That is a genuinely stronger claim
than the old one, which only meant "the handler returned something that looked
cheerful", and it is the claim that catches a silently-dropping form.

It still does **not** prove the email landed in a human inbox. Between
`wp_mail()` succeeding and somebody reading it sit an SMTP relay, SPF/DKIM
alignment, a spam folder and a mailbox that may be full or abandoned. Proving
that end needs reading the destination mailbox, and this system has no mail
access at all.

So the remaining gap is narrow and specific: a site that accepts, calls the
mailer successfully, and still fails to deliver. Closing it means routing test
messages to a monitoring mailbox the Brain reads over IMAP and matching the
run token per submission — worth doing, and deliberately not smuggled into
this change.

Naming the recipient on every pass narrows it further in practice, because the
most common version of this failure is not a broken relay — it is a form
faithfully delivering to an address nobody has opened in two years.

## File uploads

A form with a file input used to be unsubmittable, so the check was skipped
entirely for quote and application forms — often the highest-value form on the
site. Both paths now attach a generated throwaway file: a 1×1 PNG, or a minimal
one-page PDF when the field's `accept` or name suggests a document. Generated
in memory rather than committed as binary fixtures.
