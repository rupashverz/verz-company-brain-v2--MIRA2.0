#!/usr/bin/env node
/**
 * DOES MONEY SURVIVE INTO A WRITTEN KNOWLEDGE ENTRY? — ROADMAP 16.E.6.
 *
 * The item's third constraint is the one that makes the rest safe: *"synthesis
 * must redact before it writes — an entry from a money-bearing ticket would
 * otherwise carry contract values into a document anyone can read, bypassing
 * field-level redaction entirely."*
 *
 * This suite proves that on a REAL money-bearing ticket, fetched live from
 * Freshdesk, and on a REAL contract value read from the live v2 database. Not
 * on a fixture that was written to pass.
 *
 *   npm run eval:synthesis-redaction
 *   npm run eval:synthesis-redaction -- --offline   # skips the two live cases
 *
 * OFFLINE is also auto-detected: either live case needs its own credentials
 * (Freshdesk's, Supabase's), neither call is inside a try/catch, and a missing
 * credential used to be an uncaught throw rather than a skip — the exact defect
 * CLAUDE.md documents against evals/truth-conflicts.mjs. Missing --offline in a
 * credential-free clone or CI run no longer crashes this file.
 *
 * ── THE FOUR CLAIMS, AND WHY EACH ONE IS HERE ───────────────────────────────
 *
 *  A. **The detector fires on the unredacted body.** First, always. A redaction
 *     test whose input never contained money passes vacuously — CP8 wearing a
 *     currency symbol, and the exact reason `eval:money` asserts the
 *     UNREDACTED client_360 carries money before asserting the redacted one
 *     does not.
 *  B. **`redactMoney` alone does NOT protect the body.** This assertion looks
 *     backwards and is the most important one in the file: it demonstrates the
 *     gap the item is about. Field-level redaction walks keys; a ticket body is
 *     prose with no keys, so `stripDeep` copies "SGD 1,308.00" through
 *     untouched. If this assertion ever starts failing, `redact.ts` has grown a
 *     text path and this file's reason for existing has changed.
 *  C. **The synthesis path removes it, and the gate passes.**
 *  D. **The gate REFUSES when redaction is defeated.** Proven by breaking it:
 *     money is re-inserted after redaction and `assertNoMoney` must throw. A
 *     gate nobody has watched fire is a gate nobody knows is wired up —
 *     CLAUDE.md's own rule, learned from a pre-push hook whose six green tests
 *     were reporting the exit code of `echo`.
 *
 * TICKET 28957 IS IN `v_ticket_corpus`. Human, resolved, and therefore inside
 * the exact population 16.E.6 synthesises from. It is not an edge case someone
 * went looking for; it is a receipt sitting in the corpus with SGD 1,308.00 in
 * its subject line and again in its body.
 */
import { redactMoney } from "../lib/brain/redact.ts";
import {
  findMoney,
  redactMoneyText,
  redactEntry,
  redactForWrite,
  assertNoMoney,
  MoneySurvivedError,
  MONEY_PLACEHOLDER,
} from "../lib/brain/synthesis-redact.ts";
import { fetchTicket } from "../scripts/synthesis-fetch.mjs";
import { v2Client, loadEnvLocal } from "../scripts/corpus-measure.mjs";

const env = loadEnvLocal();
const hasFreshdeskCredentials = Boolean(env.FRESHDESK_DOMAIN && env.FRESHDESK_API_KEY);
const hasSupabaseCredentials = Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);
const EXPLICIT_OFFLINE = process.argv.includes("--offline");
// Auto-detected, not just the explicit flag: fetchTicket() and v2Client() both
// throw a plain Error when their credentials are absent, and neither call below
// is inside a try/catch — an uncaught throw here is the exact failure mode
// evals/truth-conflicts.mjs had (CLAUDE.md). Missing EITHER credential set
// falls back to the same all-or-nothing OFFLINE this file already had before
// --offline existed as an auto-detected state, not only a chosen one.
const OFFLINE = EXPLICIT_OFFLINE || !hasFreshdeskCredentials || !hasSupabaseCredentials;
const OFFLINE_REASON = EXPLICIT_OFFLINE
  ? "--offline"
  : !hasFreshdeskCredentials && !hasSupabaseCredentials
    ? "no Freshdesk or Supabase credentials in this environment (expected in CI / npm run gate)"
    : !hasFreshdeskCredentials
      ? "no Freshdesk credentials (FRESHDESK_DOMAIN / FRESHDESK_API_KEY) in this environment"
      : "no Supabase credentials (NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY) in this environment";
/** A real ticket in v_ticket_corpus whose body quotes a paid amount. */
const MONEY_TICKET = "28957";

