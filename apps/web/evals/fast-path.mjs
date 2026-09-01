#!/usr/bin/env node
/**
 * 16.A.6 — THE FAST-PATH ROUTER MUST MATCH ONLY WHAT IT CAN ANSWER SAFELY.
 *
 *   node evals/fast-path.mjs
 *
 * ── WHAT THIS PROVES, IN FIVE SECTIONS ───────────────────────────────────────
 *
 * 1. PURE, no database — `planFastPathRule` (lib/brain/fast-path-rules.ts,
 *    dependency-free, loaded directly by raw Node) matches every real
 *    repeated question shape found in `ai_conversations` and refuses every
 *    real question that should not fast-path, including the exact compound
 *    and multi-keyword cases the real sample actually contains.
 * 2. PURE, no database — the interpretation functions (`buildExpiryAnswer`,
 *    `buildContactAnswer`, `buildHoursAnswer`, `resolveSiteFromToolResult`)
 *    refuse to answer from hand-built AMBIGUOUS tool results — 0 or 2+
 *    resolved entities/sites/lines/contracts — exhaustively, without needing
 *    a real ambiguous record to exist in the database.
 * 3. PROVE IT CAN FAIL — every ambiguity check in section 2 is shown to have
 *    real teeth: a deliberately-naive reimplementation of the SAME check,
 *    run against the SAME corrupted data, is shown to produce a wrong
 *    (non-null) answer where the real function correctly refuses.
 * 4. STRUCTURAL — fast-path.ts and route.ts read as text (the same technique
 *    evals/lane.mjs and evals/permission-order.mjs already use for facts
 *    about files that cannot be imported by raw Node): proves the tool gate
 *    runs before any Postgres call, that there is no second implementation
 *    of executeBrainTool, and that route.ts wires the fast path into the
 *    SAME `tools`/`capabilities` the reasoner branch itself would use.
 * 5. LIVE — real fixtures, found by querying the live database (client
 *    identifiers only, no personal data reproduced here beyond what is
 *    already public company information). Proves the interpretation
 *    functions produce sensible answers from REAL result shapes, and proves
 *    money redaction parity: a fixture with a real non-zero contract_value
 *    produces a BYTE-IDENTICAL fast-path answer whether or not the asker
 *    holds `client.money`, and the money-redacted copy of that same result
 *    carries zero MONEY_FIELDS anywhere (the same walk eval:money uses).
 *
 * ── WHY THE LIVE-DB HALF DOES NOT CALL `tryFastPath` DIRECTLY ───────────────
 *
 * `lib/brain/fast-path.ts` imports `executeBrainTool` from `tools.ts` via the
 * `@/` path alias, which raw Node cannot resolve (confirmed empirically by
 * dynamically importing that file directly from a `node -e` one-liner: it
 * fails with "Cannot find package '@/lib'" — the same gap CLAUDE.md already
 * documents for `reasoner.ts` and `lib/brain/llm/`). So section 5 calls the
 * raw-Node-loadable data functions
 * `getClient360`/`getWebsite360` (client360.ts/website360.ts — relative
 * imports only, no aliases) directly, to get the IDENTICAL result shape
 * `executeBrainTool`'s client_360/website_360/find_client cases return, and
 * feeds that into the same pure interpretation functions section 1/2 already
 * exercise. Section 4 covers the part that gap leaves unproven — that
 * fast-path.ts actually calls `executeBrainTool` and gates on `tools` before
 * doing so — by reading the source.
 *
 * ── EXIT CODES ────────────────────────────────────────────────────────────
 *
 *   0  every check ran and passed
 *   1  at least one check FAILED
 *   2  NOT_EXERCISED — no live credentials (CI), so section 5 could not run
 */
import { readFileSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
import {
  planFastPathRule,
  interpretFastPathResult,
  buildExpiryAnswer,
  buildContactAnswer,
  buildHoursAnswer,
  resolveSiteFromToolResult,
} from "../lib/brain/fast-path-rules.ts";
import { MONEY_FIELDS, redactMoney } from "../lib/brain/redact.ts";
import { getClient360 } from "../lib/brain/client360.ts";
import { getWebsite360 } from "../lib/brain/website360.ts";
import { loadEnvLocal, v2Client } from "../scripts/corpus-measure.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

let passed = 0;
let failed = 0;
let notExercised = 0;
function check(name, ok, detail) {
  if (ok) {
    passed++;
    console.log("  PASS  " + name);
  } else {
    failed++;
    console.log("  FAIL  " + name + (detail ? " — " + detail : ""));
  }
}
function skip(name, why) {
  notExercised++;
  console.log("  ----  " + name + " — NOT EXERCISED: " + why);
}
function section(t) {
  console.log("\n" + t);
}

/* ═══════════════════════════════════════════════════════════════════════════
 * SECTION 1 — MUST-MATCH / MUST-NOT-MATCH, against REAL question text.
 *
 * "must match" cases are drawn from the real, repeated shapes found by
 * querying `ai_conversations` (source='human') directly — a one-off
 * investigation, not committed as a script, since its findings are now
 * fixed facts quoted here and in lib/brain/fast-path-rules.ts's own header
 * (13/40 expiry-shaped, 7/40 contact-shaped, 4/40 hours-shaped but always
 * compound, out of 64 rows / 40 distinct). "must NOT match" cases are the
 * real questions from that SAME sample that a naive version of these rules
 * would have wrongly matched — each one is the actual real text, not a
 * paraphrase.
 * ═══════════════════════════════════════════════════════════════════════════ */
function sectionOne() {
  section("1. RULE MATCHING — real question text, must-match and must-refuse");

  const mustMatch = [
    {
      q: "when does momentum.asia hosting expire?",
      rule: "expiry",
      toolName: "website_360",
      lineType: "hosting",
      entity: { domain: "momentum.asia" },
    },
    {
      q: "When does Tan Wei Auto's domain expire?",
      rule: "expiry",
      toolName: "find_client",
      lineType: "domain",
      entity: { query: "Tan Wei Auto" },
    },
    {
      q: "When is SNM Hosting expiring ?",
      rule: "expiry",
      toolName: "find_client",
      lineType: "hosting",
      entity: { query: "SNM" },
    },
    // ADDED 2026-09-01 FROM THE REAL CORPUS (R42), not invented. The opener
    // was widened to accept the phrasings people actually use, and this is the
    // one question in the 87 that the widening newly covers. Kept as a case so
    // a future tightening of the opener cannot silently take it back.
    //
    // Worth recording that I predicted FIVE and got ONE: the other four use a
    // bare client name ("SNM domain expiring on which date ?", "the domain
    // expiry date of ADJ") and the entity extractor needs something more
    // resolvable than a short bare name before it will claim a question.
    // Widening THAT is name-matching over free text, which is what once built
    // a fictional client out of three unrelated businesses — a different and
    // much larger decision than a word-order fix.
    {
      q: "what is the expiry of verzdesign.com domain?",
      rule: "expiry",
      toolName: "website_360",
      lineType: "domain",
      entity: { domain: "verzdesign.com" },
    },
    {
      q: "Contact person of pactrims.org?",
      rule: "contact",
      toolName: "find_client",
      entity: { query: "pactrims.org" },
    },
    {
      q: "contact person of [omoomo.com.sg](http://www.omoomo.com.sg/)?",
      rule: "contact",
      toolName: "find_client",
      entity: { query: "omoomo.com.sg" },
    },
    {
      q: "Who is our contact there in Tan Wei Auto's ?",
      rule: "contact",
      toolName: "find_client",
      entity: { query: "Tan Wei Auto" },
    },
    {
      q: "Do you know the contact person of CareCorner ?",
      rule: "contact",
      toolName: "find_client",
      entity: { query: "CareCorner" },
    },
    // Hours: 0/4 real occurrences are isolated (see file header) — these two
    // are synthetic, phrased the way 16.A.6.1's own canonical example reads,
    // to prove the rule CAN match something, honestly labelled as such.
    {
      q: "How many hours does Link8 Security have left?",
      rule: "hours",
      toolName: "find_client",
      entity: { query: "Link8 Security" },
      synthetic: true,
    },
    {
      q: "Does ACE's hours remain low?",
      rule: null, // deliberately NOT a fixture for match — see mustNotMatch below for why "remain low" alone isn't enough
      skip: true,
    },
  ].filter((c) => !c.skip);

  for (const c of mustMatch) {
    const plan = planFastPathRule(c.q);
    const ok =
      plan &&
      plan.rule === c.rule &&
      plan.toolName === c.toolName &&
      (c.lineType === undefined || plan.lineType === c.lineType) &&
      (c.entity.domain === undefined || plan.toolArgs.domain === c.entity.domain) &&
      (c.entity.query === undefined || plan.toolArgs.query === c.entity.query);
    check(
      `MATCHES: "${c.q}"${c.synthetic ? " (synthetic)" : ""} -> ${c.rule}/${c.toolName}`,
      Boolean(ok),
      plan ? JSON.stringify(plan) : "no match at all"
    );
  }

  // Every one of these is REAL text from the sample. Each comment names the
  // specific reason it must fall through — the same reason a live run would
  // fall through, not a different, weaker one invented for the test.
  const mustNotMatch = [
    // REASON CORRECTED 2026-09-01, and the case still passes. The opener was
    // widened to accept "expiry date of", so "no opener" stopped being why
    // this is refused — it is now refused by JUDGEMENT_WORDS_RE matching
    // "good". A case that passes for a reason its own label no longer
    // describes is the "checker matches its own documentation" trap this
    // repository has recorded twice; the assertion was green either way, which
    // is what makes it worth catching by hand.
    ["good ! can help to check the expiry date of SNM", "judgement word 'good' - NOT the opener, which now accepts 'expiry date of'"],
    ["When is SNM hosting and maintenance expiring?", "competing record type (maintenance) alongside hosting"],
    ["what services SNM has with us along with their expiry dates and any recent support tickets?", "no opener; list-shaped ('services', 'any recent')"],
    ["How many WordPress Maintenance expiring today? I just need numbers to test your expertise.", "no opener; cross-client count, not one entity"],
    ["The hosting for undergroundwines.com.sg is set to expire tomorrow, and we currently have not received any response from the client.", "no when-does/is/will opener; a statement, not a question"],
    ["tell which which hosting expiring today ?", "no opener; cross-client"],
    ["do you see any domain or hosting records that expired in the year 2024 or earlier?", "no opener; two line-type keywords (domain + hosting)"],
    ["who i can contact for domain renewal ?", "contact trigger present, but 'renewal' is an internal-routing exclusion"],
    ["who handles maintenance renewals ?", "no contact-lookup trigger phrase at all"],
    ["What is the contract value and price of the maintenance plan for Sree Narayana Mission, and how many service credit hours do they have left?", "hours trigger present, but 'contract value' money exclusion"],
    ["For beautylanguage.com - what is their contract value, and how many service credit hours remain?", "hours trigger present, but 'contract value' money exclusion"],
    ["is this client at risk?", "16.A.6.1's own named non-example — judgement, not a stored attribute"],
    ["how many clients are on Shopify?", "cross-client aggregate, not one entity"],
    ["Does ACE's hours remain low?", "hours-shaped words present but no extractable entity+trigger the rule recognises, and 'low' is a judgement"],
  ];

  for (const [q, why] of mustNotMatch) {
    const plan = planFastPathRule(q);
    check(`FALLS THROUGH: "${q.slice(0, 70)}${q.length > 70 ? "…" : ""}" (${why})`, plan === null, plan ? JSON.stringify(plan) : undefined);
  }

  // Small-talk / identity questions must also not match — they are handled
  // entirely by the EARLIER static-answer branch in route.ts, but this rule
  // set must not ALSO claim them (redundant, and a second no-model path
  // answering the same question differently is exactly the two-sources-of-
  // truth failure this repo keeps re-learning).
  for (const q of ["ping", "hi", "who are you", "what is your name"]) {
    check(`FALLS THROUGH (small talk): "${q}"`, planFastPathRule(q) === null);
  }

  check("empty question does not match", planFastPathRule("") === null);
  check("whitespace-only question does not match", planFastPathRule("   ") === null);
}

/* ═══════════════════════════════════════════════════════════════════════════
 * SECTION 2 — INTERPRETATION, against hand-built tool results.
 *
 * Every "good" object here is a MINIMAL, REALISTIC shape (only the fields
 * the interpretation functions actually read), verified against the real
 * client360.ts / website360.ts return shapes read earlier in this session —
 * not guessed. Every "ambiguous" variant changes exactly one thing.
 * ═══════════════════════════════════════════════════════════════════════════ */

function goodWebsite360Result() {
  return {
    website: { domain: "example.com" },
    client: { name: "Example Pte Ltd" },
    domains: [{ expires_at: "2026-12-01", status: "Active", renew_note: null, provider: "GoDaddy", verified_at: null }],
    hosting: [],
    ssl: [],
  };
}

function goodFindClientResultForExpiry() {
  return {
    matched: { name: "Example Pte Ltd" },
    client: { name: "Example Pte Ltd" },
    sites: [
      {
        domain: "example.com",
        domains: [{ expires_at: "2026-12-01", status: "Active", renew_note: "To Renew", provider: null, verified_at: null }],
        hosting: [],
        ssl: [],
      },
    ],
  };
}

function goodContactResult() {
  return {
    matched: { name: "Example Pte Ltd" },
    summary: {
      client_record_name: "Example Pte Ltd",
      contact_count: 2,
      primary_contact: { name: "Jane Tan", email: "jane@example.com", phone: "+65 1234 5678" },
    },
  };
}

function goodHoursResult() {
  return {
    matched: { name: "Example Pte Ltd" },
    summary: {
      client_record_name: "Example Pte Ltd",
      maintenance: {
        current_contract: [
          {
            plan_type: "WP Maintenance (Basic)",
            ends_on: "2026-12-01",
            hours_contracted: 10,
            hours_used: 4,
            hours_remaining: 6,
            credit_type: "paid",
          },
        ],
      },
    },
  };
}

function sectionTwo() {
  section("2. INTERPRETATION — hand-built tool results, ambiguity refused exhaustively");

  // ---- Expiry, via website_360 ----------------------------------------------
  check(
    "expiry/website_360: clean single line -> answer produced",
    typeof buildExpiryAnswer("domain", resolveSiteFromToolResult(goodWebsite360Result())) === "string"
  );
  check(
    "expiry/website_360: `matches` present (ambiguous domain->site) -> null",
    resolveSiteFromToolResult({ matches: [{ websiteId: "a" }, { websiteId: "b" }], note: "..." }) === null
  );
  check("expiry/website_360: `error` present -> null", resolveSiteFromToolResult({ error: "Website not found" }) === null);
  {
    const r = goodWebsite360Result();
    r.domains.push({ expires_at: "2027-01-01", status: "Active" }); // 2 live domain lines now
    check(
      "expiry/website_360: TWO live lines of the requested type -> null (which one?)",
      buildExpiryAnswer("domain", resolveSiteFromToolResult(r)) === null
    );
  }
  {
    const r = goodWebsite360Result();
    r.domains = []; // 0 live lines
    check("expiry/website_360: ZERO live lines of the requested type -> null", buildExpiryAnswer("domain", resolveSiteFromToolResult(r)) === null);
  }
  {
    const r = goodWebsite360Result();
    r.domains[0].expires_at = null;
    check("expiry/website_360: expires_at is null -> null", buildExpiryAnswer("domain", resolveSiteFromToolResult(r)) === null);
  }
  check(
    "expiry/website_360: asking for `hosting` when only `domains` has a row -> null",
    buildExpiryAnswer("hosting", resolveSiteFromToolResult(goodWebsite360Result())) === null
  );

  // ---- Expiry, via find_client (bare-name resolution) ------------------------
  check(
    "expiry/find_client: clean single site, single line -> answer produced",
    typeof buildExpiryAnswer("domain", resolveSiteFromToolResult(goodFindClientResultForExpiry())) === "string"
  );
  {
    const r = goodFindClientResultForExpiry();
    r.sites.push({ domain: "example2.com", domains: [{ expires_at: "2027-01-01" }], hosting: [], ssl: [] });
    check(
      "expiry/find_client: client has TWO sites -> null (which site?)",
      resolveSiteFromToolResult(r) === null
    );
  }
  {
    const r = goodFindClientResultForExpiry();
    r.sites = [];
    check("expiry/find_client: client has ZERO sites -> null", resolveSiteFromToolResult(r) === null);
  }
  check(
    "expiry/find_client: 0 candidates ({matches:[]}) -> null",
    resolveSiteFromToolResult({ matches: [] }) === null
  );
  check(
    "expiry/find_client: 2+ candidates -> null",
    resolveSiteFromToolResult({ matches: [{ id: "a" }, { id: "b" }], note: "..." }) === null
  );

  // ---- Contact -----------------------------------------------------------
  check("contact: clean primary contact -> answer produced", typeof buildContactAnswer(goodContactResult()) === "string");
  check("contact: {matches:[]} (0 candidates) -> null", buildContactAnswer({ matches: [] }) === null);
  check("contact: {matches:[...]} (2+ candidates) -> null", buildContactAnswer({ matches: [{ id: "a" }, { id: "b" }] }) === null);
  check("contact: {error} -> null", buildContactAnswer({ error: "Client not found" }) === null);
  {
    const r = goodContactResult();
    r.summary.primary_contact = null;
    check("contact: no primary contact on file -> null (not a confident guess)", buildContactAnswer(r) === null);
  }
  {
    const r = goodContactResult();
    delete r.summary.primary_contact.name;
    check("contact: primary_contact present but no name -> null", buildContactAnswer(r) === null);
  }

  // ---- Hours ---------------------------------------------------------------
  check("hours: clean single active plan -> answer produced", typeof buildHoursAnswer(goodHoursResult()) === "string");
  check(
    "hours: hours_caveat, when present, is included in the answer",
    (() => {
      const r = goodHoursResult();
      r.summary.maintenance.current_contract[0].hours_caveat = "Nothing has been logged against this contract yet.";
      const a = buildHoursAnswer(r);
      return typeof a === "string" && a.includes("Nothing has been logged against this contract yet.");
    })()
  );
  {
    const r = goodHoursResult();
    r.summary.maintenance.current_contract.push({ ...r.summary.maintenance.current_contract[0], plan_type: "second plan" });
    check(
      "hours: TWO active contracts -> null (which one?)",
      buildHoursAnswer(r) === null
    );
  }
  {
    const r = goodHoursResult();
    r.summary.maintenance.current_contract = [];
    check("hours: ZERO active contracts (all expired) -> null", buildHoursAnswer(r) === null);
  }
  {
    const r = goodHoursResult();
    r.summary.maintenance.current_contract[0].hours_remaining = null;
    check("hours: hours_remaining is null (not a number) -> null", buildHoursAnswer(r) === null);
  }
  {
    const r = goodHoursResult();
    r.summary.maintenance.current_contract[0].hours_remaining = "6"; // string, not number — a shape bug
    check("hours: hours_remaining is a STRING, not a number -> null", buildHoursAnswer(r) === null);
  }
  check("hours: {matches:[]} -> null", buildHoursAnswer({ matches: [] }) === null);

  // ---- interpretFastPathResult, the single entry point route.ts calls -------
  {
    const plan = { rule: "expiry", toolName: "website_360", toolArgs: { domain: "example.com" }, lineType: "domain" };
    check(
      "interpretFastPathResult: expiry plan + clean website_360 result -> answer",
      typeof interpretFastPathResult(plan, goodWebsite360Result()) === "string"
    );
    check(
      "interpretFastPathResult: expiry plan + ambiguous result -> null",
      interpretFastPathResult(plan, { matches: [{ websiteId: "a" }, { websiteId: "b" }] }) === null
    );
  }
  {
    const plan = { rule: "contact", toolName: "find_client", toolArgs: { query: "Example" } };
    check(
      "interpretFastPathResult: contact plan + clean result -> answer",
      typeof interpretFastPathResult(plan, goodContactResult()) === "string"
    );
  }
  {
    const plan = { rule: "hours", toolName: "find_client", toolArgs: { query: "Example" } };
    check(
      "interpretFastPathResult: hours plan + clean result -> answer",
      typeof interpretFastPathResult(plan, goodHoursResult()) === "string"
    );
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
 * SECTION 3 — PROVE IT CAN FAIL. Every ambiguity refusal in section 2 is
 * shown to have real teeth: a deliberately naive reimplementation of the
 * SAME check, run against the SAME corrupted data that section 2 proved the
 * real function refuses, is shown to produce a WRONG, non-null answer. If a
 * naive version could not be made to answer wrongly here, the real
 * function's "null" would not be proof of anything — this is the
 * `--seed=` idiom evals/coverage-denominators.mjs already established,
 * applied to this module: corrupt the DATA, not the code under test, and
 * show a plausible-but-wrong implementation would have gotten it wrong.
 * ═══════════════════════════════════════════════════════════════════════════ */
function sectionThree() {
  section("3. PROVE IT CAN FAIL — a naive version gets the SAME corrupted data wrong");

  // Naive expiry: takes sites[0] regardless of how many sites there are —
  // the exact bug shape a first draft of this file would plausibly ship.
  function naiveExpiryFromFindClient(lineType, result) {
    const site = result?.sites?.[0];
    if (!site) return null;
    const arr = site[lineType === "domain" ? "domains" : lineType === "hosting" ? "hosting" : "ssl"];
    const line = arr?.[0];
    return line?.expires_at ? `${site.domain} expires ${line.expires_at}` : null;
  }

  {
    const r = goodFindClientResultForExpiry();
    r.sites.push({ domain: "example2.com", domains: [{ expires_at: "2027-06-06" }], hosting: [], ssl: [] });
    const real = resolveSiteFromToolResult(r);
    const naive = naiveExpiryFromFindClient("domain", r);
    check(
      "expiry: the real function refuses a 2-site client (proven in section 2) AND a naive sites[0] implementation would have answered wrongly",
      real === null && typeof naive === "string" && naive.includes("example.com"),
      `real=${JSON.stringify(real)} naive=${JSON.stringify(naive)}`
    );
  }

  // Naive hours: takes current_contract[0] regardless of length.
  function naiveHoursFromResult(result) {
    const plan = result?.summary?.maintenance?.current_contract?.[0];
    return typeof plan?.hours_remaining === "number" ? `${plan.hours_remaining} hours remaining` : null;
  }
  {
    const r = goodHoursResult();
    r.summary.maintenance.current_contract.push({ ...r.summary.maintenance.current_contract[0], hours_remaining: 999, plan_type: "a second, DIFFERENT plan" });
    const real = buildHoursAnswer(r);
    const naive = naiveHoursFromResult(r);
    check(
      "hours: the real function refuses 2 active contracts (proven in section 2) AND a naive current_contract[0] implementation would have picked one arbitrarily",
      real === null && naive === "6 hours remaining",
      `real=${JSON.stringify(real)} naive=${JSON.stringify(naive)}`
    );
  }

  // Naive contact: falls back to contacts[0] when no primary is flagged,
  // instead of refusing — exactly the "Verz's own salesman sorts first"
  // defect client360.ts's own primaryContact logic was built to avoid,
  // reintroduced here on purpose to prove buildContactAnswer does NOT do it.
  function naiveContactFromResult(result) {
    const contacts = result?.contacts;
    const c = Array.isArray(contacts) ? contacts[0] : null;
    return c ? `The contact is ${c.full_name}` : null;
  }
  {
    const r = goodContactResult();
    r.summary.primary_contact = null; // nobody flagged primary
    r.contacts = [{ full_name: "Verz Account Manager", is_verz_staff: true }]; // present in a raw client_360, but not the client's own contact
    const real = buildContactAnswer(r);
    const naive = naiveContactFromResult(r);
    check(
      "contact: the real function refuses with no primary_contact (proven in section 2) AND a naive contacts[0] implementation would have named Verz's OWN staff as the client's contact",
      real === null && naive === "The contact is Verz Account Manager",
      `real=${JSON.stringify(real)} naive=${JSON.stringify(naive)}`
    );
  }

  // Rule-matching: prove the competing-keyword exclusion has teeth by
  // showing a naive version (line-type keyword present, no competing-type
  // check) WOULD match the real "hosting and maintenance" question.
  {
    const q = "When is SNM hosting and maintenance expiring?";
    const real = planFastPathRule(q);
    const naiveHasHostingKeyword = /\bhosting\b/i.test(q) && /\bwhen\s+(?:does|is|will)\b/i.test(q);
    check(
      "rule-matching: the real planFastPathRule refuses the real 'hosting AND maintenance' question (proven in section 1) AND a naive version omitting the competing-keyword check would have matched it",
      real === null && naiveHasHostingKeyword === true
    );
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
 * SECTION 4 — STRUCTURAL. fast-path.ts and route.ts read as text, comments
 * stripped, the same technique evals/lane.mjs uses for the same reason:
 * neither file can be imported directly by raw Node (see file header).
 * ═══════════════════════════════════════════════════════════════════════════ */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function sectionFour() {
  section("4. STRUCTURAL — the gate runs before the tool call, and there is one implementation");

  let fp = "";
  try {
    fp = stripComments(readFileSync(path.join(HERE, "..", "lib", "brain", "fast-path.ts"), "utf8"));
  } catch (e) {
    check("could read lib/brain/fast-path.ts", false, String(e));
  }
  if (fp) {
    check("fast-path.ts calls executeBrainTool (no second implementation of the tools)", /executeBrainTool\(/.test(fp));
    check(
      "fast-path.ts does NOT import anything from tools.ts other than executeBrainTool (no reimplementation of search_clients-style matching)",
      !/from ["']@\/lib\/brain\/tools["']/.test(fp) || /import \{ executeBrainTool \} from ["']@\/lib\/brain\/tools["']/.test(fp)
    );
    const gateIdx = fp.indexOf("security.allowedTools && !security.allowedTools.has(plan.toolName)");
    const callIdx = fp.indexOf("executeBrainTool(supabase, plan.toolName");
    check(
      "the tool-access gate check runs BEFORE executeBrainTool is called (refuse before any Postgres round trip)",
      gateIdx !== -1 && callIdx !== -1 && gateIdx < callIdx,
      `gateIdx=${gateIdx} callIdx=${callIdx}`
    );
    check(
      "on a gate refusal, the function returns null WITHOUT reaching executeBrainTool (same statement, immediate return)",
      // 16.F.10: `opts.tools` became `security.allowedTools` — the gateway's
      // one object rather than a two-field options bag whose fields were the
      // identical type. The gate itself is unchanged.
      /if \(security\.allowedTools && !security\.allowedTools\.has\(plan\.toolName\)\) return null;/.test(fp)
    );
    check(
      "16.F.10: the redaction argument handed to executeBrainTool is the CONTEXT's capability set, not a separately-derived one",
      /executeBrainTool\(supabase, plan\.toolName, plan\.toolArgs, security\.capabilities\)/.test(fp)
    );
  }

  let routeSrc = "";
  try {
    routeSrc = stripComments(readFileSync(path.join(HERE, "..", "app", "api", "brain", "ask", "route.ts"), "utf8"));
  } catch (e) {
    check("could read app/api/brain/ask/route.ts", false, String(e));
  }
  if (routeSrc) {
    check("route.ts imports tryFastPath from lib/brain/fast-path", /import \{ tryFastPath \} from ["']@\/lib\/brain\/fast-path["']/.test(routeSrc));
    // 16.F.10 — THE ASSERTION GOT SHORTER AND STRONGER, which is the point of
    // the item. This used to match a two-field options object and then check
    // that each field carried the SAME EXPRESSION direct.run() was given a few
    // lines below:
    //
    //     await tryFastPath(supabase, body.question, {
    //       capabilities: identity.isServiceCaller ? undefined : identity.capabilities,
    //       tools,
    //     })
    //
    // "the SAME gate" was therefore a claim about two pieces of text being
    // written identically at two call sites — true when checked, and re-broken
    // by anyone who edited one and not the other. It is now a claim about the
    // SAME OBJECT being passed to both, which nothing can write differently.
    check(
      "tryFastPath is called with the request's question and the gateway's ONE security context",
      /await tryFastPath\(supabase, body\.question, security\)/.test(routeSrc)
    );
    check(
      "16.F.10: `security` is the identical object handed to direct.run() — not a second, separately-derived pair of sets",
      /direct\.run\(\{[\s\S]{0,600}?\n\s*security,/.test(routeSrc)
    );
    // Ordering: the fast-path attempt must be computed before
    // firePrefetchForQuestion/routeQuestion/direct.run are reached, so a hit
    // never triggers the prefetch or the model.
    const fastPathIdx = routeSrc.indexOf("await tryFastPath(supabase, body.question");
    const prefetchIdx = routeSrc.indexOf("firePrefetchForQuestion(");
    const directRunIdx = routeSrc.indexOf("await direct.run(");
    check(
      "the fast-path attempt is resolved BEFORE firePrefetchForQuestion and direct.run in source order",
      fastPathIdx !== -1 && prefetchIdx !== -1 && directRunIdx !== -1 && fastPathIdx < prefetchIdx && fastPathIdx < directRunIdx,
      `fastPathIdx=${fastPathIdx} prefetchIdx=${prefetchIdx} directRunIdx=${directRunIdx}`
    );
    check(
      "a fast-path hit sets trace = [fastPath.trace] — a tool call is recorded, not silence",
      /trace = \[fastPath\.trace\];/.test(routeSrc)
    );
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
 * SECTION 5 — LIVE. Real fixtures. Requires Supabase credentials; skipped
 * (NOT_EXERCISED, exit 2) in CI, which has none by design (CLAUDE.md).
 * ═══════════════════════════════════════════════════════════════════════════ */
async function sectionFive() {
  section("5. LIVE — real data, and money-redaction parity");

  let sb;
  try {
    sb = v2Client(loadEnvLocal());
  } catch (e) {
    skip("live fixtures (website expiry, client contact, client hours)", "no live Supabase credentials — " + (e instanceof Error ? e.message : String(e)));
    skip("money-redaction parity on a real priced fixture", "no live Supabase credentials");
    return false;
  }

  // Fixture 1 — a real website with exactly one live domain-type service
  // line, found by direct query (scripts/find-fast-path-fixtures.mjs).
  const EXPIRY_WEBSITE_ID = "455b9e0a-7f53-4adf-98b1-58f15ee073d4"; // ace.org.sg
  try {
    const site = await getWebsite360(sb, EXPIRY_WEBSITE_ID);
    if (!site) {
      skip("expiry rule against a real website_360 result", `website ${EXPIRY_WEBSITE_ID} not found — fixture may have changed`);
    } else {
      const plan = planFastPathRule("when does ace.org.sg's domain expire?");
      check(
        "real fixture: 'when does ace.org.sg's domain expire?' plans a website_360 call for the right domain",
        Boolean(plan) && plan.rule === "expiry" && plan.toolName === "website_360" && plan.toolArgs.domain === "ace.org.sg"
      );
      const resolved = resolveSiteFromToolResult(site);
      const answer = resolved ? buildExpiryAnswer("domain", resolved) : null;
      check(
        "real fixture: getWebsite360(ace.org.sg) interprets to a real answer mentioning the domain and a date",
        typeof answer === "string" && answer.includes("ace.org.sg") && /\d{4}-\d{2}-\d{2}/.test(answer),
        answer ?? "null — check whether this website still has exactly one live domain-type line"
      );
      if (answer) console.log(`         -> "${answer.split("\n")[0]}"`);
    }
  } catch (e) {
    check("real fixture: expiry rule against getWebsite360", false, e instanceof Error ? e.message : String(e));
  }

  // Fixture 2 — the seed fixture client (ABC Pte Ltd), stable across every
  // environment this repo has ever seeded, used elsewhere in this codebase's
  // own history for exactly this reason.
  const CONTACT_CLIENT_ID = "00000000-0000-0000-0000-000000000001";
  try {
    const client = await getClient360(sb, CONTACT_CLIENT_ID);
    if (!client) {
      skip("contact rule against a real client_360 result", `client ${CONTACT_CLIENT_ID} not found — is seed.sql applied?`);
    } else {
      const answer = buildContactAnswer({ matched: { name: client.client?.name }, summary: client.summary });
      check(
        "real fixture: ABC Pte Ltd's client_360 interprets to a real contact answer",
        typeof answer === "string" && answer.length > 0,
        answer ?? "null — check whether this client still has a primary_contact"
      );
      if (answer) console.log(`         -> "${answer.split("\n")[0]}"`);
    }
  } catch (e) {
    check("real fixture: contact rule against getClient360", false, e instanceof Error ? e.message : String(e));
  }

  // Fixture 3 — a real client with exactly one active, PRICED maintenance
  // contract (found by direct query) — the money-redaction parity fixture.
  const HOURS_CLIENT_ID = "9832bc52-88dc-453d-a1a9-961fb9dbc017";
  try {
    const client = await getClient360(sb, HOURS_CLIENT_ID);
    if (!client) {
      skip("hours rule + redaction parity against a real client_360 result", `client ${HOURS_CLIENT_ID} not found — fixture may have changed`);
    } else {
      const plan = client.summary?.maintenance?.current_contract;
      if (!Array.isArray(plan) || plan.length !== 1 || typeof plan[0]?.hours_remaining !== "number") {
        skip(
          "hours rule + redaction parity against a real client_360 result",
          `client no longer has exactly one active plan with numeric hours_remaining — re-run scripts/find-fast-path-fixtures.mjs to find a fresh one (current: ${JSON.stringify(plan)})`
        );
      } else {
        const asMoney = redactMoney(client, true);
        const asNoMoney = redactMoney(client, false);
        check(
          "redaction fixture genuinely carries a money field pre-redaction (CP8: this check is not vacuous)",
          (client.maintenance_plans ?? []).some((p) => typeof p.contract_value === "number" && p.contract_value > 0)
        );
        check(
          "the money-restricted copy carries a redaction note (proof redactMoney actually ran, not a no-op)",
          Boolean(asNoMoney.note)
        );

        const answerWithMoney = buildHoursAnswer({ matched: { name: asMoney.data.client?.name }, summary: asMoney.data.summary });
        const answerNoMoney = buildHoursAnswer({ matched: { name: asNoMoney.data.client?.name }, summary: asNoMoney.data.summary });
        check(
          "hours-remaining answer is BYTE-IDENTICAL whether or not the asker holds client.money (hours_remaining is not a money field)",
          typeof answerWithMoney === "string" && answerWithMoney === answerNoMoney,
          `withMoney=${JSON.stringify(answerWithMoney)} noMoney=${JSON.stringify(answerNoMoney)}`
        );
        if (answerWithMoney) console.log(`         -> "${answerWithMoney.split("\n")[0]}"`);

        // The eval:money technique: walk the REDACTED object and assert no
        // MONEY_FIELDS survive anywhere, at any depth, under any key — not
        // just the ones this rule happens to read.
        const leaks = [];
        const seen = new Set();
        const walk = (v, p) => {
          if (v === null || typeof v !== "object" || seen.has(v)) return;
          seen.add(v);
          if (Array.isArray(v)) return v.forEach((x, i) => walk(x, `${p}[${i}]`));
          for (const [k, val] of Object.entries(v)) {
            if (MONEY_FIELDS.includes(k) && typeof val === "number") leaks.push(`${p}.${k}`);
            walk(val, `${p}.${k}`);
          }
        };
        walk(asNoMoney.data, "client360");
        check(
          "the money-redacted client_360 result carries ZERO money fields anywhere (the eval:money walk, scoped to this fixture)",
          leaks.length === 0,
          leaks.join(", ")
        );
      }
    }
  } catch (e) {
    check("real fixture: hours rule + redaction parity", false, e instanceof Error ? e.message : String(e));
  }

  return true;
}

/* ═══════════════════════════════════════════════════════════════════════════ */

async function main() {
  console.log("\n16.A.6 — FAST-PATH ROUTER\n");

  sectionOne();
  sectionTwo();
  sectionThree();
  sectionFour();
  const liveRan = await sectionFive();

  console.log(`\n  ${passed} passed · ${failed} failed · ${notExercised} not exercised\n`);

  if (failed > 0) {
    console.log("  FAIL\n");
    process.exitCode = 1;
  } else if (!liveRan || notExercised > 0) {
    console.log(
      "  NOT_EXERCISED — every check that ran passed, but the live section could not run\n" +
        "  (no Supabase credentials — expected in CI). Deliberately not a pass.\n"
    );
    process.exitCode = 2;
  } else {
    console.log("  PASS\n");
    process.exitCode = 0;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
