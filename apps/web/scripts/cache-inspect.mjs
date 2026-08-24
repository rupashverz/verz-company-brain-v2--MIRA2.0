#!/usr/bin/env node
/**
 * THE ANSWER CACHE, READ BY A PERSON — ROADMAP 16.A.5, §13.
 *
 * *"A config key enters the table only in the change that adds its reader."* A
 * cache table with no reader is `client.money` in a sixth table: something that
 * looks operated and is not. This is the operator half, and it is deliberately
 * more than a row dump — it re-derives the design's own invariants against what
 * is actually in there.
 *
 *   node scripts/cache-inspect.mjs                     # the report
 *   node scripts/cache-inspect.mjs --json
 *   node scripts/cache-inspect.mjs --question="tell me about snm"
 *   node scripts/cache-inspect.mjs --sweep             # delete expired
 *   node scripts/cache-inspect.mjs --purge             # delete EVERYTHING
 *   node scripts/cache-inspect.mjs --purge --capability=client.money
 *   node scripts/cache-inspect.mjs --purge --key-version=1
 *
 * ── THE PURGE IS THE LEVER FOR THE ONE THING THE KEY CANNOT SEE ─────────────
 *
 * The capability set is IN the key, so a person's rights changing needs no
 * invalidation — they simply compute a different key. What no data-derived
 * field can see is a change in what a capability MEANS: `MONEY_FIELDS` gaining
 * a column, `stripDeep` learning a new shape. After any such change, run
 * `--purge --capability=client.money`, or bump `ANSWER_CACHE_KEY_VERSION` in
 * lib/brain/answer-cache-key.ts and purge the old generation at leisure.
 *
 * READ-ONLY unless --sweep or --purge is passed, and both say what they did.
 * `v2Client()` is imported rather than copied.
 */
import { pathToFileURL } from "node:url";
import { loadEnvLocal, v2Client, selectAll } from "./corpus-measure.mjs";
import { TIME_SENSITIVE_TOOLS } from "../lib/brain/answer-cache.ts";
import { capabilityFingerprint } from "../lib/brain/answer-cache-key.ts";

const arg = (name) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};
const flag = (name) => process.argv.includes(`--${name}`);

/**
 * A currency-looking figure. Deliberately NOT bare numbers: service-credit
 * hours are not restricted (CLAUDE.md, Rupash's own ruling), so "6 of 10 hours"
 * must not be flagged. A symbol or an ISO code beside a number is what a
 * commercial value looks like in prose.
 */
const MONEY_SHAPED = /(?:\b(?:SGD|USD|MYR|AUD|EUR|GBP|RM)\b\s*[\d,]+(?:\.\d+)?)|(?:[$€£]\s*[\d,]+(?:\.\d+)?)/i;

