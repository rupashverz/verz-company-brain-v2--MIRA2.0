/**
 * THE MAINTENANCE PACKAGE BROCHURES, AS KNOWLEDGE DOCUMENTS.
 *
 * Three client-facing brochures — WordPress, Shopify, Custom — turned into
 * three `knowledge_documents` rows so MIRA can answer "what does the Compliance
 * plan cost" without a person opening a PDF.
 *
 * ── WHY THIS EXISTS AT ALL: THE PRICES WERE NEVER IN THE CORPUS ─────────────
 *
 * The Lark Wiki SOP "Packages & Pricelists" is already ingested (19.7 KB) and
 * reads as though it covers this. It does not. Its plan table is a **bitable
 * embed** — table `tblX6387vuVq7QeZ` in base `BIagbMbjcafnPzsV7eClY4eLg17` —
 * and `sync-lark-wiki.mjs` writes the tag, not the rows behind it. Read that
 * base directly (2026-09-01) and it holds three records whose only real payload
 * is a PDF ATTACHMENT each. So the corpus had every add-on price —
 * troubleshooting $600, onboarding $600/$1,000, WAF $300 — and not one package
 * tier.
 *
 * That is the failure this repo keeps naming: a document that reads as current
 * and complete because nothing on it says otherwise. Anyone asking MIRA "how
 * much is the WordPress Compliance plan" got an answer assembled from the
 * add-on table, or nothing.
 *
 * ── ONE DOCUMENT PER PLATFORM, NOT ONE COMBINED ONE ─────────────────────────
 *
 * WordPress has Basic / Optimize / Compliance / Secure. Shopify has Lite /
 * Core / Pro. They share two price points ($100 and $150 a month) and share no
 * tier names. A single document mixing them is a machine that answers "the Pro
 * plan is $300" to a question about a WordPress site, and it would read as
 * correct. Separate documents make the platform part of what got retrieved.
 *
 * Each document instead opens by naming the other two, so a question that does
 * not say which platform retrieves a document that knows it is not the only one.
 *
 * ── NUMBERS APPEAR ONCE ─────────────────────────────────────────────────────
 *
 * No summary/comparison document, deliberately. It would be a fourth copy of
 * eight prices, and the copy nobody updates. Lexical search already ranks all
 * three of these on "maintenance package price" — they each carry the phrase —
 * so the generic question retrieves the whole set without a router row.
 *
 * ── DISAGREEMENTS ARE RECORDED, NOT RESOLVED ────────────────────────────────
 *
 * The Custom brochure sells 25 man-hours for $1,500. Every other source Verz
 * has — both other brochures, and the wiki price list — says 30 hours for
 * $1,500. Reconciling that here would be inventing a decision nobody made, so
 * each document states its own brochure's figure and says plainly where it
 * conflicts. MIRA answering "the two brochures disagree, check with the renewal
 * team" is a right answer; picking one silently is a wrong one that looks right.
 *
 * ── PUBLISHED COMPANY-WIDE, OWNED BY MAINTENANCE ────────────────────────────
 *
 * `department_key = 'maintenance'` (the renewal and support teams own the
 * brochures) with `shared_at` set, because these are the documents Verz hands to
 * clients — there is nothing in them a colleague in Sales may not read, and
 * Sales is who gets asked the price. See `department_row_visible()` (0123):
 * published wins over membership.
 */

export type PackageBrochure = {
  /** Stable identity. `(source, source_url)` is the upsert key — 0052. */
  slug: string;
  docType: string;
  title: string;
  tags: string[];
  content: string;
};

/**
 * `source_url` is an identity, not a link. These brochures have no canonical
 * URL: two of the three live only as PDF attachments on a Lark base record and
 * the third lives nowhere online at all. A stable opaque string is honest about
 * that, and the console never renders this column as an anchor. The real
 * provenance is written into each document body where a person can read it.
 *
 * `source` is `manual` rather than a new connection key. 0123's trigger takes
 * `department_key` from the `connections` row named by `source` and leaves a
 * non-connection source alone — which is the documented path for a document a
 * person adds rather than a sync brings in, and the path this seeder needs in
 * order to assign ownership itself.
 */