let failures = 0;
let checks = 0;

function check(ok, label, detail) {
  checks++;
  if (ok) console.log(`  ok    ${label}`);
  else {
    failures++;
    console.log(`  FAIL  ${label}${detail ? `\n        ${detail}` : ""}`);
  }
}

// ---------------------------------------------------------------------------
console.log("\nA REAL MONEY-BEARING TICKET FROM v_ticket_corpus");

let body = null;
let subject = null;
if (OFFLINE) {
  console.log(`  SKIPPED (${OFFLINE_REASON}): the live Freshdesk case is SKIPPED, not simulated.`);
} else {
  const t = await fetchTicket(env, MONEY_TICKET);
  body = t.text;
  subject = t.subject;
  console.log(`  ticket ${MONEY_TICKET}: ${t.bytes} bytes, body ${t.text.length} chars, ${t.ms}ms`);

  // ---- A. the detector fires on what actually arrived ---------------------
  const beforeSubject = findMoney(subject);
  const beforeBody = findMoney(body);
  check(
    beforeSubject.length > 0,
    "A1 · the unredacted SUBJECT is detected as money-bearing",
    `findMoney() returned nothing for: ${String(subject).slice(0, 90)}`
  );
  check(
    beforeBody.length > 0,
    "A2 · the unredacted BODY is detected as money-bearing",
    "findMoney() returned nothing — if this ticket changed, the whole suite is vacuous"
  );

  // ---- B. field-level redaction does not touch prose -----------------------
  // The body is placed on a key that is NOT in MONEY_FIELDS, which is what a
  // synthesis payload looks like: `{ ticket: { subject, body } }`.
  const fieldOnly = redactMoney({ ticket: { subject, body } }, false).data;
  const survived = findMoney(JSON.stringify(fieldOnly));
  check(
    survived.length > 0,
    "B1 · redactMoney/stripDeep alone leaves the amount in the body — the gap this item names",
    "stripDeep removed prose money; if that is now intended, synthesis-redact.ts needs rewriting, not this test"
  );
  check(
    JSON.stringify(fieldOnly).includes("1,308.00"),
    "B2 · the exact figure is still present after field-level redaction",
    "the receipt no longer contains 1,308.00 — pick a new MONEY_TICKET"
  );

  // ---- C. the synthesis path removes it -----------------------------------
  const written = redactForWrite({
    title: subject,
    content: body,
    context: { ticket: { freshdesk_ticket_id: MONEY_TICKET, subject } },
  });
  check(
    findMoney(written.entry.title).length === 0,
    "C1 · no money survives into the entry TITLE",
    written.entry.title
  );
  check(
    findMoney(written.entry.content).length === 0,
    "C2 · no money survives into the entry CONTENT",
    written.entry.content.slice(0, 200)
  );
  check(
    !written.entry.content.includes("1,308.00") && !written.entry.title.includes("1,308.00"),
    "C3 · the literal figure is gone from both surfaces"
  );
  check(
    written.entry.content.includes(MONEY_PLACEHOLDER),
    "C4 · a placeholder is left behind, so the removal is visible rather than reading as 'no price was discussed'",
    written.entry.content.slice(0, 200)
  );
  check(
    written.removed.length > 0,
    `C5 · the removal is recorded for the audit trail (${written.removed.length} figure(s))`
  );

  console.log("\n  ---- what would have been written ----");
  console.log(
    written.entry.content
      .split("\n")
      .filter((l) => l.trim())
      .slice(0, 6)
      .map((l) => `  | ${l.slice(0, 110)}`)
      .join("\n")
  );
}

// ---------------------------------------------------------------------------
console.log("\nA REAL CONTRACT VALUE FROM THE LIVE DATABASE");

