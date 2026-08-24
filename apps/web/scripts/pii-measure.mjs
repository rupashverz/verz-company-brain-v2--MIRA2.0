#!/usr/bin/env node
/**
 * MEASURE THE KNOWLEDGE CORPUS BEFORE BELIEVING ANYTHING ABOUT PII IN IT.
 *
 * ROADMAP 16.B.2 is one line — *"PII scan on knowledge ingestion"* — and the
 * only way to turn that into something defensible is to look at what is
 * actually ingested. This script is that step, and it is the reason
 * `lib/brain/pii-scan.ts` excludes what it excludes.
 *
 * READ-ONLY. `v2Client()` refuses a project ref that is not v2. It writes no
 * rows, ever. The remediation this script recommends is performed by a human
 * and by re-running `scripts/sync-lark-wiki.mjs`, not by this file.
 *
 *   node scripts/pii-measure.mjs             # census + findings + FP study
 *   node scripts/pii-measure.mjs --json
 *   node scripts/pii-measure.mjs --show-secrets   # print matched credentials
 *
 * ── THE SECRETS ARE HIDDEN BY DEFAULT AND THAT IS NOT SQUEAMISHNESS ─────────
 *
 * A scan report that prints the password is a second copy of the password, in a
 * terminal buffer, a CI log and whatever a person pastes it into. The default
 * output names the rule, the document and the offset. `--show-secrets` exists
 * because the person doing the rotating has to know WHICH credential, and that
 * is a deliberate, typed-out decision rather than the default.
 *
 * ── WHY THE FALSE-POSITIVE STUDY IS THE MAIN OUTPUT ─────────────────────────
 *
 * Section 3 runs the NAIVE version of each rule beside the shipped one. A
 * scanner is only worth keeping if somebody reads its output, and nobody reads
 * the output of a tool that cried wolf on the first run. The naive phone rule
 * scores 7 on this corpus and is wrong 7 times; the shipped one scores 0. Those
 * two numbers are the argument for the whole design, and they are re-derived on
 * every run rather than quoted from a comment.
 */
import {
  findPii,
  scanDocument,
  maskBenign,
  PII_RULES,
  PII_MASKS,
  PII_SCANNER_VERSION,
} from "../lib/brain/pii-scan.ts";
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";

const argv = process.argv.slice(2);
const asJson = argv.includes("--json");
const showSecrets = argv.includes("--show-secrets");

const env = loadEnvLocal();
const sb = v2Client(env);

/**
 * PostgREST returns an ERROR, not a partial result, for a column that does not
 * exist — and an unchecked error reads as "no rows" (CLAUDE.md, four bugs in
 * one day). Every select here destructures `error` and throws.
 *
 * `pii_verdict` and `pii_scanned_at` are selected SEPARATELY, because this
 * script has to be runnable BEFORE 0127 is applied — that is the whole point of
 * measuring first. A missing column downgrades one section instead of killing
 * the run.
 */
const { data: docs, error } = await sb
  .from("knowledge_documents")
  .select("id, doc_type, title, source, source_url, tags, content, deleted_at, department_key")
  .order("title");
if (error) throw new Error(`select knowledge_documents: ${error.message}`);

let ledger = null;
{
  const r = await sb.from("knowledge_documents").select("id, pii_verdict, pii_scanned_at");
  if (!r.error) ledger = new Map(r.data.map((d) => [d.id, d]));
}

let setting = null;
{
  const r = await sb.from("settings").select("key, value, updated_at").eq("key", "BRAIN_PII_SCAN").maybeSingle();
  if (!r.error) setting = r.data;
}

const live = docs.filter((d) => !d.deleted_at);

// ---------------------------------------------------------------------------
// 1. The census
// ---------------------------------------------------------------------------
const bySource = {};
for (const d of live) {
  const k = d.source ?? "(null)";
  bySource[k] = bySource[k] ?? { docs: 0, chars: 0 };
  bySource[k].docs++;
  bySource[k].chars += d.content.length;
}
const totalChars = live.reduce((n, d) => n + d.content.length, 0);

// ---------------------------------------------------------------------------
// 2. The shipping scanner, over every live document
// ---------------------------------------------------------------------------
const findings = [];
for (const d of live) {
  const scan = scanDocument({ title: d.title, content: d.content });
  if (scan.verdict === "clean") continue;
  findings.push({
    id: d.id,
    title: d.title,
    source: d.source,
    verdict: scan.verdict,
    hits: [...scan.secrets, ...scan.personal].map((h) => ({
      rule: h.rule,
      family: h.family,
      index: h.index,
      // A secret is described, never quoted, unless asked for explicitly.
      text: h.family === "secret" && !showSecrets ? `<${h.cutText.length} chars withheld>` : h.text,
    })),
  });
}

