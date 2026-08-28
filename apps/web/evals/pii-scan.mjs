#!/usr/bin/env node
/**
 * THE PII SCAN — 16.B.2. What it must catch, and what it must NOT.
 *
 *   node evals/pii-scan.mjs              # fixtures + the live corpus
 *   node evals/pii-scan.mjs --no-live    # fixtures only (CI has no env)
 *   node evals/pii-scan.mjs --seed <id>  # PROVE IT CAN FAIL, see below
 *
 * ── WHY THIS EXISTS AT ALL: CP8 ─────────────────────────────────────────────
 *
 * The live corpus holds ZERO findings as of 2026-08-27 (it held exactly ONE —
 * the UptimeRobot password — from 2026-08-24 until the source SOP was hand-
 * edited that day; see section 8's own header for the full story). All ten
 * rules fire on nothing today. **A clean scan of a clean corpus is not
 * evidence that a scanner works**, in the same way an empty row cannot
 * corroborate a merge and an erroring tool looks like an empty one. So the
 * rules are proved on PLANTED values, and each one is planted in the shape a
 * person would actually paste into an SOP rather than in the shape the regex
 * was written for.
 *
 * ── THE FALSE POSITIVE IS THE POINT, AND IT IS MEASURED FROM REAL TEXT ──────
 *
 * Section 3's table is the largest, and its cases are not invented: every one
 * is a verbatim fragment of the live SOPs that a naive rule scored as a hit.
 * Seven "Singapore phone numbers" that are pieces of Lark open_ids and Google
 * Sheets URLs, seven prose mentions of "password" in the SLA and the hardening
 * checklist, 138 "high-entropy tokens", 15 role mailboxes, 21 colleagues named
 * on purpose. A scanner that reports those is switched off inside a week, and
 * then the one real credential goes unreported with a green tick beside it.
 *
 * ── PROVED IT CAN FAIL, BY SEEDING ──────────────────────────────────────────
 *
 * A suite nobody has watched go red is a suite nobody has checked. Each seed
 * breaks ONE property and the run must go red in that section and only there:
 *
 *   --seed no-mask       masking of DocxXML and URLs is switched off
 *                        → the FALSE-POSITIVE table fails (open_id fragments
 *                          become phone numbers again)
 *   --seed no-checksum   the NRIC/Luhn/value-shape validators stop running
 *                        → the FALSE-POSITIVE table fails (`S1234567A`, a
 *                          wrong check digit, and `Password: see the vault`)
 *   --seed no-redact     the redactor returns its input
 *                        → the REDACTION table fails, and `assertNoSecrets`
 *                          catches it, which is the gate doing its job
 *   --seed silent        the scanner finds nothing, ever
 *                        → every MUST-FIRE table fails; the FALSE-POSITIVE
 *                          table PASSES, which is the point: a scanner that
 *                          passes every false-positive test may be doing
 *                          nothing at all
 */
import {
  findPii,
  redactSecrets,
  scanDocument,
  assertNoSecrets,
  piiMode,
  isValidNric,
  isLuhnValid,
  maskBenign,
  hashSecretValue,
  PII_RULES,
  SECRET_PLACEHOLDER,
  PII_SCANNER_VERSION,
} from "../lib/brain/pii-scan.ts";

const argv = process.argv.slice(2);
const seed = argv.includes("--seed") ? argv[argv.indexOf("--seed") + 1] : null;
const skipLive = argv.includes("--no-live");

// ---------------------------------------------------------------------------
// The subject under test — the real module, or a seeded break of it.
//
// The seeds drive the REAL match loop through its documented `ScanOptions`
// rather than through a copy of the loop living here. A copy can fail for a
// reason other than the one it was seeded with, and this repo already records
// that a test failing for the wrong reason is worse than one failing for the
// right one.
// ---------------------------------------------------------------------------
function subjectFor(id) {
  const real = { findPii: (t) => findPii(t), redactSecrets };
  switch (id) {
    case null:
    case undefined:
      return real;
    case "no-mask":
      return { ...real, findPii: (t) => findPii(t, { skipMasks: true }) };
    case "no-checksum":
      return { ...real, findPii: (t) => findPii(t, { skipValidators: true }) };
    case "no-redact":
      return { ...real, redactSecrets: (t) => ({ text: String(t ?? ""), removed: [] }) };
    case "silent":
      return { findPii: () => [], redactSecrets: (t) => ({ text: String(t ?? ""), removed: [] }) };
    default:
      console.error(`unknown seed "${id}"`);
      process.exit(2);
  }
}
const S = subjectFor(seed);

