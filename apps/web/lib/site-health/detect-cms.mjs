/**
 * What is this site built on, and therefore how should its form be tested?
 *
 * WHY THIS EXISTS. The form checker already special-cased Contact Form 7,
 * because CF7 does not accept a plain POST to the page and answers its own
 * REST endpoint with a status WORD rather than HTML to be guessed at. That was
 * the first platform-specific branch and it will not be the last: a Shopify
 * contact form, a Laravel app and a WordPress site fail differently, need
 * different requests, and offer different ways for Verz to authorise its own
 * monitor. Guessing per-site by hand does not scale past a dozen sites.
 *
 * EVIDENCE, NEVER A BARE VERDICT. Every answer carries the strings that
 * produced it, and confidence is three states rather than a boolean:
 *
 *   confirmed  a marker only that platform emits (a wp-json link header, a
 *              Shopify CDN host, a generator meta tag)
 *   likely     a weaker signal that several platforms share (a cookie name, a
 *              path convention)
 *   unknown    nothing recognisable, which is a real and common answer for a
 *              hand-built site and must not be dressed up as "custom"
 *
 * The reason for the split is this repo's most expensive recurring failure: a
 * confident wrong answer costs more than an honest "I do not know", because
 * nobody re-checks the first one. `detected from` is rendered in the console
 * so a human can disagree with it.
 *
 * NOTHING HERE IS A SECURITY BOUNDARY. It reads a public page the way any
 * browser does, to decide which testing strategy to offer. A site that hides
 * its platform simply reports unknown and falls back to the generic path.
 */

const TIMEOUT_MS = 10_000;
const UA = "VerzCompanyBrain-HealthCheck/1.0 (+admin console)";

function withTimeout(promise, ms = TIMEOUT_MS) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("timed out")), ms)),
  ]);
}

/**
 * Platform fingerprints, ordered most-specific first.
 *
 * `strong` markers are ones only that platform emits. `weak` markers are
 * suggestive but shared — a `laravel_session` cookie is strong, but
 * `X-Powered-By: PHP` says nothing on its own.
 */