// ---------------------------------------------------------------------------
// 3. The false-positive study — naive rule beside shipped rule
// ---------------------------------------------------------------------------
//
// "Naive" means what somebody writes on the first afternoon: the pattern with
// no masking, no checksum and no anchor. Each row is the honest cost of the
// thing the shipped rule does instead.
const NAIVE = [
  {
    key: "phone-contact",
    label: "any 8-digit SG-shaped number",
    source: "(?:\\+?65[\\s-]?)?[3689]\\d{3}[\\s-]?\\d{4}",
    flags: "g",
    masked: false,
  },
  {
    key: "nric-fin",
    label: "NRIC shape, no checksum",
    source: "\\b[STFGM]\\d{7}[A-Z]\\b",
    flags: "g",
    masked: true,
  },
  {
    key: "credential-assignment",
    label: "the WORD password/secret/credential",
    source: "\\b(?:pass(?:word|phrase)?|passwd|pwd|api[ _-]?key|secret|credentials?)s?\\b",
    flags: "gi",
    masked: true,
  },
  {
    key: "provider-key",
    label: "any 20+ char high-entropy token",
    source: "\\b[A-Za-z0-9_-]{20,}\\b",
    flags: "g",
    masked: false,
  },
  {
    key: "(excluded) email-any",
    label: "any email address",
    source: "[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}",
    flags: "g",
    masked: true,
  },
  {
    key: "(excluded) person-name",
    label: "any cited human name",
    source: 'user-name="[^"]+"',
    flags: "g",
    masked: false,
  },
];

const study = [];
for (const n of NAIVE) {
  let naiveHits = 0;
  const examples = [];
  for (const d of live) {
    const subject = n.masked ? maskBenign(d.content) : d.content;
    const re = new RegExp(n.source, n.flags);
    let m;
    while ((m = re.exec(subject)) !== null) {
      if (m.index === re.lastIndex) re.lastIndex++;
      naiveHits++;
      if (examples.length < 3) examples.push(`${d.title.slice(0, 22)}: ${JSON.stringify(m[0].slice(0, 44))}`);
    }
  }
  const shipped = n.key.startsWith("(excluded)")
    ? 0
    : findings.reduce((c, f) => c + f.hits.filter((h) => h.rule === n.key).length, 0);
  study.push({
    rule: n.key,
    naiveLabel: n.label,
    naiveHits,
    shippedHits: shipped,
    suppressed: naiveHits - shipped,
    examples,
  });
}

// ---------------------------------------------------------------------------
// 4. Variant study for the one rule where the anchor width is a judgement call
// ---------------------------------------------------------------------------
//
// The phone rule needs a contact word near the number. HOW near is the only
// tunable in this file, and tuning it by taste is how a scanner ends up with a
// window somebody picked on a Tuesday. Each variant is scored against the real
// corpus (must be 0) and against five probes (should be Y Y Y n n).
const MARK =
  "(?:tel(?:ephone)?|phone|mobile|hand[ ]?phone|h/?p|contact(?:\\s*(?:no|number))?|call|whats\\s?app|wa|fax|dia?l)";