async function main() {
  const env = loadEnvLocal();
  const sb = v2Client(env);

  // ── The write paths, first, so the report below describes the result ─────
  if (flag("sweep")) {
    const { data, error } = await sb.rpc("answer_cache_sweep");
    if (error) throw new Error(`answer_cache_sweep: ${error.message}`);
    console.log(`\nswept ${data} expired entr${data === 1 ? "y" : "ies"}\n`);
  }
  if (flag("purge")) {
    const params = {
      p_capability: arg("capability"),
      p_question_key: arg("question"),
      p_assistant_key: arg("assistant"),
      p_key_version: arg("key-version") ? Number(arg("key-version")) : null,
    };
    const named = Object.entries(params).filter(([, v]) => v !== null);
    const { data, error } = await sb.rpc("answer_cache_purge", params);
    if (error) throw new Error(`answer_cache_purge: ${error.message}`);
    console.log(
      `\npurged ${data} entr${data === 1 ? "y" : "ies"}` +
        (named.length ? ` (${named.map(([k, v]) => `${k.slice(2)}=${v}`).join(", ")})` : " — NO FILTERS, the whole table") +
        "\n"
    );
  }

  // PostgREST returns an error and a null `data` for a table that does not
  // exist. Checked, because unchecked it reads as an empty cache — which is
  // exactly what an unapplied migration would look like, and the operator would
  // conclude the cache simply is not being used.
  const probe = await sb.from("answer_cache").select("key").limit(1);
  if (probe.error) {
    console.error(
      `\nanswer_cache is not readable — ${probe.error.message}\n` +
        `If this says the relation does not exist, migration 0115 has not been applied yet.\n` +
        `That is NOT the same as an empty cache, and this script refuses to report it as one.\n`
    );
    process.exit(2);
  }

  const rows = await selectAll(
    sb,
    "answer_cache",
    "key, key_version, question_key, question, capability_keys, assistant_key, channel_key, " +
      "client_id_hint, answer, model_used, tier, provider_key, tools_used, created_at, expires_at, " +
      "hit_count, last_hit_at, refreshed_count, capability_mismatch_count",
    "created_at"
  );

  const one = arg("question");
  const shown = one ? rows.filter((r) => r.question_key === one) : rows;

  const now = new Date();
  const live = shown.filter((r) => new Date(r.expires_at) > now);
  const expired = shown.filter((r) => new Date(r.expires_at) <= now);
  const hits = shown.reduce((n, r) => n + (r.hit_count ?? 0), 0);

  // ── THE DESIGN'S OWN INVARIANTS, RE-DERIVED AGAINST WHAT IS STORED ───────
  //
  // Each of these is a rule stated in 0115's header. Checking them here rather
  // than trusting them is the difference between a design and an enforced one.
  const violations = [];
  for (const r of shown) {
    const bad = (r.tools_used ?? []).filter((t) => TIME_SENSITIVE_TOOLS.includes(t));
    if (bad.length) violations.push({ kind: "time_sensitive_tool_cached", key: r.key, detail: bad.join(","), question: r.question_key });
    if ((r.capability_mismatch_count ?? 0) > 0)
      violations.push({ kind: "capability_mismatch", key: r.key, detail: String(r.capability_mismatch_count), question: r.question_key });
    if ((r.tools_used ?? []).length === 0)
      violations.push({ kind: "ungrounded_entry", key: r.key, detail: "no tools", question: r.question_key });
    const sorted = [...(r.capability_keys ?? [])].sort();
    if (JSON.stringify(sorted) !== JSON.stringify(r.capability_keys ?? []))
      violations.push({ kind: "uncanonical_capabilities", key: r.key, detail: JSON.stringify(r.capability_keys), question: r.question_key });
  }

  // A HEURISTIC, labelled as one. Anything else would be pretending prose can
  // be parsed for a leak; this is a prompt to go and look, never a verdict.
  const suspicious = shown.filter(
    (r) => !(r.capability_keys ?? []).includes("client.money") && MONEY_SHAPED.test(r.answer ?? "")
  );

  // Every capability variant of each question, side by side. This is the view
  // the whole item is about.
  const byQuestion = new Map();
  for (const r of shown) {
    const g = byQuestion.get(r.question_key) ?? { question: r.question, variants: [] };
    g.variants.push(r);
    byQuestion.set(r.question_key, g);
  }

  const byFingerprint = new Map();
  for (const r of shown) {
    const fp = capabilityFingerprint(r.capability_keys ?? []);
    const g = byFingerprint.get(fp) ?? { fp, caps: [...(r.capability_keys ?? [])], entries: 0, hits: 0 };
    g.entries++;
    g.hits += r.hit_count ?? 0;
    byFingerprint.set(fp, g);
  }

  if (flag("json")) {
    console.log(
      JSON.stringify(
        {
          measuredAt: now.toISOString(),
          entries: shown.length,
          live: live.length,
          expired: expired.length,
          hits,
          violations,
          suspicious: suspicious.map((r) => ({ key: r.key, question: r.question_key, caps: r.capability_keys })),
          byFingerprint: [...byFingerprint.values()],
        },
        null,
        2
      )
    );
    return;
  }

  const line = (k, v) => console.log(`  ${String(k).padEnd(44)} ${v}`);

  console.log(`\nanswer_cache, read ${now.toISOString()}${one ? `  [question_key = ${one}]` : ""}\n`);
  console.log("ENTRIES");
  line("total", shown.length);
  line("live", live.length);
  line("expired (sweepable)", expired.length);
  line("distinct questions", byQuestion.size);
  line("distinct capability fingerprints", byFingerprint.size);
  line("hits served", hits);
  line(
    "hits per entry",
    shown.length ? (hits / shown.length).toFixed(2) : "—"
  );
  console.log("");

  console.log("BY CAPABILITY FINGERPRINT — who these answers were computed for");
  for (const g of [...byFingerprint.values()].sort((a, b) => b.entries - a.entries)) {
    console.log(
      `  ${g.fp.slice(0, 12)}  ${String(g.entries).padStart(5)} entries  ${String(g.hits).padStart(5)} hits  ` +
        `${g.caps.includes("client.money") ? "MONEY" : "     "}  ${g.caps.join(",") || "(none)"}`
    );
  }
  console.log("");

  console.log("QUESTIONS HELD UNDER MORE THAN ONE CAPABILITY SET");
  const multi = [...byQuestion.values()].filter((g) => g.variants.length > 1);
  if (multi.length === 0) console.log("  (none yet)");
  for (const g of multi.slice(0, 20)) {
    console.log(`  ${g.question.slice(0, 92)}`);
    for (const v of g.variants) {
      console.log(
        `      ${v.capability_keys.includes("client.money") ? "MONEY " : "      "}${v.key.slice(0, 10)}  ` +
          `${String(v.hit_count).padStart(3)} hits  ${v.capability_keys.join(",")}`
      );
    }
  }
  console.log("");

  console.log("INVARIANTS — the rules 0115's header states, checked against what is stored");
  if (violations.length === 0) {
    console.log("  none violated");
  } else {
    for (const v of violations) console.log(`  VIOLATION  ${v.kind}  ${v.key.slice(0, 12)}  ${v.detail}  [${v.question.slice(0, 50)}]`);
  }
  console.log("");

  console.log("REVIEW — a HEURISTIC, not a verdict");
  console.log("  Entries under a capability set WITHOUT client.money whose answer text");
  console.log("  contains a currency-shaped figure. Service-credit hours are deliberately");
  console.log("  not restricted, so bare numbers are NOT flagged; only a symbol or an ISO");
  console.log("  code beside a number is. A hit here is a prompt to go and read the row.");
  if (suspicious.length === 0) console.log("\n  none");
  for (const r of suspicious.slice(0, 15)) {
    console.log(`\n  ${r.key.slice(0, 12)}  [${r.capability_keys.join(",")}]  ${r.question_key.slice(0, 70)}`);
    console.log(`      ${(r.answer ?? "").replace(/\s+/g, " ").slice(0, 160)}`);
  }
  console.log("");

  if (violations.length > 0) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
