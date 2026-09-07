/**
 * R39 — WHICH FORM DID THE CHECK SUBMIT?
 *
 *   node evals/form-selection.mjs
 *
 * ── WHY THIS EXISTS ────────────────────────────────────────────────────────
 *
 * Two checks, one URL, opposite verdicts, same night. POST said the site sent
 * the enquiry and named wp_mail / PHPMailer / contact_form_7 as its witness;
 * the browser said the submission was accepted and no send was observed.
 *
 * The reason neither could be believed is that seo.verzdesign.com carries TWO
 * Contact Form 7 forms on its homepage and THREE on /contact-us/, and neither
 * method recorded which one it filled. A watchlist entry names a URL. A URL
 * is not a form.
 *
 * So what has to hold is not "the picker works". It is:
 *
 *   1. BOTH methods use the SAME picker. They used to carry two copies of the
 *      heuristic, and one copy had a fix the other had missed -- the exact
 *      shape of defect that produced the uninterpretable night. A comment
 *      saying "change one, change the other" is not a mechanism.
 *   2. The choice is REPORTED, always, including when nothing identifies the
 *      form -- because "we could not tell which form" and "we did not look"
 *      must not render the same.
 *   3. A selector that MISSES does not read as a clean pass.
 *
 * OFFLINE. Fixtures are the real markup shapes, not the live site: this must
 * keep failing for the right reason on a day the site is down.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  pickForm,
  formRef,
  refMatches,
  FORM_MARKERS,
  taggedAddress,
  describeForms,
} from "../lib/site-health/form-ref.mjs";

let pass = 0;
let fail = 0;
const ok = (name, cond, detail = "") => {
  if (cond) {
    pass++;
    console.log(`  PASS  ${name}${detail ? `  — ${detail}` : ""}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}${detail ? `  — ${detail}` : ""}`);
  }
};

console.log("FORM SELECTION — R39, which form was submitted");
console.log("═".repeat(78));

// ── The fixtures ───────────────────────────────────────────────────────────
// Shaped like seo.verzdesign.com's homepage: a search box first (the trap the
// POST path was fixed for and the browser path never was), then two CF7 forms
// whose real ids are 21580 and 21590.
const search = `<form role="search" action="/"><input name="s" type="search"><input type="submit"></form>`;
const cf7 = (id) =>
  `<form class="wpcf7-form" action="/#wpcf7-f${id}-o1">` +
  `<input type="hidden" name="_wpcf7" value="${id}">` +
  `<input type="hidden" name="_wpcf7_unit_tag" value="wpcf7-f${id}-p12-o1">` +
  `<input type="email" name="your-email"><textarea name="your-message"></textarea>` +
  `<input type="submit" value="Send"></form>`;
const page = [search, cf7(21580), cf7(21590)];

// ── 1. The search box is not the contact form ──────────────────────────────
const plain = pickForm(page);
ok("the search box is not chosen", plain.index === 1, `chose index ${plain.index}, ref ${plain.ref}`);
ok("…and it says how it chose", plain.how === "marker" && plain.total === 3, `how=${plain.how}, ${plain.total} forms on the page`);

// ── 2. The ref is the CF7 form id, which is what survives an edit ───────────
ok("the ref is the Contact Form 7 form id", plain.ref === "cf7:21580", plain.ref);
ok(
  "…and the second form is distinguishable from the first",
  formRef(page[2])?.ref === "cf7:21590",
  "two forms on one page must not collapse to one name"
);

// ── 3. A selector points both methods at the SAME form ─────────────────────
const wanted = pickForm(page, "f21590");
ok("a selector wins over the heuristic", wanted.ref === "cf7:21590" && wanted.index === 2, `${wanted.ref} via ${wanted.how}`);
ok("…and is recorded as chosen BY the selector", wanted.how === "selector" && wanted.missed === false);

// Four spellings of the same form, because the console shows one and the site
// shows another and a person types a third. Rejecting those would make the
// feature feel broken for the one person it exists to serve.
for (const spelling of ["21590", "f21590", "cf7:21590", "wpcf7-f21590-p12-o1"]) {
  ok(`"${spelling}" finds the same form`, pickForm(page, spelling).ref === "cf7:21590");
}
ok("a DIFFERENT id does not match", refMatches("21580", "cf7:21590") === false, "forgiving is not the same as indiscriminate");

// ── 4. A selector that misses must not read as a clean pass ────────────────
const missed = pickForm(page, "cf7:999999");
ok("a selector naming a form that is gone reports missed", missed.missed === true, `fell back to ${missed.ref}`);
ok("…but still returns a real form so the site is checked", missed.index >= 0 && missed.ref !== null);

// ── 5. Never silent ────────────────────────────────────────────────────────
const anon = pickForm([`<form action="/x"><input name="a"><input type="submit"></form>`]);
ok("a form with nothing to identify it still gets a ref", Boolean(anon.ref), anon.ref);
ok("…and the ref says it is positional or weak", /^index:|^action:/.test(anon.ref), anon.refSource);
ok("an empty page returns no form rather than index 0", pickForm([]).index === -1);

// ── 6. THE DUPLICATION IS ACTUALLY GONE ────────────────────────────────────
//
// The point of the module. Asserted against the SOURCE of both callers,
// because the failure being prevented is a future edit re-forking the
// heuristic -- which no behavioural test on today's code can catch.
const here = path.dirname(fileURLToPath(import.meta.url));
const src = (f) => fs.readFileSync(path.resolve(here, "..", "lib", "site-health", f), "utf8");
const post = src("full-check.mjs");
const browser = src("browser-check.mjs");

ok("the POST path selects through the shared picker", /pickForm\(/.test(post) && /from ["']\.\/form-ref\.mjs["']/.test(post));
ok("the browser path selects through the same one", /pickForm\(/.test(browser) && /from ['"]\.\/form-ref\.mjs['"]/.test(browser));

const literal = /_wpcf7\|wpforms\|gform_/;
ok(
  "neither keeps its own copy of the marker list",
  !literal.test(post) && !literal.test(browser),
  "one definition in form-ref.mjs, used twice"
);
// Against the REAL fixture, not a hand-written sample. The first draft of this
// line asserted FORM_MARKERS matched `class="wpcf7-form"` and it does not --
// the list keys on the hidden `_wpcf7` field, which is the thing actually
// present in CF7 markup and the reason the heuristic works at all.
ok(
  "…and that one definition is the list both used to carry",
  FORM_MARKERS.test(cf7(21580)) && !FORM_MARKERS.test(search),
  "matches a real CF7 form and not the search box"
);

// ── 7. The check reference survives the call ───────────────────────────────
//
// R40's precondition, and it was missing: both paths printed "Check ref: xxx"
// into the message body and then threw the value away, so an email carrying
// it could never be matched back to the run that sent it.
ok(
  "the POST path returns the reference it printed into the message",
  /checkRef: ref/.test(post),
  "an arrived email is matched on this"
);
ok(
  "the browser path returns one in the same shape",
  /const checkRef = randomUUID\(\)/.test(browser) && /checkRef,/.test(browser),
  "it used to mint browser-<Math.random>, which nothing could look up"
);
ok(
  "…and names the form in its message, as the POST path already did",
  /formLabel/.test(browser),
  "two forms on one site produced byte-identical browser submissions"
);

// ── 8. THE REFERENCE HAS TO SURVIVE THE SITE'S MAIL TEMPLATE ───────────────
//
// Measured on 2026-09-05 against three live Verz forms: the mailbox was
// reachable, the mail arrived, nothing was in spam, and the submitted body
// was NOT IN THE DELIVERED MESSAGE after decoding it every way it can be
// encoded. A notification email is a template the site owner writes, and one
// that omits the message tag simply does not carry it.
//
// So the reference also goes in the address, where it lands in a header no
// template can drop -- and IMAP TEXT search already covers headers.
ok(
  "the reference is carried in the address, not only the body",
  taggedAddress("verzaiagent@gmail.com", "a1b2c3d4") === "verzaiagent+a1b2c3d4@gmail.com",
  taggedAddress("verzaiagent@gmail.com", "a1b2c3d4")
);
ok(
  "…and an address somebody already tagged is left alone",
  taggedAddress("box+mine@gmail.com", "a1b2c3d4") === "box+mine@gmail.com",
  "a second + changes which mailbox it reaches on some providers"
);
ok(
  "…and a domain where sub-addressing is not certain keeps the plain address",
  taggedAddress("someone@verzdesign.com", "a1b2c3d4") === "someone@verzdesign.com",
  "an address a provider rejects would turn a healthy form into a nightly failure"
);
ok(
  "…and nonsense in gives the same nonsense back rather than a broken address",
  taggedAddress("notanemail", "a1b2c3d4") === "notanemail" &&
    taggedAddress("verzaiagent@gmail.com", null) === "verzaiagent@gmail.com"
);
ok(
  "both paths submit the tagged address, not the plain one",
  post.includes("fillFields(form.fields, { email: replyTo") && browser.includes("el.fill(replyTo)"),
  "filling the plain address would put the reference nowhere the mail keeps it"
);

// ── 9. A PAGE WE WERE NOT SERVED IS NOT A BROKEN FORM ─────────────────────
//
// 2026-09-06: all three watched forms across TWO UNRELATED SITES reported
// "no form element found on the page" on HTTP 200, both sites were flagged
// form_broken in Lark, and by morning every form was present again when
// fetched by hand with this checker's own user agent. Two unrelated sites do
// not lose their forms on one night and get them back by breakfast -- we were
// served a stripped page, most likely throttled after this checker's own
// testing volume hours earlier.
//
// Asserted against the SOURCE, because the failure is a future edit
// collapsing the fourth state back into the third, and no fixture of today's
// code would notice.
ok(
  "the block threshold sits between the measured interstitial and the real pages",
  post.includes("25_000"),
  "interstitial 11.9-12.0 KB; real pages 88.8-293.9 KB; the first threshold was 8 KB and let all three through"
);
ok(
  "a 200 with no form markup is checked for being a block or challenge page",
  post.includes("looksBlocked") && /captcha|access denied|rate limit/i.test(post),
  "a 4 KB block page and a real page that lost its form are opposite problems"
);
ok(
  "…and a blocked page makes forms_ok null rather than false",
  post.includes("blocked.length") && post.includes("? null"),
  "null renders as not established and raises nothing; false wakes somebody"
);
ok(
  "…with its own finding, ranked BELOW form_broken",
  post.indexOf('result.finding = "form_broken"') < post.indexOf('result.finding = "form_not_seen"'),
  "a real broken form elsewhere on the same site must still win the headline"
);
ok(
  "…and the console words it as being about us, not about the site",
  fs
    .readFileSync(path.resolve(here, "..", "app", "admin", "platform", "site-health", "findings-table.tsx"), "utf8")
    .includes("form_not_seen"),
  "the row a person reads has to say which kind of wrong it is"
);

// ── 10. THE CHECKER ITSELF STILL LOADS ────────────────────────────────────
//
// Everything above reads these two files as TEXT, which is right for asserting
// that a heuristic was not forked -- and it means a SYNTAX ERROR in either one
// passes this suite. That was not hypothetical: on 2026-09-07 a broken regex
// went into full-check.mjs and the gate reported 32 passed. Nothing else in
// the gate imports them either, because they are dynamic-import-only server
// code, so a site checker that cannot parse would have shipped green.
//
// Importing costs one await and closes it. Playwright stays out of the graph:
// browser-check.mjs imports it lazily, inside the function.
for (const mod of ["full-check.mjs", "browser-check.mjs", "form-ref.mjs", "record-run.mjs", "imap-search.mjs"]) {
  let loaded = false;
  let why = "";
  try {
    await import(pathToFileURL(path.resolve(here, "..", "lib", "site-health", mod)).href);
    loaded = true;
  } catch (err) {
    why = err?.message ?? String(err);
  }
  ok(`${mod} parses and loads`, loaded, why);
}

// ── 11. THE ADMIN CAN SEE THE FORMS AND CHOOSE ONE ────────────────────────
//
// Rupash, 2026-09-07: "system should check and show the Form ID which Admin
// can select if the page has more than one form". Recording which form was
// submitted answered "what did you do" and still left somebody opening
// wp-admin to find out whether it was the right one.
const page11 = search + cf7(21580) + cf7(21590);
const described = describeForms(page11);
ok("every form on the page is listed, not only the chosen one", described.length === 3, `${described.length} forms`);
ok(
  "…and exactly one is marked as the automatic choice",
  described.filter((f) => f.isAutoChoice).length === 1 &&
    described.find((f) => f.isAutoChoice)?.ref === "cf7:21580",
  '"choose automatically" is only an informed option if the screen can say which form that is'
);
ok(
  "…marked by the SAME picker the checker uses",
  described.find((f) => f.isAutoChoice)?.index === pickForm([search, cf7(21580), cf7(21590)]).index,
  "a second copy of the rules is the duplication this whole feature sits downstream of"
);
ok(
  "each entry carries what a PERSON recognises, not just an id",
  described.every((f) => typeof f.fieldCount === "number") &&
    described.some((f) => f.submitText) &&
    described[1].fields.includes("your-email"),
  "cf7:21580 and cf7:21590 are equally meaningless on a screen"
);
ok(
  "the search box is listed too rather than hidden",
  described[0].ref.startsWith("action:") || described[0].ref.startsWith("index:"),
  "hiding it would make the numbering disagree with the page somebody is looking at"
);

// The chosen ref has to survive the only write path into site_watchlist.forms.
// `submit` was silently dropped there once, which made submission testing
// unsettable through the API by anyone who explicitly asked for it.
const watchlistRoute = fs.readFileSync(
  path.resolve(here, "..", "app", "api", "admin", "site-watchlist", "route.ts"),
  "utf8"
);
ok(
  "the chosen form survives the save path",
  watchlistRoute.includes("ref: o?.ref?.trim() || null"),
  "this mapper rebuilds each entry field by field; anything unnamed is dropped silently"
);
ok(
  "…and the checker reads it back",
  post.includes("f.ref || f.selector"),
  "a selector nothing reads is a setting that lies"
);

// ── 12. THE PICKER IS ONE COMPONENT, GUARDED, AND LOOKABLE-AT ─────────────
const picker = fs.readFileSync(path.resolve(here, "..", "components", "site-health", "form-picker.tsx"), "utf8");
const scanRoute = fs.readFileSync(
  path.resolve(here, "..", "app", "api", "admin", "site-forms", "route.ts"),
  "utf8"
);

ok(
  "the scan endpoint is admin-guarded before it fetches anything",
  scanRoute.indexOf("requireAdminApi") < scanRoute.indexOf("await fetch("),
  "it fetches whatever URL it is handed, from a server holding service-role credentials"
);
ok(
  "…and only over http or https",
  scanRoute.includes("^https?:$"),
  "an allowlist, not a denylist, for a fetch of an attacker-supplied string"
);
ok(
  "…and it uses the SAME picker to mark the automatic choice",
  scanRoute.includes("describeForms"),
  "a second copy of the rules is the defect this feature sits downstream of"
);
ok(
  "a page that was blocked does not also claim there are no forms",
  picker.includes("state.forms && !state.blocked"),
  "seeing it rendered caught this: it said 'probably a block page' and then asserted 'no forms found'"
);
ok(
  "a choice saved earlier stays selectable before any scan",
  picker.includes("(saved earlier)"),
  "otherwise opening the dialog silently resets it to automatic"
);
ok(
  "…and a result is dropped when the URL it belongs to changes",
  picker.includes("scannedFor"),
  "one page's forms offered under another page's address is a wrong answer saved on purpose"
);
ok(
  "the picker can be looked at without signing in",
  fs.existsSync(path.resolve(here, "..", "app", "design", "site-forms", "page.tsx")),
  "every admin screen is behind magic-link auth, and PKCE means a minted link cannot sign a browser in"
);
ok(
  "…and that harness is off in production, in code",
  fs
    .readFileSync(path.resolve(here, "..", "app", "design", "site-forms", "page.tsx"), "utf8")
    .includes('process.env.NODE_ENV === "production"'),
  "a route outside middleware's matcher is public"
);

// ── 13. THE BROWSER PATH MUST NOT BE WORSE THAN THE CHEAP ONE ─────────────
//
// The fill loop skips fields Playwright cannot see, which is right. Nothing
// checked the total afterwards, so a form whose fields are ALL invisible --
// the ordinary shape of a closed popup -- was submitted empty, refused by the
// site for missing required fields, and reported as a broken form. The direct
// POST method gets that same page right, because it reads raw HTML and never
// applies CSS. Measured on live client sites 2026-09-07: 32 of 58 reachable
// sites carry a popup with a form already in the HTML, which is exactly that
// case.
ok(
  "a form where nothing could be filled is NOT submitted",
  browser.includes("if (filled === 0)"),
  "an empty submission comes back refused, and reads as the client's fault"
);
ok(
  "…and it says whether the fields were absent or merely invisible",
  browser.includes("hiddenFields"),
  "a form with no fields and a form inside a closed popup are different answers"
);
ok(
  "…reported as not attempted rather than as a failure",
  browser.slice(browser.indexOf("if (filled === 0)")).slice(0, 400).includes("attempted: false"),
  "three states, not two -- the rule the whole checker is built on"
);

// ── 14. A FORM THAT ONLY EXISTS AFTER A CLICK (R41) ───────────────────────
//
// Rupash only wants the sites HE adds to the watchlist checked, which makes
// R41 not a project but a reporting problem: the day a watched site has one of
// these, the check must SAY so rather than call the client's form broken or
// quietly pass. Verified against live pages 2026-09-07 -- 8nalytics.com now
// reports form_after_click, 8mrealestate.com still reports form_broken, and
// seo.verzdesign.com is unaffected.
ok(
  "a page with no <form> but a form plugin is recognised, not called broken",
  post.includes("builtByScript"),
  "the markup is created when a visitor clicks; reading the page can never find it"
);
ok(
  "…and the render check stops being asked of a form it cannot read",
  post.includes("const readable = checked.filter"),
  '"did it render" always answers no for a script-built form, which read as form_broken'
);
ok(
  "…leaving the site UNESTABLISHED rather than passing or failing",
  post.includes("untestable.length && submissionsFailed.length === 0"),
  "passing would be the vacuous one: green while the enquiry form went untested"
);
ok(
  "…under its own finding, ranked below the real faults",
  post.indexOf('result.finding = "form_broken"') < post.indexOf('result.finding = "form_after_click"'),
  "it says a form could not be tested, never that it is broken"
);
ok(
  "…and the console words it that way",
  fs
    .readFileSync(path.resolve(here, "..", "app", "admin", "platform", "site-health", "findings-table.tsx"), "utf8")
    .includes("form_after_click"),
  "a site whose form was never tested must not render like one that passed"
);
ok(
  "the unmeasured WordPress signal is gone from the block test",
  !post.includes("!looksWordPress"),
  "8nalytics.com, 169 KB and healthy, was called a block page by an argument that was never measured"
);

// ── 15. THE BROWSER METHOD IS USABLE, AND ITS OWN MISTAKES ARE ITS OWN ────
//
// Both methods run against the same named form now, and on 2026-09-07 they
// still disagreed: POST said the site sent the enquiry with plugin
// confirmation, the browser said no send was observed. The browser was wrong,
// and for a reason worth keeping: fill fULLName and your-email on that page,
// read them straight back and they hold; read them four seconds later and both
// are EMPTY. The page re-renders its own form. Contact Form 7 duly answered
// "validation_failed: fULLName", and the check reported that as the client's
// form being broken.
ok(
  "what the form plugin replied is read, not just the page wording",
  browser.includes("pluginVerdict"),
  "CF7 answers with a status word and the exact fields it rejected"
);
ok(
  "…and a validation failure we caused is NOT reported as a site fault",
  browser.includes("validation_failed") && browser.includes("says nothing about the form"),
  "a monitoring tool that reports its own mistakes as somebody else's is worse than none"
);
ok(
  "…nor is being caught by the site's anti-spam layer",
  browser.includes("'spam'"),
  "that is a compliment to the site, not a defect in it"
);
ok(
  "values are re-applied immediately before the click",
  browser.includes("const [el, want] of typed") && browser.includes("refilled++"),
  "a form that clears itself is ordinary - sliders, tabs and popups all do it"
);

console.log("");
console.log("═".repeat(78));
console.log(`  ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