let pass = 0;
let fail = 0;
const failures = [];
function check(section, name, ok, detail) {
  if (ok) pass++;
  else {
    fail++;
    failures.push(`${section} / ${name}${detail ? ` — ${detail}` : ""}`);
  }
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${!ok && detail ? `  (${detail})` : ""}`);
}

const rulesOf = (t) => [...new Set(S.findPii(t).map((h) => h.rule))];
const familiesOf = (t) => [...new Set(S.findPii(t).map((h) => h.family))];

// ---------------------------------------------------------------------------
// 1. SECRETS — must fire, and must land in the `secret` family
// ---------------------------------------------------------------------------
//
// Every one is written the way a support engineer types it into a wiki page,
// not the way the regex reads. The first case is the real one, character for
// character, from the "Maintenance Report" SOP.
console.log("\n1. SECRET — must fire");
const SECRETS = [
  ["the real finding, verbatim", "Uptime Robot Account\n- support@verzdesign.com\n- etc\nPassword: **Verz123\\$%**", "credential-assignment"],
  ["password with 'is'", "the cPanel password is Tr0ub4dor&3 for that account", "credential-assignment"],
  ["equals sign", "API key = 9f2Ab7Kq1ZzX for the staging site", "credential-assignment"],
  ["lowercase noun, colon", "pwd: Sup3rSecret!", "credential-assignment"],
  ["AWS access key id", "set AWS_ACCESS_KEY_ID to AKIAIOSFODNN7EXAMPLE", "provider-key"],
  ["Slack bot token", "the webhook uses xoxb-1234567890-ABCDEFGHIJKLMNOP", "provider-key"],
  ["Stripe live key", "billing key sk_live_51H8xKqLm2ZrPqW0e", "provider-key"],
  ["Google API key", "maps key AIzaSyD3kQ8vN1pLmXcVbZaQwErTyUiOpAsDfGh", "provider-key"], // 39 chars total (AIza + 35) -- the real shape; the previous fixture had 40 and matched nothing
  ["PEM private key", "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIB", "private-key"],
  ["service JWT", "auth: eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N", "bearer-jwt"],
  ["db connection string", "connect to mysql://verz:hunter2@db.internal:3306/main", "url-credentials"],
  ["basic auth in a URL", "open https://admin:LetMeIn99@panel.example.com/login", "url-credentials"],
  ["key in a query string", "GET https://api.example.com/v1/sites?api_key=abcdef1234567890xyz", "query-secret"],
];
for (const [name, text, rule] of SECRETS) {
  const rules = rulesOf(text);
  check("SECRET", name, rules.includes(rule), `got [${rules.join(",") || "nothing"}], wanted ${rule}`);
}
check(
  "SECRET",
  "every secret case lands in the `secret` family",
  SECRETS.every(([, t]) => familiesOf(t).includes("secret")),
  "a rule in the wrong family gets the wrong on-hit behaviour"
);

// ---------------------------------------------------------------------------
// 2. PERSONAL — must fire, and must NOT be treated as a secret
// ---------------------------------------------------------------------------
console.log("\n2. PERSONAL — must fire");
const PERSONAL = [
  ["NRIC, valid check digit", "client confirmed identity, NRIC S1234567D", "nric-fin"],
  ["FIN, valid check digit", "the contractor's FIN is F2345678T", "nric-fin"],
  ["phone with a marker", "call her on 9123 4567 if urgent", "phone-contact"],
  ["phone, HP: prefix", "HP: 81234567 (client's own line)", "phone-contact"],
  ["phone, explicit +65", "reachable at +65 8123 4567 after hours", "phone-contact"],
  ["contact ... at ... number", "please contact the owner at 91234567", "phone-contact"],
  ["payment card, Luhn valid", "she read out the card 4111 1111 1111 1111 over the phone", "payment-card"],
  ["Singapore address", "site visit at 30 Cecil Street, Singapore 049712", "address-sg"],
];
for (const [name, text, rule] of PERSONAL) {
  const rules = rulesOf(text);
  check("PERSONAL", name, rules.includes(rule), `got [${rules.join(",") || "nothing"}], wanted ${rule}`);
}
check(
  "PERSONAL",
  "no personal case is classed as a secret",
  PERSONAL.every(([, t]) => !S.findPii(t).some((h) => h.family === "secret")),
  "a personal hit classed as a secret would REDACT an SOP's meaning away"
);

// ---------------------------------------------------------------------------
// 3. MUST BE CLEAN — every case is real text from the live corpus
// ---------------------------------------------------------------------------
console.log("\n3. FALSE POSITIVES — must stay quiet (all verbatim from the SOPs)");
const CLEAN = [
  // the seven naive "phone numbers", at their real sources
  ['open_id inside a cite tag', '<cite type="user" user-id="ou_f44b6990e97fbe9c765409066ad6f959" user-name="Akashdeep"></cite>'],
  ['open_id, second colleague', '<cite type="user" user-id="ou_6a080fdf81002588ca7fbcd341ccaeab" user-name="Rupash"></cite>'],
  ['Google Sheets gid parameter', 'https://docs.google.com/spreadsheets/d/1tTDgQxA3WZQxKwTWf3EsUJC1ueiVRmEQ7jY25COUCNM/edit?gid=1613094154#gid=1613094154'],
  ['open_id, third colleague', '<cite type="user" user-id="ou_abf65cc81970bba383453423e5658286" user-name="Eric 22 Sep on leave"></cite>'],
  // the seven prose mentions of a credential noun
  ["SLA confidentiality clause", "Confidential Information includes, but is not limited to:\n\n- Login credentials and passwords\n- Website files and databases"],
  ["hardening checklist", "Remove/ disable unused services and software. Change all default usernames and passwords"],
  ["mail troubleshooting list", "Where applicable, request client to check:\n- Mailbox quota/storage\n- Password/login validity"],
  ["migration prerequisite", "Require all the email address with their passwords for the migration"],
  ["password with no value", "Password: see the vault"],
  ["password behind a placeholder", "Password: <redacted by IT>"],
  // Lark object tokens
  ["sheet embed token", '<sheet sheet-id="eDbPVp" token="Ns1IsdFNJhsguWtovi7lPo9GgmU"></sheet>'],
  ["whiteboard embed token", '<whiteboard token="Awl5wYEj3h5O4dbHX4ulWRh0ggh"></whiteboard>'],
  ["Lark drive signed image URL", "![](https://internal-api-drive-stream-sg.larksuite.com/space/api/box/stream/download/authcode/?code=M2E0MGRmZWUwNDJhMGM3ZWEyMWY0ZjFhM2NlMmE1ZTdfNjg1NjUyODZkYThkZDFhYzE2NjFkYjAzOWVhNDkyMjFfSUQ6NzY2MDIwMjMzMjA5Njg0MzQ5MF8xNzg2ODQ5MjM2OjE3ODY4NTI4MzZfVjM)"],
  // the deliberate exclusions
  ["role mailbox", "For all maintenance issues, email support@verzdesign.com"],
  ["vendor desk mailbox", "Escalate hosting to Assist@vodien.com and CSP issues to sea1_ops@crayon.com"],
  ["escalation naming a colleague", "Escalate maintenance-plan renewals to Jen and domain renewals to Janice"],
  ["a price in the price list", "Small corporate site $1,000. Ecommerce/Custom site from $1,500-$2,500"],
  // near-misses that must not fire
  ["NRIC shape, WRONG check digit", "reference S1234567A on the invoice"],
  ["a long ticket number", "ticket 20250814 raised at 10:30 and closed the same day"],
  ["an 8-digit order number, no marker", "order 38345342 is pending with the registrar"],
  ["a URL slug that looks like a token", "https://www.microsoft.com/compare-all-microsoft-365-business-products"],
  ["a date range", "the plan runs 01/04/2025 to 31/03/2026"],
  ["a 16-digit number that fails Luhn", "reference number 1234 5678 9012 3456"],
  ["'call' near a year, not a number", "call the client back in 2026 to renew"],
  ["a postal code with no city word", "unit 049712 in the building directory"],
];
for (const [name, text] of CLEAN) {
  const hits = S.findPii(text);
  check("CLEAN", name, hits.length === 0, `fired: ${hits.map((h) => `${h.rule}:${JSON.stringify(h.text.slice(0, 30))}`).join(", ")}`);
}

// ---------------------------------------------------------------------------
// 4. REDACTION — the span goes, the label stays, and the gate re-scans
// ---------------------------------------------------------------------------
console.log("\n4. REDACTION");
{
  const src = "Uptime Robot Account\n- support@verzdesign.com\nPassword: **Verz123\\$%**\n";
  const out = S.redactSecrets(src).text;
  check("REDACT", "the secret value is gone", !out.includes("Verz123"), JSON.stringify(out.slice(0, 90)));
  check("REDACT", "the placeholder is present", out.includes(SECRET_PLACEHOLDER));
  check(
    "REDACT",
    "the label survives, so the reader knows what was removed",
    /Password:/.test(out),
    "a bare placeholder in a list of mailboxes says nothing"
  );
  check(
    "REDACT",
    "surrounding text is untouched",
    out.includes("support@verzdesign.com") && out.includes("Uptime Robot Account"),
    "the redactor cut too wide"
  );
  check(
    "REDACT",
    "re-scanning the OUTPUT finds no secret",
    findPii(out).filter((h) => h.family === "secret").length === 0,
    "the placeholder itself re-triggers a rule, or the redaction missed"
  );
}
{
  // Two secrets in one document, one inside the other's span. Replacing left to
  // right, or replacing an inner span before an outer one, cuts the wrong bytes.
  const src = "step 1: mysql://verz:hunter2@db.internal/main\nstep 2: Password: Zx9!qWe4\nstep 3: done";
  const out = S.redactSecrets(src).text;
  check("REDACT", "two secrets in one document", !out.includes("hunter2") && !out.includes("Zx9!qWe4"), JSON.stringify(out));
  check("REDACT", "text after the last secret survives", out.includes("step 3: done"));
}
{
  // A personal identifier must come through a redaction UNCHANGED. This is the
  // whole two-family design in one assertion.
  const src = "the client's NRIC is S1234567D and the hosting password is Zx9!qWe4";
  const out = S.redactSecrets(src).text;
  check("REDACT", "a personal identifier is NOT redacted", out.includes("S1234567D"), JSON.stringify(out));
  check("REDACT", "the credential beside it IS", !out.includes("Zx9!qWe4"));
}
{
  // The gate. `assertNoSecrets` re-scans what would actually be written and
  // throws rather than reporting to a caller who might not check.
  const doc = { title: "Ops", content: "Password: Zx9!qWe4" };
  let threwOnGood = false;
  try {
    assertNoSecrets(scanDocument(doc, "enforce"));
  } catch {
    threwOnGood = true;
  }
  check("GATE", "a properly redacted scan passes the gate", !threwOnGood);

  let threwOnBad = false;
  try {
    assertNoSecrets({ title: "Ops", content: "Password: Zx9!qWe4", secrets: [], personal: [], verdict: "clean", mustRotate: false, scannerVersion: "x" });
  } catch {
    threwOnBad = true;
  }
  check("GATE", "an UNREDACTED scan is refused", threwOnBad, "the gate reported instead of throwing");
}

// ---------------------------------------------------------------------------
// 5. MODES and VERDICTS
// ---------------------------------------------------------------------------
console.log("\n5. MODE");
check("MODE", "default is enforce", piiMode(null) === "enforce" && piiMode(undefined) === "enforce");
check("MODE", "'flag' and 'off' are honoured", piiMode("flag") === "flag" && piiMode(" OFF ") === "off");
check(
  "MODE",
  "an unrecognised value reads as enforce, NEVER as off",
  piiMode("everyone_please") === "enforce" && piiMode("") === "enforce",
  "a typo in a settings row must not disable a security control"
);
{
  const doc = { title: "Ops", content: "Password: Zx9!qWe4 and NRIC S1234567D" };
  const enforced = scanDocument(doc, "enforce");
  const flagged = scanDocument(doc, "flag");
  const offed = scanDocument(doc, "off");
  check("MODE", "enforce redacts and says 'redacted:'", !enforced.content.includes("Zx9!qWe4") && enforced.verdict.startsWith("redacted:"), enforced.verdict);
  check("MODE", "flag detects but changes NOTHING", flagged.content === doc.content && flagged.verdict.startsWith("found:"), flagged.verdict);
  check(
    "MODE",
    "'found:' and 'redacted:' are different words for different claims",
    flagged.verdict !== enforced.verdict,
    "a verdict that says redacted when nothing was removed is the worst available lie"
  );
  check("MODE", "off scans nothing and returns an empty verdict", offed.verdict === "" && offed.content === doc.content);
  check("MODE", "the personal hit is flagged in both scanning modes", enforced.verdict.includes("flagged:nric-fin") && flagged.verdict.includes("flagged:nric-fin"), enforced.verdict);
}

// ---------------------------------------------------------------------------
// 6. The validators, on their own
// ---------------------------------------------------------------------------
console.log("\n6. CHECKSUMS");
check("NRIC", "S1234567D is valid", isValidNric("S1234567D"));
check("NRIC", "S1234567A is not", !isValidNric("S1234567A"));
check("NRIC", "F2345678T is valid", isValidNric("F2345678T"));
check("NRIC", "a lowercase spelling still validates", isValidNric("s1234567d"));
check("LUHN", "4111111111111111 passes", isLuhnValid("4111 1111 1111 1111"));
check("LUHN", "1234567890123456 fails", !isLuhnValid("1234567890123456"));

console.log("\n7. MASKING");
{
  const src = '<cite user-id="ou_f44b6990e97fbe9c765409066ad6f959"></cite>';
  const masked = maskBenign(src);
  check("MASK", "masking preserves length, so offsets stay true", masked.length === src.length, `${src.length} -> ${masked.length}`);
  check("MASK", "the tag is gone", !masked.includes("ou_f44b"));
}
{
  // The mask must not eat text BETWEEN tags — a password in a table cell.
  const src = "<td><b>Password</b></td><td>Zx9!qWe4</td>";
  check("MASK", "text between tags survives masking", maskBenign(src).includes("Zx9!qWe4"), JSON.stringify(maskBenign(src)));
}
check(
  "RULES",
  "every rule declares a family and a reason",
  PII_RULES.every((r) => (r.family === "secret" || r.family === "personal") && r.why && r.why.length > 40),
  "a rule with no stated reason is one nobody can argue with later"
);

// ---------------------------------------------------------------------------
// 8. THE LIVE CORPUS
// ---------------------------------------------------------------------------
//
// Fixtures prove the rules do what their author meant. They cannot prove the
// rules are safe against 127 KB of text nobody wrote for them. Same discipline
// as `eval:money` running against the live database rather than a fixture.
//
// The assertion is EXACT, not "at most one": the corpus holds precisely zero
// credentials and zero personal identifiers, re-measured 2026-08-27. It held
// one -- the UptimeRobot password this whole item exists because of -- from
// 2026-08-24 until 2026-08-27, when the "Maintenance Report" SOP was edited
// at the source: the line that read `Password: Verz123$%` (block
// EW3ud2tN0oXKfpxIOkIl3B5MgMf, unchanged) now reads `Password: Our Default
// Password`, which no longer matches credential-assignment at all -- the
// captured group stops at the first space ("Our", 3 characters, fails
// looksLikeSecretValue's length floor). Confirmed directly against the live
// document (revision 1493 to 1498), not inferred from this eval's own result.
// A new finding from here means either somebody pasted something, or a rule
// widened. Both are worth a red run.
if (!skipLive) {
  console.log("\n8. LIVE CORPUS");
  let sb = null;
  try {
    const m = await import("../scripts/corpus-measure.mjs");
    sb = m.v2Client(m.loadEnvLocal());
  } catch (e) {
    console.log(`  skipped — no credentials (${String(e.message ?? e).slice(0, 60)})`);
  }
  if (sb) {
    const { data, error } = await sb
      .from("knowledge_documents")
      .select("id, title, content, deleted_at");
    if (error) throw new Error(`select knowledge_documents: ${error.message}`);
    const live = data.filter((d) => !d.deleted_at);

    const secretDocs = [];
    const personalDocs = [];
    for (const d of live) {
      const hits = S.findPii(`${d.title}\n${d.content}`);
      if (hits.some((h) => h.family === "secret")) secretDocs.push(d.title);
      if (hits.some((h) => h.family === "personal")) personalDocs.push(`${d.title}: ${hits.filter((h) => h.family === "personal").map((h) => h.rule).join(",")}`);
    }

    check("LIVE", `${live.length} documents scanned`, live.length >= 15, `only ${live.length}`);
    check(
      "LIVE",
      "no document holds a credential",
      secretDocs.length === 0,
      `got [${secretDocs.join(", ")}] — the source was cleaned 2026-08-27 (see header); any finding now is either a NEW paste or a widened rule, both worth a red run`
    );
    check(
      "LIVE",
      "no document trips a personal rule",
      personalDocs.length === 0,
      `fired on: ${personalDocs.join(" | ")}`
    );

    // The false-positive assertion that would catch a widened rule, stated as a
    // number rather than as a feeling.
    const totalHits = live.reduce((n, d) => n + S.findPii(`${d.title}\n${d.content}`).length, 0);
    check("LIVE", "zero hits across the whole corpus", totalHits === 0, `${totalHits} hits`);
  }
}

// ---------------------------------------------------------------------------
// 9. EXCEPTIONS — 16.B.2.7, pii_scan_exceptions (migration 0165)
// ---------------------------------------------------------------------------
//
// Fixture-only, deliberately: the live corpus no longer carries a real
// credential to exempt (section 8's own header), so this proves the
// DISCRIMINATION itself against constructed values rather than against
// whatever happens to be live today. Three properties, each a real way this
// mechanism could have been wrong rather than merely present:
//   (a) the exact approved value is left alone, in both scanDocument's
//       content AND redactSecrets' own output;
//   (b) a DIFFERENT value matching the SAME rule, in the SAME call, is still
//       caught — hash-scoped, not rule-scoped, so a second real leak next to
//       an approved one is not silently covered by the same exemption;
//   (c) assertNoSecrets — the gate a caller actually relies on — does not
//       throw on the approved value and DOES throw on the unapproved one,
//       proving the mechanism at the one point a real script depends on it.
console.log("\n9. EXCEPTIONS — hash-scoped, not rule-scoped");
{
  const approvedValue = "Sv7$mK2pQx";
  const otherValue = "AKIAABCDEFGHIJKLMNOP1234";
  const approvedHash = hashSecretValue(approvedValue);
  const exempt = new Set([approvedHash]);

  const doc = {
    title: "Fixture SOP",
    content: `Shared account.\nPassword: ${approvedValue}\napi_key: ${otherValue}\n`,
  };

  const scanNoExempt = scanDocument(doc, "enforce");
  check(
    "EXCEPTIONS",
    "sanity: with no exemption set, BOTH values are found and redacted",
    scanNoExempt.secrets.length === 2 && !scanNoExempt.content.includes(approvedValue) && !scanNoExempt.content.includes(otherValue),
    JSON.stringify({ n: scanNoExempt.secrets.length, content: scanNoExempt.content })
  );

  const scanExempt = scanDocument(doc, "enforce", exempt);
  check(
    "EXCEPTIONS",
    "(a) the approved value survives in scanDocument's own content untouched",
    scanExempt.content.includes(`Password: ${approvedValue}`),
    scanExempt.content
  );
  check(
    "EXCEPTIONS",
    "(b) a DIFFERENT value matching the SAME rule is still redacted, not covered by the same exemption",
    !scanExempt.content.includes(otherValue) && scanExempt.content.includes(SECRET_PLACEHOLDER),
    scanExempt.content
  );
  check(
    "EXCEPTIONS",
    "the approved value is not reported as a finding, but the other one still is",
    scanExempt.secrets.length === 1 && scanExempt.secrets[0].cutText === otherValue,
    JSON.stringify(scanExempt.secrets.map((h) => h.rule))
  );
  check("EXCEPTIONS", "mustRotate is true — one real, unapproved finding remains", scanExempt.mustRotate === true);
  check("EXCEPTIONS", "verdict names only the surviving rule, not a clean bill it has not earned", scanExempt.verdict.startsWith("redacted:"), scanExempt.verdict);

  const redactedExempt = redactSecrets(doc.content, exempt);
  check(
    "EXCEPTIONS",
    "redactSecrets alone (the function sync-lark-wiki.mjs's scanDocument call wraps) agrees",
    redactedExempt.text.includes(approvedValue) && !redactedExempt.text.includes(otherValue),
    redactedExempt.text
  );

  // (c) THE GATE A REAL CALLER ACTUALLY DEPENDS ON.
  let threwOnApproved = false;
  try {
    assertNoSecrets(
      { title: "Fixture SOP", content: `Password: ${approvedValue}\n`, secrets: [], personal: [], verdict: "x", mustRotate: false, scannerVersion: "x" },
      exempt
    );
  } catch {
    threwOnApproved = true;
  }
  check("EXCEPTIONS", "(c) assertNoSecrets does NOT throw when the only survivor is the approved value", !threwOnApproved);

  let threwOnUnapproved = false;
  try {
    assertNoSecrets(
      { title: "Fixture SOP", content: `Password: ${otherValue}\n`, secrets: [], personal: [], verdict: "x", mustRotate: false, scannerVersion: "x" },
      exempt
    );
  } catch {
    threwOnUnapproved = true;
  }
  check("EXCEPTIONS", "(c) assertNoSecrets STILL throws on a value that was never approved, exemption set non-empty", threwOnUnapproved);

  // Every other real caller (teaching.ts, synthesis-write.mjs) never passes
  // this parameter at all -- the exact same call as before 16.B.2.7 existed
  // must still behave identically, or the "optional, unused elsewhere"
  // claim in pii-scan.ts's own header is untested prose.
  const scanNoParam = scanDocument(doc, "enforce");
  check(
    "EXCEPTIONS",
    "omitting the parameter entirely (every caller but sync-lark-wiki.mjs) reproduces the no-exemption behaviour exactly",
    scanNoParam.secrets.length === scanNoExempt.secrets.length && scanNoParam.content === scanNoExempt.content
  );
}

// ---------------------------------------------------------------------------
console.log(`\nscanner ${PII_SCANNER_VERSION}${seed ? `  [seeded: ${seed}]` : ""}`);
console.log(`${pass} passed, ${fail} failed`);
if (fail) {
  console.log("\nFAILURES");
  for (const f of failures) console.log(`  ${f}`);
}
// process.exit() HERE ABORTS ON WINDOWS: this eval opens a live Supabase
// connection for section 8 (LIVE CORPUS), and exiting while supabase-js
// still holds an undici keep-alive socket trips libuv's UV_HANDLE_CLOSING
// assertion on Node 24 Windows -- 15.4.2 and check-reasoners.mjs hit the
// identical failure. process.exitCode lets Node close the socket itself.
process.exitCode = fail ? 1 : 0;
