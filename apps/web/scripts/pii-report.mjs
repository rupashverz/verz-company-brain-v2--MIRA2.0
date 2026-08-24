#!/usr/bin/env node
/**
 * WHAT THE PII SCAN HAS ACTUALLY SEEN — the reader for 0127's columns.
 *
 * `knowledge_documents.pii_verdict` and `.pii_scanned_at` exist because of
 * 16.B.2. **This script is why they are allowed to exist**: §13 — a column
 * ships with the code that reads it, or it is a claim nobody checks.
 * `assistant_sources` is read today by exactly one thing, the admin page that
 * renders it, and `client.money` sat in the capability matrix for two days
 * gating nothing.
 *
 * READ-ONLY. `v2Client()` refuses a project ref that is not v2.
 *
 *   node scripts/pii-report.mjs
 *   node scripts/pii-report.mjs --json
 *
 * ── NULL IS NOT CLEAN, AND ON THIS TABLE THAT IS NOT A THEORETICAL POINT ────
 *
 * The unscanned count gets its own line, always, even at zero. Every document
 * ingested before this shipped has a null verdict — including the one holding a
 * live vendor password. A report that folded null into `clean` would put a tick
 * beside the exact row this whole item was built for. Same rule as unrated
 * feedback never becoming neutral, and as 0118's guard report.
 *
 * ── AND `clean` IS A CLAIM WITH A DATE ON IT ────────────────────────────────
 *
 * A verdict recorded by an older scanner is not a verdict from the current
 * rules. `pii_scanned_at` older than the last change to the rule set means
 * "clean under rules that have since changed", which is why the age of the
 * oldest scan is printed rather than left for somebody to work out. The fix is
 * always the same — re-run the sync — and saying so beats implying the corpus
 * is certified.
 */
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";
import { PII_SCANNER_VERSION, PII_RULES } from "../lib/brain/pii-scan.ts";

const argv = process.argv.slice(2);
const asJson = argv.includes("--json");

const env = loadEnvLocal();
const sb = v2Client(env);

const { data: setting, error: settingErr } = await sb
  .from("settings")
  .select("key, value, updated_at")
  .eq("key", "BRAIN_PII_SCAN")
  .maybeSingle();
if (settingErr) throw new Error(`select settings: ${settingErr.message}`);

const { data: rows, error } = await sb
  .from("knowledge_documents")
  .select("id, title, source, doc_type, department_key, pii_verdict, pii_scanned_at, deleted_at, updated_at")
  .order("title");
if (error) throw new Error(`select knowledge_documents: ${error.message}`);

const live = rows.filter((r) => !r.deleted_at);
const unscanned = live.filter((r) => r.pii_verdict == null);
const clean = live.filter((r) => r.pii_verdict === "clean");
const flagged = live.filter((r) => r.pii_verdict != null && r.pii_verdict !== "clean");

/** A verdict fans out into its family:rules parts. */
function parts(verdict) {
  return String(verdict ?? "")
    .split(";")
    .filter(Boolean)
    .map((p) => {
      const [kind, list] = p.split(":");
      return { kind, rules: (list ?? "").split(",").filter(Boolean) };
    });
}

const byRule = {};
for (const r of flagged) {
  for (const p of parts(r.pii_verdict)) {
    for (const rule of p.rules) {
      const k = `${p.kind}:${rule}`;
      byRule[k] = (byRule[k] ?? 0) + 1;
    }
  }
}

const scannedAt = live.map((r) => r.pii_scanned_at).filter(Boolean).sort();
const oldest = scannedAt[0] ?? null;

/**
 * A verdict naming a rule the scanner no longer has is a verdict from a
 * different scanner. Cheap to detect, and it is the drift that otherwise turns
 * a stale `clean` into a certification nobody re-derived.
 */
const known = new Set(PII_RULES.map((r) => r.key));
const unknownRules = [
  ...new Set(
    flagged.flatMap((r) => parts(r.pii_verdict).flatMap((p) => p.rules)).filter((k) => !known.has(k))
  ),
];

if (asJson) {
  console.log(
    JSON.stringify(
      {
        scannerVersion: PII_SCANNER_VERSION,
        setting: setting ? { value: setting.value, updated_at: setting.updated_at } : null,
        counts: { live: live.length, unscanned: unscanned.length, clean: clean.length, flagged: flagged.length },
        byRule,
        oldestScan: oldest,
        unknownRules,
        documents: flagged.map((r) => ({ id: r.id, title: r.title, verdict: r.pii_verdict, scanned_at: r.pii_scanned_at })),
      },
      null,
      1
    )
  );
  process.exit(0);
}

console.log(`PII SCAN LEDGER — scanner ${PII_SCANNER_VERSION}`);
console.log(
  `BRAIN_PII_SCAN: ${setting ? (setting.value ?? "(null — code default 'enforce')") : "(row absent — 0127 not applied)"}\n`
);

console.log(`  live documents   ${String(live.length).padStart(4)}`);
console.log(`  NOT SCANNED      ${String(unscanned.length).padStart(4)}   <- never counted as clean`);
console.log(`  clean            ${String(clean.length).padStart(4)}`);
console.log(`  with findings    ${String(flagged.length).padStart(4)}`);

if (unscanned.length) {
  console.log("\n  Unscanned documents have not been through ANY version of the rules.");
  console.log("  Re-run `node scripts/sync-lark-wiki.mjs` to scan them; there is no");
  console.log("  backfill, deliberately (see 0127's header).");
  for (const r of unscanned.slice(0, 20)) console.log(`    ${(r.source ?? "-").padEnd(11)} ${r.title}`);
  if (unscanned.length > 20) console.log(`    … and ${unscanned.length - 20} more`);
}

if (flagged.length) {
  console.log("\nFINDINGS");
  for (const r of flagged) {
    console.log(`  ${r.pii_verdict.padEnd(38)} ${r.title}`);
    console.log(`  ${" ".repeat(38)} scanned ${r.pii_scanned_at ?? "(unknown)"}`);
  }
  console.log("\nBY RULE");
  for (const [k, n] of Object.entries(byRule).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${String(n).padStart(4)}  ${k}`);
  }
  if (Object.keys(byRule).some((k) => k.startsWith("redacted:") || k.startsWith("found:"))) {
    console.log("\n  A `redacted:` or `found:` verdict means a CREDENTIAL was in the source");
    console.log("  document. Our copy is cleaned by re-ingesting; the credential itself is");
    console.log("  only made safe by rotating it at the vendor. Those are different jobs.");
  }
} else if (!unscanned.length) {
  console.log("\n  No findings on any scanned document.");
  console.log("  NOT EXERCISED: this is consistent both with a corpus that is clean and");
  console.log("  with a scanner that has been switched off. Read the BRAIN_PII_SCAN line");
  console.log("  above against it, and `npm run eval:pii` for whether the rules fire.");
}

if (oldest) console.log(`\nOldest scan on a live document: ${oldest}`);
if (unknownRules.length) {
  console.log(`\nWARNING: verdicts name rule(s) this scanner no longer has: ${unknownRules.join(", ")}`);
  console.log("Those verdicts were written by a different version. Re-run the sync.");
}