if (OFFLINE) {
  console.log(`  SKIPPED (${OFFLINE_REASON}).`);
} else {
  const sb = v2Client(env);
  const { data, error } = await sb
    .from("maintenance_plans")
    // No `currency` column on this table — every figure Laravel carries is SGD.
    // Asked for one on the first run and PostgREST answered with an error and a
    // null `data`, which reads as "no money-bearing plans exist" if the error
    // is not checked. It is checked.
    .select("id, project_name, contract_value, man_hours, bal_man_hours")
    .not("contract_value", "is", null)
    .gt("contract_value", 0)
    .limit(1);
  // Unchecked, a bad column name here returns null data and this whole section
  // would report "no money-bearing plans" while proving nothing (CLAUDE.md).
  if (error) throw new Error(`maintenance_plans: ${error.message}`);
  const plan = (data ?? [])[0];
  check(!!plan, "D0 · a plan with a real contract value exists to test against");

  if (plan) {
    // What a synthesis prompt's structured context looks like: the plan row,
    // plus the same figure repeated in prose the way a model would write it.
    const entry = {
      title: `Renewal handling for ${plan.project_name}`,
      content:
        `The client renewed the plan. The contract value on file is ` +
        `SGD ${Number(plan.contract_value).toLocaleString("en-US")}. ` +
        `They had 8 hours of service credits remaining and used 3 hours on the fix.`,
      context: { maintenance_plans: [plan] },
    };

    check(findMoney(entry.content).length > 0, "D1 · the unredacted entry is detected as money-bearing");

    const written = redactForWrite(entry);
    check(
      findMoney(written.entry.content).length === 0,
      "D2 · the prose figure is gone",
      written.entry.content
    );
    check(
      !JSON.stringify(written.entry.context).includes(String(plan.contract_value)),
      "D3 · the structured contract_value is gone — redactMoney's field walk, reused rather than reimplemented"
    );
    check(
      /8 hours/.test(written.entry.content) && /3 hours/.test(written.entry.content),
      "D4 · SERVICE CREDITS SURVIVE. Hours are operational and deliberately not restricted",
      written.entry.content
    );
  }
}

// ---------------------------------------------------------------------------
console.log("\nTHE GATE REFUSES WHEN REDACTION IS DEFEATED (proven by breaking it)");

{
  const redacted = redactEntry({ title: "Hosting renewal", content: "Nothing commercial here." });
  let threw = null;
  try {
    assertNoMoney(redacted);
  } catch (e) {
    threw = e;
  }
  check(threw === null, "E1 · a clean entry passes the gate", threw ? String(threw.message) : "");

  // Money re-inserted AFTER redaction, which is what a bug in a future writer
  // looks like: build the entry, redact it, then interpolate one more field.
  const defeated = { ...redacted, entry: { ...redacted.entry, content: "Renewal quoted at SGD 4,200." } };
  let caught = null;
  try {
    assertNoMoney(defeated);
  } catch (e) {
    caught = e;
  }
  check(caught instanceof MoneySurvivedError, "E2 · the gate THROWS when money is present at write time", caught ? caught.name : "nothing was thrown");
  check(
    caught && /4,200/.test(caught.message),
    "E3 · the refusal names the figure it found, so the fix is one read away",
    caught ? caught.message : ""
  );
}

// ---------------------------------------------------------------------------
console.log("\nWHAT MUST AND MUST NOT BE TREATED AS MONEY");

const CASES = [
  ["SGD 1,308.00", true, "currency then amount"],
  ["S$64.80", true, "S$ without a space"],
  ["$12,000", true, "bare dollar sign"],
  ["USD 500", true, "USD"],
  ["RM 200", true, "ringgit"],
  ["1,635.00 SGD", true, "amount then currency"],
  ["500 dollars", true, "amount then the word"],
  ["the price is 1200", true, "commercial noun near a figure"],
  ["total comes to 3,450.50", true, "noun then amount with decimals"],
  ["quoted at $2.5k", true, "scale suffix"],
  ["8 hours of service credits remaining", false, "SERVICE CREDITS ARE NOT MONEY"],
  ["the cost covers 3 hours", false, "a noun followed by an HOURS quantity is not a figure"],
  ["bal_man_hours is 42", false, "man-hours"],
  ["WordPress 6.4.2", false, "a version number"],
  ["ticket 28957", false, "an id"],
  ["call us on 6555 3687", false, "a phone number"],
  ["Error 404 on the contact page", false, "an HTTP status"],
  ["updated 12 plugins", false, "a plain count"],
];

for (const [text, shouldFire, why] of CASES) {
  const hits = findMoney(text);
  check(
    shouldFire ? hits.length > 0 : hits.length === 0,
    `${shouldFire ? "detects" : "ignores"} · ${why} · ${JSON.stringify(text)}`,
    hits.length ? `matched ${hits.map((h) => `${h.rule}:"${h.text}"`).join(", ")}` : "no match"
  );
}

// One end-to-end shape: the placeholder must not itself look like money, or the
// gate would refuse everything it had just cleaned.
{
  const out = redactMoneyText("Paid SGD 1,308.00 and then USD 500 for the migration.");
  check(findMoney(out.text).length === 0, "the placeholder does not re-trigger the detector", out.text);
  check(out.hits.length >= 2, `both figures were recorded (${out.hits.length})`);
}

// ---------------------------------------------------------------------------
console.log(`\n${checks - failures}/${checks} checks passed${OFFLINE ? ` (offline: live cases skipped — ${OFFLINE_REASON})` : ""}`);
if (failures) process.exit(1);