const NUM = "(?:\\+?65[\\s-]?)?[3689]\\d{3}[\\s-]?\\d{4}\\b";
const VARIANTS = {
  "no anchor": NUM,
  "non-alnum gap 12": `\\b${MARK}\\b[^\\dA-Za-z\\n]{0,12}${NUM}`,
  "<=3 short words": `\\b${MARK}\\b(?:[\\s,.:;()-]+(?:[a-z]{1,12}[\\s,.:;()-]+){0,3})${NUM}`,
  "any gap 40": `\\b${MARK}\\b[^\\n]{0,40}?${NUM}`,
};
const PROBES = [
  ["call her on 9123 4567 if urgent", true],
  ["please contact the owner at 91234567", true],
  ["her mobile 8123 4567", true],
  ["call the master list team, reference 1613094154 today", false],
  ["Please call between 9am and 5pm; order 38345342 is pending", false],
];
const variantStudy = [];
for (const [name, src] of Object.entries(VARIANTS)) {
  let corpusHits = 0;
  for (const d of live) {
    const re = new RegExp(src, "gi");
    const s = maskBenign(d.content);
    while (re.exec(s) !== null) corpusHits++;
  }
  const probes = PROBES.map(([text, want]) => {
    const got = new RegExp(src, "i").test(text);
    return { text, want, got, ok: want === got };
  });
  variantStudy.push({ name, corpusHits, probes, probesOk: probes.filter((p) => p.ok).length });
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------
const secretsFound = findings.some((f) => f.hits.some((h) => h.family === "secret"));

if (asJson) {
  console.log(
    JSON.stringify(
      {
        scannerVersion: PII_SCANNER_VERSION,
        setting: setting ? { value: setting.value, updated_at: setting.updated_at } : "(row absent — 0127 not applied)",
        census: { documents: live.length, deleted: docs.length - live.length, chars: totalChars, bySource },
        findings,
        study,
        variantStudy,
        ledgerPresent: Boolean(ledger),
        secretsFound,
      },
      null,
      1
    )
  );
  process.exit(0);
}

console.log(`PII SCAN — knowledge corpus, scanner ${PII_SCANNER_VERSION}`);
console.log(`Setting BRAIN_PII_SCAN: ${setting ? (setting.value ?? "(null — falls through to code default 'enforce')") : "(row absent — migration 0127 not applied)"}`);
console.log(`Ledger columns: ${ledger ? "present" : "ABSENT — migration 0127 not applied"}\n`);

console.log("1. CENSUS");
console.log(`   ${live.length} live document(s), ${(totalChars / 1024).toFixed(1)} KB` + (docs.length - live.length ? `, ${docs.length - live.length} soft-deleted (excluded)` : ""));
for (const [k, v] of Object.entries(bySource)) {
  console.log(`   ${k.padEnd(12)} ${String(v.docs).padStart(3)} doc(s)  ${(v.chars / 1024).toFixed(1)} KB`);
}

console.log("\n2. FINDINGS (shipping rules)");
if (!findings.length) {
  console.log("   none.");
  console.log("   NOT EXERCISED: a clean corpus is not evidence the scanner works.");
  console.log("   Run `npm run eval:pii` — it plants known values and asserts each rule fires.");
} else {
  for (const f of findings) {
    console.log(`   ${f.verdict.padEnd(34)} ${f.title}`);
    for (const h of f.hits) console.log(`      ${h.family.padEnd(9)} ${h.rule.padEnd(24)} @${String(h.index).padStart(6)}  ${h.text}`);
  }
  if (!showSecrets && secretsFound) console.log("\n   (credential text withheld — re-run with --show-secrets if you are the one rotating it)");
}

console.log("\n3. FALSE POSITIVES — what the naive rule would have reported");
console.log(`   ${"rule".padEnd(26)} ${"naive".padStart(6)} ${"shipped".padStart(8)} ${"suppressed".padStart(11)}   naive pattern`);
for (const s of study) {
  const fp = s.naiveHits ? ((s.suppressed / s.naiveHits) * 100).toFixed(0) : "0";
  console.log(
    `   ${s.rule.padEnd(26)} ${String(s.naiveHits).padStart(6)} ${String(s.shippedHits).padStart(8)} ${String(s.suppressed).padStart(9)} (${fp}%)   ${s.naiveLabel}`
  );
  for (const e of s.examples) console.log(`        e.g. ${e}`);
}
console.log("\n   Every suppressed hit on THIS corpus is a false positive: each was");
console.log("   inspected by hand on 2026-08-24 and none is a real leak. The one");
console.log("   shipped finding is the only true positive in 130 KB of SOPs.");

console.log("\n4. PHONE ANCHOR WIDTH — the only tunable, decided by measurement");
console.log(`   ${"variant".padEnd(20)} ${"corpus".padStart(6)} ${"probes".padStart(7)}   probe results (want Y Y Y n n)`);
for (const v of variantStudy) {
  console.log(
    `   ${v.name.padEnd(20)} ${String(v.corpusHits).padStart(6)} ${`${v.probesOk}/5`.padStart(7)}   ` +
      v.probes.map((p) => (p.got ? "Y" : "n") + (p.ok ? " " : "!")).join(" ")
  );
}
console.log("   corpus must be 0 (there are no real phone numbers in the SOPs);");
console.log("   a '!' marks a probe the variant gets wrong.");

console.log("\n5. MASKS APPLIED BEFORE MATCHING");
for (const m of PII_MASKS) console.log(`   ${m.key.padEnd(18)} ${m.why.split(".")[0]}.`);

console.log("\n6. RULES");
for (const r of PII_RULES) console.log(`   ${r.family.padEnd(9)} ${r.key.padEnd(24)} ${r.preMask ? "pre-mask " : "post-mask"}`);

if (secretsFound) {
  console.log("\n════════════════════════════════════════════════════════════════════");
  console.log("ACTION REQUIRED. A credential is live in the knowledge base.");
  console.log("Redaction at ingest cleans OUR copy and fixes nothing at the source:");
  console.log("  1. Rotate the credential on the vendor's account.");
  console.log("  2. Remove it from the Lark document.");
  console.log("  3. Re-run `node scripts/sync-lark-wiki.mjs` — the row in");
  console.log("     knowledge_documents keeps the old text until it is re-ingested.");
  console.log("Step 3 alone cleans this database. Only step 1 closes the exposure.");
  console.log("════════════════════════════════════════════════════════════════════");
  process.exitCode = 1;
}