export const BROCHURE_SOURCE = "manual";
export const brochureSourceUrl = (slug: string) => `brochure:maintenance/${slug}`;

const SHARED_TAGS = [
  "maintenance",
  "maintenance package",
  "packages",
  "pricing",
  "brochure",
  "renewal",
];

export const PACKAGE_BROCHURES: PackageBrochure[] = [
  {
    slug: "wordpress",
    docType: "policy",
    title:
      "WordPress Website Maintenance Packages and Prices — Basic, Optimize, Compliance, Secure",
    tags: [
      ...SHARED_TAGS,
      "wordpress",
      "wp",
      "cms",
      "basic",
      "optimize",
      "compliance",
      "secure",
      "pdpa",
      "service credits",
    ],
    content: `# WordPress / CMS Website Maintenance Packages — Verz Design

**Platform: WordPress and other CMS websites.** Verz sells maintenance on three
platforms and the plans do NOT match each other. If the website is a **Shopify**
store, see "Shopify Store Maintenance Packages and Prices — Lite, Core, Pro"
instead. If it is a **custom-built** website (custom PHP framework, not a CMS),
see "Custom Website Maintenance — Custom Annual Warranty and Service Credits".
Verz **no longer offers maintenance for Magento** sites and recommends moving
them to Shopify.

**Source of record:** the client brochure "Verz Design Maintenance Package —
WordPress" (14 pages, foreword by Henry Ng, Managing Director). It is attached
to the "Wordpress Package 2025" record in the Package Plans base embedded in the
Lark Wiki page "Packages & Pricelists". Always send clients the latest brochure;
if unsure which is current, confirm internally before sharing.

**All prices are in SGD and are before GST.**

## Four tiers

There are exactly four WordPress maintenance tiers. Each one includes everything
in the tier below it.

| Tier | Per month | Billed annually |
|---|---|---|
| Basic | SGD 100 | SGD 1,200 |
| Optimize | SGD 150 | SGD 1,800 |
| Compliance (**recommended**) | SGD 200 | SGD 2,400 |
| Secure | SGD 250 | SGD 3,000 |

## The difference between one tier and the next

Asked as a comparison — "what is the difference between Optimize and
Compliance", "should we upgrade from Basic" — the step up is:

- **Basic → Optimize** adds performance and protection: WAF, uptime
  monitoring, Google Speed Test optimisation, and reporting twice a year
  instead of once.
- **Optimize → Compliance** adds the PDPA work: 2FA, data collection
  practices, incident management, access control, activity log, plus a PDPA
  compliance report and a vulnerability assessment report each year. This is
  the difference that matters for a client holding personal data.
- **Compliance → Secure** does not add new categories; it adds FREQUENCY and
  CSA. The PDPA and vulnerability reports go from annual to twice a year, an
  incident report is included, and Verz commits to 80% of the CSA standard —
  the last only if Verz manages the domain and hosting.

## What every plan includes, at every tier

- Assurance of meeting the original system functionality specifications
- SPAM filtering
- Mobile responsive fixes
- Standard troubleshooting for any issues
- Support for compatibility issues with common devices
- Log files cleaning
- Password reset
- Malware scan and fixing, if any
- Google reCAPTCHA
- Image usage guidance — help clarifying image use and licensing queries,
  including replacement support within plan hours if needed

## Basic — SGD 100/month, billed annually at SGD 1,200

- PHP and MySQL version upgrade
- WordPress or CMS version upgrade
- 1 x plugin upgrade
- 1 x maintenance report (annually)

Essential maintenance and security for a site that needs a reliable, steady
online presence. Keeps the site secure, functional and up to date without
unnecessary complexity. The cost-effective choice.

## Optimize — SGD 150/month, billed annually at SGD 1,800

Everything in Basic, plus:

- Web Application Firewall (WAF)
- Uptime monitoring
- Google Speed Test and optimisation
- 2 x maintenance report (every 6 months)
- 1 x Google Speed Test report (annually)

Balances security, performance and optimisation. Aimed at sites where speed and
SEO matter, including anything running Pay-Per-Click campaigns.

## Compliance — SGD 200/month, billed annually at SGD 2,400 — RECOMMENDED

Everything in Optimize, plus PDPA compliance items:

1. 2FA data protection
2. Personal data collection practices (privacy policy, consent mechanism, data
   retention)
3. Incident management handling (16 hours)
4. Authorised access control (personal data inventory)
5. Activity log

Plus:

- 2 x Google Speed Test report (every 6 months)
- 1 x PDPA compliance report (annually)
- 1 x vulnerability assessment report (annually)

For businesses that handle sensitive data and need both robust security and
legal compliance. This is the tier the brochure marks as recommended.

## Secure — SGD 250/month, billed annually at SGD 3,000

Everything in Compliance, plus:

- 1 x incident report
- CSA compliance update — meeting 80% of the Cyber Security Agency of
  Singapore's compliance standards, **only if the domain and hosting are managed
  by Verz Design**
- 2 x PDPA compliance report (every 6 months)
- 2 x vulnerability assessment report (every 6 months)

Top-tier protection and regulatory adherence for businesses that prioritise it.

## Loyalty promotion

10% discount on a 2-year renewal, for existing customers.

## Why the brochure argues maintenance is necessary

The pitch is built on PDPA. Singapore's Personal Data Protection Act governs how
personal data is collected, used and protected, and compliance is a legal
requirement for any business operating in Singapore, not an optional extra. The
seven key areas of maintenance the brochure maps to PDPA compliance are: risk
management, security configuration, security testing, personal data inventory,
incident management, access control, and audit logs.

The three consequences it names for not maintaining a site:

1. **Failure to comply with PDPA** — legal penalties and reputational damage.
2. **Deteriorating user experience** — an outdated, unoptimised site degrades in
   performance, fails Google Speed Test requirements, and loses SEO ranking.
3. **The cost of downtime** — troubleshooting and recovery after an attack or
   failure costs far more than preventative maintenance, on top of lost revenue.

## Service credits (WordPress brochure)

Maintenance covers keeping the site secure, updated and optimised. Work beyond
routine maintenance — design updates, new features — is bought separately as
**service credits**, which are prepaid hours.

| Plan | Price | Billing | Validity |
|---|---|---|---|
| 10-hour service credit | SGD 100/month (SGD 600 total) | Billed every 6 months | Valid 6 months |
| 30-hour service credit | SGD 125/month (SGD 1,500 total) | Billed annually | Valid 12 months |

Service credits can be used for: content updates, editing page layout,
duplicating page templates, uploading PDFs or images, adding or editing blog
modules, adding or editing online forms, adding or editing new templates,
installing a plugin, and adding a simple module.

Both plans have a minimum of 1 hour usage per request. Support is available
during regular working hours, Monday to Friday, 9am to 6pm. Prices do not
include GST.

Note for internal use: the Lark Wiki "Packages & Pricelists" page draws a
sharper line than the brochure does — **known work is a service credit, an
unknown problem is troubleshooting** — and troubleshooting (website down, forms
not working, login/email/payment gateway issues, malware, performance, SSL) is
charged separately from $600. Quote the wiki, not the brochure, when a client
asks whether a broken thing comes out of their credits.

## Frequently asked questions (from the brochure)

**What happens after I sign up for the maintenance package?**
Verz reviews the website in detail and provides an initial analysis report
highlighting issues and opportunities. After the updates and fixes, the client
receives a final maintenance report comparing the before and after states.

**Will my website experience downtime during maintenance?**
Updates are scheduled to minimise downtime. Critical updates are typically done
during off-peak hours (but still working hours), after discussing with the
client.

**Can I switch between packages after signing up?**
Yes — a package can be upgraded at any time. The client contacts support to
discuss options.

**Can Verz maintain a website it did not build?**
Yes, but there is an **on-boarding fee**, because Verz programmers need to
understand the code and perform a one-time check. (The wiki price list puts that
at $1,000 one-time for a third-party website, and $600 one-time for a Verz-built
website that has been without maintenance for more than 6 months.)

**Do I need to use Verz-recommended hosting?**
It is recommended, to ensure PDPA compliance, data protection and server
security. A client can sign up with an external host, but it becomes their
responsibility to ensure that host's data protection and security standards are
met.

**Does a third-party programmer affect the maintenance package?**
Verz must be informed **before** a third-party programmer works on the website,
so changes can be monitored, the work optimised, and the site protected
afterwards. Coordination is what keeps the package effective.

## Contact

Renewals: renewal@verzdesign.com — +65 6817 4604
`,
  },

  {
    slug: "shopify",
    docType: "policy",
    title: "Shopify Store Maintenance Packages and Prices — Lite, Core, Pro",
    tags: [
      ...SHARED_TAGS,
      "shopify",
      "ecommerce",
      "e-commerce",
      "lite",
      "core",
      "pro",
      "store",
      "service credits",
    ],
    content: `# Shopify Store Maintenance Packages — Verz Design

**Platform: Shopify stores only.** Verz sells maintenance on three platforms and
the plans do NOT match each other — Shopify tiers are Lite / Core / Pro, and
there is no Shopify equivalent of the WordPress "Compliance" or "Secure" tier.
For a WordPress or other CMS site, see "WordPress Website Maintenance Packages
and Prices — Basic, Optimize, Compliance, Secure". For a custom-built website,
see "Custom Website Maintenance — Custom Annual Warranty and Service Credits".
Verz **no longer offers maintenance for Magento** and recommends moving those
stores to Shopify.

**Source of record:** the client brochure "Verz Shopify Brochure_03092026.pdf",
attached to the "Shopify Packages 2026" record in the Package Plans base
embedded in the Lark Wiki page "Packages & Pricelists". Verz is a Shopify Agency
Partner and Expert Developer. Positioning line: *Stability. Performance. Revenue
Protection.*

**All prices are in SGD and are before GST.**

## Three tiers

There are exactly three Shopify maintenance tiers. Each includes everything in
the tier below it.

| Tier | Per month | Billed annually |
|---|---|---|
| Lite | SGD 100 | SGD 1,200 |
| Core | SGD 150 | SGD 1,800 |
| Pro | SGD 300 | SGD 3,600 |

Note the gap: Shopify Pro is SGD 300/month, which is higher than the top
WordPress tier (Secure, SGD 250/month). Do not quote WordPress prices for a
Shopify store.

## What every plan includes, at every tier

- **Store backup** — themes, products and orders. **Third-party app data is not
  included in backups.**
- **24/7 uptime monitoring** — continuous oversight to detect disruptions early.
- **Technical troubleshooting and bug resolution** — fixing issues before they
  escalate. Support is available during regular working hours, Monday to Friday,
  9am to 6pm.

## Lite — SGD 100/month, billed annually at SGD 1,200

- 1 x basic e-commerce flow check
- 1 x app updates
- 1 x light app housekeeping
- Routine store health check
- Annual maintenance report

Best for stable stores needing structured upkeep. Choose Lite if the store has
minimal customisation, traffic volume is stable, and the client needs essential
monitoring and preventive checks.

## Core — SGD 150/month, billed annually at SGD 1,800

Everything in Lite, plus:

- 2 x app updates
- 2 x deep app housekeeping
- 2 x Google speed optimisation
- 2 x SEO health scan and fix (**capped at 3 hours**)
- Bi-annual maintenance report

Ideal for growing stores with increasing operational demand. Choose Core if the
client runs regular campaigns or promotions, uses multiple apps or semi-custom
themes, or if performance and SEO affect their revenue.

## Pro — SGD 300/month, billed annually at SGD 3,600

Everything in Core, plus:

- API integration maintenance
- 2 x app and theme updates
- 2 x performance review
- 2 x SEO health scan and fix (**capped at 6 hours**)
- 2 x Shopify Flow alerts setup
- 4 x select custom section

Designed for businesses that cannot afford operational disruption. Choose Pro if
the store relies on integrations (ERP, CRM, API), uses Shopify Flow or
automation, or if downtime would directly hit revenue.

## Why a Shopify store still needs maintenance

Shopify secures its own platform, not the client's store. Themes update, apps
change independently, and Shopify enhances the platform regularly — and because
the store processes transactions in real time, small disruptions cost revenue.
Risks an unmonitored store carries:

- **Checkout disruptions** — app or script conflicts stopping customers
  completing purchases.
- **Performance decline** — unused code and outdated components reducing speed
  and conversion rate.
- **Integration failures** — payment gateways, ERP, CRM or tracking breaking
  silently after updates.
- **Data exposure or loss** — Shopify does not automatically restore theme
  configurations or app settings.
- **Hidden technical conflicts** — small compatibility issues compounding over
  time.

The three pillars Verz sells against those: backup and recovery safeguard;
revenue and functionality protection (monitoring and testing checkout, payment
gateways, integrations and tracking); performance and technical housekeeping
(updating components, removing redundant scripts, checking compatibility,
optimising performance).

## Service credits (Shopify brochure)

Enhancement beyond preventive maintenance is bought as prepaid service credits.

| Plan | Price | Billing | Validity |
|---|---|---|---|
| 10-hour credit plan | SGD 100/month | Billed every 6 months | Valid 6 months |
| 30-hour credit plan | SGD 125/month | Billed annually | Valid 12 months |

The Shopify brochure prints the monthly figures but not the totals. The
WordPress brochure and the Lark Wiki price list both give the same plans as
**SGD 600 for 10 hours over 6 months** and **SGD 1,500 for 30 hours over 12
months**, which is what the monthly figures multiply out to.

Shopify service credits can be used for: content updates, page layout
adjustments, template duplication, app installation and configuration, adding or
editing blog modules, basic module additions, image and document uploads, form
adjustments, and basic Liquid or CSS modifications.

## Frequently asked questions (from the brochure)

**Why do I need a plan if Shopify already handles hosting and security?**
Shopify secures its platform, not the store. Themes, apps, custom scripts, the
checkout flow and integrations still break after updates. Maintenance keeps the
storefront functioning, loading fast, and converting.

**What is included in the SEO health check?**
A scan for missing ALT text, duplicate titles, broken links, slow-loading
scripts, meta issues, and basic indexing red flags, summarised in the
maintenance report. **Fixing SEO issues is not included** — Verz advises and
loops in the Digital Marketing team if deeper improvements are needed.

**Does the plan include new features or page redesigns?**
No. Feature additions, redesigns, new sections and new pages fall under service
credits. Maintenance is strictly stability, fixes and optimisation.

**If an app or integration breaks after a Shopify update, do you fix it?**
Yes, if it is within Shopify's ecosystem and the fix is troubleshooting, error
analysis, or minor code adjustment. If the fault is with a third-party ERP/CRM
provider, Verz investigates and supplies logs, but that vendor must fix their
end.

**Will maintenance improve my sales or SEO rankings?**
It improves stability, speed, user experience and technical SEO health — the
foundations for conversion. It does not replace SEO or marketing campaigns.
Keyword research, content, ads and CRO are the Digital Marketing team's.

**What is the difference between bug-fixing and new development?**
Bug-fixing is something that previously worked and is now broken — covered by
maintenance. New development is a capability that never existed (new sections,
new logic, new layouts) — not covered; simple cases can come out of service
credits, and the support team should be checked with first.

## Contact

Renewals: renewal@verzdesign.com — +65 6817 4604
56 Kallang Pudding Road 07-05/09, Level 7, HH@Kallang, Singapore 349328
verzdesign.com
`,
  },

  {
    slug: "custom",
    docType: "policy",
    title:
      "Custom Website Maintenance — Custom Annual Warranty and Service Credits",
    tags: [
      ...SHARED_TAGS,
      "custom",
      "custom website",
      "custom php",
      "warranty",
      "annual warranty",
      "web maintenance",
      "service credits",
    ],
    content: `# Custom Website Maintenance — Verz Design

**Platform: custom-built websites** — built on a custom PHP framework rather
than a CMS or Shopify. For a WordPress or other CMS site, see "WordPress Website
Maintenance Packages and Prices — Basic, Optimize, Compliance, Secure". For a
Shopify store, see "Shopify Store Maintenance Packages and Prices — Lite, Core,
Pro".

**Source of record:** the client brochure "Verz Design Maintenance Package —
Custom". Unlike the WordPress and Shopify brochures, this one is **not attached
to the Package Plans base** in the Lark Wiki and carries no version date, so
treat it as the oldest of the three and confirm current terms with the renewal
team before quoting.

## There is only ONE custom maintenance tier

This is the difference staff most often get wrong. WordPress has four named
tiers and Shopify has three. **Custom has one**: the Custom Annual Warranty.
There is no Basic/Optimize/Compliance/Secure equivalent and no Lite/Core/Pro
equivalent for custom sites. What varies on a custom engagement is the **service
credits** bought alongside the warranty, and there are three of those options.

## Custom Annual Warranty — duration 12 months

**The brochure prints no price for the warranty itself.** It is quoted per
project. Do not invent a figure; ask the renewal team.

What it covers:

- Assurance of meeting the original functionality specifications
- **Unlimited** bug fixing, on both frontend and backend
- **Unlimited** support on compatibility issues with common devices
- **Unlimited** email ticket support
- A dedicated maintenance team for the customer
- Any compatibility issues with third-party APIs and plugins, within Verz's
  capability and limits
- Security patches for the custom PHP framework, reviewed and updated
  **half-yearly**, within Verz's capability and limits
- Version and plugin upgrades — Verz reviews and updates to the stable,
  compatible version **half-yearly**
- Troubleshooting of the website

Note what is NOT in that list, versus the WordPress plans: no PDPA compliance
items, no vulnerability assessment reports, no CSA compliance, no WAF, no uptime
monitoring, no Google Speed Test optimisation, no scheduled maintenance report.
A custom-site client who asks for those is asking for something outside the
warranty.

## Service credits — the recommended add-on

Service credits can be used for **any service Verz Design provides, including
change requests**. Three options:

| Option | Price | Validity |
|---|---|---|
| 10 man-hours | SGD 600 | 6 months |
| 25 man-hours | SGD 1,500 | 12 months |
| Customised package | SGD 500 per man-day | Quoted per engagement |

**Known discrepancy — flag it, do not resolve it.** This brochure sells the
$1,500 credit plan as **25 man-hours**. Every other Verz source says **30
hours** for the same $1,500: the WordPress brochure, the Shopify brochure, and
the Lark Wiki "Packages & Pricelists" add-on table. This brochure is undated and
appears to be the oldest of the three, so 30 hours is more likely to be current,
but nobody has recorded a decision. **Confirm with the renewal team before
quoting a custom client either figure.**

## Terms and conditions

- The web maintenance packages are valid **only for websites originally
  developed by Verz**. For a website Verz did not build there is a separate
  on-boarding fee, so Verz can check the original quote. (The Lark Wiki price
  list puts on-boarding at $1,000 one-time for a third-party website, and $600
  one-time for a Verz-built website that has been without maintenance for more
  than 6 months. The brochure itself names no figure.)
- Support is available during regular working hours, Monday to Friday, 9am to
  6pm. Urgent requests after working hours are evaluated case by case.

## How the brochure pitches it

Keeping a site fresh and functional, combating security breaches, and having it
handled by IT professionals so the owner can concentrate on their core business.
The client sends in changes and Verz handles them. A site that runs optimally
with up-to-date graphics and content stands out against competitors.

## Contact

Renewals: renewal@verzdesign.com — +65 6817 4604
`,
  },
];