const FINGERPRINTS = [
  {
    cms: "shopify",
    label: "Shopify",
    strong: [
      [/cdn\.shopify\.com/i, "cdn.shopify.com asset host"],
      [/Shopify\.theme|window\.Shopify/i, "Shopify JavaScript global"],
      [/\/cdn\/shop\//i, "Shopify /cdn/shop/ asset path"],
    ],
    weak: [[/x-shopid/i, "x-shopid response header"]],
  },
  {
    cms: "wordpress",
    label: "WordPress",
    strong: [
      [/\/wp-content\//i, "/wp-content/ asset path"],
      [/\/wp-includes\//i, "/wp-includes/ asset path"],
      [/<link[^>]+rel=["']https:\/\/api\.w\.org\/["']/i, "wp-json API link tag"],
      [/name=["']generator["'][^>]+WordPress/i, "generator meta tag"],
    ],
    weak: [[/wp-json/i, "wp-json reference"]],
  },
  {
    cms: "wix",
    label: "Wix",
    strong: [
      [/static\.parastorage\.com|wix\.com\/website/i, "Wix asset host"],
      [/X-Wix-Request-Id/i, "X-Wix-Request-Id header"],
    ],
    weak: [],
  },
  {
    cms: "squarespace",
    label: "Squarespace",
    strong: [[/static1\.squarespace\.com|squarespace\.com\/universal/i, "Squarespace asset host"]],
    weak: [[/Squarespace/i, "Squarespace reference"]],
  },
  {
    cms: "webflow",
    label: "Webflow",
    strong: [[/name=["']generator["'][^>]+Webflow/i, "generator meta tag"]],
    weak: [[/webflow\.js|w-webflow/i, "Webflow asset naming"]],
  },
  {
    cms: "drupal",
    label: "Drupal",
    strong: [
      [/name=["']generator["'][^>]+Drupal/i, "generator meta tag"],
      [/\/sites\/default\/files\//i, "Drupal file path"],
    ],
    weak: [[/drupal-settings-json|Drupal\.settings/i, "Drupal settings blob"]],
  },
  {
    cms: "joomla",
    label: "Joomla",
    strong: [[/name=["']generator["'][^>]+Joomla/i, "generator meta tag"]],
    weak: [[/\/media\/jui\/|option=com_/i, "Joomla path convention"]],
  },
  {
    cms: "magento",
    label: "Magento",
    strong: [[/\/static\/version\d+\/frontend\/|Magento_/i, "Magento static path"]],
    weak: [[/mage\/|magento/i, "Magento reference"]],
  },
  {
    cms: "laravel",
    label: "Laravel",
    // Laravel renders whatever the developer wrote, so there is no HTML
    // marker to find. The session and CSRF cookies are the only reliable
    // tell, and they only appear once the app starts a session — which is why
    // this can legitimately come back "unknown" on a Laravel site.
    strong: [
      [/laravel_session/i, "laravel_session cookie"],
      [/XSRF-TOKEN/i, "XSRF-TOKEN cookie"],
    ],
    weak: [[/csrf-token/i, "csrf-token meta tag"]],
  },
];

/** WordPress form plugins, which decide how a submission has to be shaped. */
const FORM_PLUGINS = [
  [/wpcf7|contact-form-7/i, "contact_form_7", "Contact Form 7"],
  [/wpforms/i, "wpforms", "WPForms"],
  [/gform_wrapper|gravity_form|gforms/i, "gravity_forms", "Gravity Forms"],
  [/elementor-form/i, "elementor", "Elementor Pro Forms"],
  [/ninja-forms|nf-form/i, "ninja_forms", "Ninja Forms"],
  [/hs-form|hsforms/i, "hubspot", "HubSpot Forms"],
];

/** reCAPTCHA, hCaptcha, Turnstile — kept in step with full-check.mjs. */
function captchaIn(html) {
  if (/g-recaptcha|grecaptcha|recaptcha/i.test(html)) return "reCAPTCHA";
  if (/h-captcha|hcaptcha/i.test(html)) return "hCaptcha";
  if (/cf-turnstile|turnstile/i.test(html)) return "Turnstile";
  return null;
}

/**
 * How should a form on this platform be submitted, and can Verz authorise its
 * own monitor past the CAPTCHA?
 *
 * This is the part that turns a detected platform into a decision, and it is
 * deliberately conservative: a platform Verz cannot install code on gets
 * "no exemption available", not a hopeful guess.
 */
function strategyFor(cms, formPlugins) {
  if (cms === "wordpress") {
    // v2 intercepts the CAPTCHA VERIFICATION CALL rather than hooking each
    // plugin, so which form plugin is running no longer decides whether the
    // exemption works. The detected plugin is still named, because it is
    // useful context, not a caveat.
    const named = formPlugins.map((p) => p.label).join(" and ");
    return {
      exemption: "wordpress-mu-plugin",
      canExempt: true,
      note: named
        ? `Install verz-health-check.php (v2). It exempts every form plugin at once, including ${named}.`
        : "Install verz-health-check.php (v2). It exempts every form plugin at once. No known form plugin was detected here, so the form may be hand-built or loaded by JavaScript.",
    };
  }
  if (cms === "laravel") {
    return {
      exemption: "laravel-middleware",
      canExempt: true,
      note: "Verz controls this codebase, so the same secret-header exemption can be added as middleware, plus one response header to report the outcome — see docs/SITE_HEALTH_FORM_TESTING.md.",
    };
  }
  if (cms === "shopify") {
    return {
      exemption: null,
      canExempt: false,
      note: "Shopify does not allow server-side code, so no exemption can be installed. A form with no CAPTCHA can still be submitted directly; one with a CAPTCHA can only be render-checked.",
    };
  }
  if (cms === "unknown") {
    return {
      exemption: "custom-header",
      // Not recognised is not the same as not exemptable: a hand-built PHP app
      // is the case where Verz most likely DOES own the code.
      canExempt: true,
      note: "Platform not recognised — often a hand-built PHP app. If Verz owns this codebase, the exemption is a secret-header check plus one `x-verz-health-result` response header; see docs/SITE_HEALTH_FORM_TESTING.md. Otherwise the generic POST path still applies.",
    };
  }
  return {
    exemption: "custom-header",
    canExempt: true,
    note: `No drop-in exemption exists for ${cms}, but if Verz has code access the same secret-header check and \`x-verz-health-result\` response header work on any platform. Without it, a form with no CAPTCHA can still be submitted directly and a protected one can only be render-checked.`,
  };
}

/**
 * @typedef {object} CmsDetection
 * @property {boolean} ok
 * @property {number | null} [status]
 * @property {string} [url]
 * @property {string} cms
 * @property {string} label
 * @property {string} confidence
 * @property {string[]} evidence
 * @property {Array<{key: string, label: string}>} formPlugins
 * @property {string | null} captcha
 * @property {{exemption: string | null, canExempt: boolean, note: string}} strategy
 * @property {string} [error]
 */

/**
 * Identify the platform behind a URL.
 *
 * The return type is spelled out as a @typedef rather than left as `object`,
 * for the same reason `fullCheck` carries its JSDoc: this file is plain .mjs
 * so raw Node can load it for the nightly script, and TypeScript reads a bare
 * `object` as having no properties at all — which fails every real caller in
 * the Next build while the script itself runs fine.
 *
 * @param {string} url a page URL, or a bare domain
 * @returns {Promise<CmsDetection>}
 */
export async function detectCms(url) {
  const target = /^https?:\/\//i.test(url) ? url : `https://${url}`;

  let html = "";
  let headerBlob = "";
  let status = null;
  let finalUrl = target;
  try {
    const res = await withTimeout(fetch(target, { headers: { "user-agent": UA }, redirect: "follow" }));
    status = res.status;
    finalUrl = res.url || target;
    // Headers and cookies carry the only Laravel and Shopify tells, so they
    // are searched alongside the body rather than after it.
    headerBlob = [...res.headers.entries()].map(([k, v]) => `${k}: ${v}`).join("\n");
    html = await withTimeout(res.text());
  } catch (err) {
    return {
      ok: false,
      cms: "unknown",
      label: "Unreachable",
      confidence: "unknown",
      evidence: [],
      formPlugins: [],
      captcha: null,
      strategy: strategyFor("unknown", []),
      error: `could not load the page: ${err && err.message ? err.message : err}`,
    };
  }

  const haystack = `${headerBlob}\n${html}`;

  let best = null;
  for (const fp of FINGERPRINTS) {
    const strong = fp.strong.filter(([re]) => re.test(haystack)).map(([, why]) => why);
    const weak = fp.weak.filter(([re]) => re.test(haystack)).map(([, why]) => why);
    if (!strong.length && !weak.length) continue;
    const candidate = {
      cms: fp.cms,
      label: fp.label,
      confidence: strong.length ? "confirmed" : "likely",
      evidence: strong.length ? strong : weak,
    };
    // First match wins at equal strength, and FINGERPRINTS is ordered
    // most-specific first: a Shopify store also serves pages that mention
    // "wp-content" if a blog was migrated badly, and Shopify's own markers
    // are the more reliable of the two.
    if (!best || (best.confidence !== "confirmed" && candidate.confidence === "confirmed")) {
      best = candidate;
    }
  }

  const detected = best ?? { cms: "unknown", label: "Not recognised", confidence: "unknown", evidence: [] };

  const formPlugins = FORM_PLUGINS.filter(([re]) => re.test(html)).map(([, key, label]) => ({ key, label }));

  return {
    ok: true,
    status,
    url: finalUrl,
    cms: detected.cms,
    label: detected.label,
    confidence: detected.confidence,
    evidence: detected.evidence,
    formPlugins,
    captcha: captchaIn(html),
    strategy: strategyFor(detected.cms, formPlugins),
  };
}

/**
 * Is the monitoring exemption actually installed and working on this site?
 *
 * THIS IS THE POINT OF THE WHOLE FILE. "All set" printed from configuration is
 * a claim; this is the check. It asks the site's own plugin, with the real
 * secret, and reports which of the four things that must be true actually are:
 * the plugin is present, it recognises this secret, it is on a platform we can
 * exempt, and the site's form plugin is one the exemption covers.
 *
 * Same lesson as the Lark mention gate, which shipped refusing everything and
 * looked like a working fix: test the case it is supposed to LET THROUGH,
 * against production, before believing it.
 *
 * @param {string} url
 * @param {string | null} secret
 * @returns {Promise<{ok: boolean, stage: string, detail?: string, warning?: string | null, plugin?: string | null, ipLocked?: boolean, testKeys?: boolean, activePlugins?: string[]}>}
 */
export async function verifyExemption(url, secret) {
  // THE PLUGIN LIVES UNDER THE WORDPRESS INSTALL, NOT AT THE ORIGIN. A site at
  // `wp.verzinc.com/live_beacons` serves its REST API at
  // `.../live_beacons/wp-json/…`; probing the origin would 404 and be reported
  // as "plugin not installed" on a site where it is installed perfectly.
  const origin = (() => {
    try {
      const u = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
      const base = u.pathname.replace(/\/+$/, "");
      return u.origin + base;
    } catch {
      return null;
    }
  })();
  if (!origin) return { ok: false, stage: "url", detail: "that is not a URL this can probe" };
  if (!secret) {
    return {
      ok: false,
      stage: "secret",
      detail: "No SITE_CHECK_FORM_SECRET is set on this system, so nothing can be verified and no protected form can be submitted.",
    };
  }

  const endpoint = `${origin}/wp-json/verz-health/v1/status`;
  try {
    const res = await withTimeout(
      fetch(endpoint, { headers: { "user-agent": UA, "x-verz-health-check": secret } })
    );
    if (res.status === 404) {
      // TWO VERY DIFFERENT 404s, AND WORDPRESS TELLS THEM APART FOR US.
      //
      //   rest_no_route  WordPress itself: no such route is registered, so
      //                  the plugin never loaded. The file is absent, empty,
      //                  truncated, or not directly inside mu-plugins.
      //   not_found      OUR plugin, refusing a caller it does not recognise
      //                  — it is loaded and running, and the secret is wrong.
      //
      // Reporting both as "not installed, or wrong secret" sent people to
      // check the wrong thing: an installed-but-empty file reads as a key
      // mismatch, and a key mismatch reads as a missing file.
      const body = await res.json().catch(() => null);
      if (body && body.code === "rest_no_route") {
        return {
          ok: false,
          stage: "plugin",
          detail:
            "WordPress says no such route exists, which means verz-health-check.php is not being loaded. The file must sit DIRECTLY in wp-content/mu-plugins/ (not a subfolder), and must not be empty — an interrupted upload leaves a 0-byte file that looks installed. Re-upload it, overwriting, then check again.",
        };
      }
      return {
        ok: false,
        stage: "secret",
        detail:
          "The plugin is installed and running, and refused this system's key — so VERZ_HEALTH_SECRET in that site's wp-config.php does not match. Generate a new key here and paste it in again.",
      };
    }
    if (!res.ok) {
      return { ok: false, stage: "plugin", detail: `The site answered HTTP ${res.status} rather than the status endpoint.` };
    }
    const json = await res.json().catch(() => null);
    if (!json || json.ok !== true) {
      return { ok: false, stage: "plugin", detail: "The endpoint responded but not in the expected shape." };
    }

    const active = Object.entries(json.forms || {})
      .filter(([, on]) => on)
      .map(([k]) => k);

    // v2 exempts at the CAPTCHA-verification layer rather than per plugin, so
    // coverage stopped being a per-plugin question. An OLDER v1 plugin still
    // reports no `universal` flag, and for those the per-plugin warning is
    // still the truth — an out-of-date install must not inherit v2's
    // assurances.
    const universal = json.universal === true;
    const uncoveredNames = active.filter((k) => k !== "contact_form_7" && k !== "wpforms");

    return {
      ok: true,
      stage: "ready",
      plugin: json.plugin ?? null,
      universal,
      ipLocked: Boolean(json.ip_locked),
      activePlugins: active,
      // Installed and recognised is NOT automatically "every form here can be
      // tested" — saying "all set" over a form nothing can submit is the exact
      // false green this endpoint exists to prevent.
      warning: universal
        ? null
        : uncoveredNames.length
          ? `An OLDER version of the plugin (v${json.plugin ?? "1"}) is installed, and this site runs ${uncoveredNames.join(", ")}, which that version does not cover. Update to v2, which exempts every form plugin at once.`
          : `An older version of the plugin (v${json.plugin ?? "1"}) is installed. It works for Contact Form 7 and WPForms only; v2 covers every form plugin.`,
    };
  } catch (err) {
    return {
      ok: false,
      stage: "network",
      detail: `Could not reach ${endpoint}: ${err && err.message ? err.message : err}`,
    };
  }
}
