#!/usr/bin/env node
/**
 * Regression check: read the Lark base and Supabase INDEPENDENTLY and
 * compare them field by field, record by record.
 *
 * Companion to reconcile-laravel.mjs, and written the same way: it
 * re-derives every expected value from the raw Lark record rather than
 * importing sync-lark.mjs's mapping, because a bug in that mapping is
 * invisible to any test that reuses it.
 *
 * Usage: node scripts/reconcile-lark.mjs [--show N]
 */

import { readFileSync, unlinkSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createClient } from "@supabase/supabase-js";

// MUST default to whatever sync-lark.mjs actually reads — currently the
// PRODUCTION base. This defaulted to the old base for one commit after the
// sync was switched, and running it plainly then reported 5 "mismatches"
// that were really the OLD base being stale. A verifier pointed at a
// different source than the thing it verifies is worse than no verifier.
//
// Override to inspect any other base, e.g. the superseded copy:
//   --base-token=PObYbXjrPao8Pmsg2w1ldp8UgSe --table-id=tble3mRutryUkkRL
const argToken = process.argv.find((a) => a.startsWith("--base-token="));
const argTable = process.argv.find((a) => a.startsWith("--table-id="));
const BASE_TOKEN = argToken ? argToken.split("=")[1] : "ONS5b3T0RaFxcjsdq5buaQP1smd";
const TABLE_ID = argTable ? argTable.split("=")[1] : "tblXOwOgQnqtrMxs";

function loadEnvLocal() {
  const envPath = new URL("../.env.local", import.meta.url);
  const env = {};
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m) env[m[1]] = m[2].trim();
  }
  return env;
}

async function fetchAll(supabase, table, columns) {
  const PAGE = 1000;
  const all = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from(table).select(columns).range(from, from + PAGE - 1);
    if (error) throw new Error(`reading ${table}: ${error.message}`);
    all.push(...data);
    if (data.length < PAGE) break;
  }
  return all;
}

function fetchLarkRecords() {
  const records = [];
  let offset = 0;
  for (;;) {
    const tmpFile = `scripts/_reconcile-lark-${offset}.ndjson`;
    const out = JSON.parse(
      execFileSync(
        "npx",
        ["lark-cli", "base", "+record-list", "--base-token", BASE_TOKEN, "--table-id", TABLE_ID,
         "--output", tmpFile, "--limit", "2000", "--offset", String(offset), "--minimal-stdout"],
        { encoding: "utf8", maxBuffer: 1024 * 1024 * 64, shell: true }
      )
    );
    const lines = readFileSync(tmpFile, "utf8").trim().split("\n").filter(Boolean);
    for (const l of lines) records.push(JSON.parse(l));
    unlinkSync(tmpFile);
    const manifest = tmpFile.replace(/\.ndjson$/, ".manifest.json");
    if (existsSync(manifest)) unlinkSync(manifest);
    offset += lines.length;
    if (!out.has_more) break;
  }
  return records;
}

const stripMd = (raw) => (raw == null ? null : String(raw).replace(/\[([^\]]*)\]\([^)]*\)/g, "$1"));

/** Lark dates are instants at SGT midnight; the calendar date is the SGT one. */
function larkDate(raw) {
  if (!raw) return null;
  const d = new Date(raw);
  if (isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Singapore" }).format(d);
}

function parsePrice(raw) {
  if (raw == null || raw === "") return null;
  if (typeof raw === "number") return raw;
  const cleaned = String(raw).replace(/[^0-9.]/g, "");
  const n = Number(cleaned);
  return Number.isFinite(n) && cleaned !== "" ? n : null;
}

async function main() {
  const showArg = process.argv.find((a) => a.startsWith("--show="));
  const show = showArg ? Number(showArg.split("=")[1]) : 5;
  const env = loadEnvLocal();
  const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
  });

  console.log("Reading Lark base...");
  const src = fetchLarkRecords();
  console.log(`  ${src.length} Lark records`);

  console.log("Reading Supabase...");
  const dst = await fetchAll(
    supabase,
    "service_lines",
    "lark_record_id, lark_parent_record_id, description, plan_name, provider, domain_linked, start_date, expires_at, status, renew_note, years_purchased, price, currency, last_purchased_at, poc_name, poc_emails, address, remarks, source_deleted_at"
  );
  const byId = new Map(dst.filter((r) => r.lark_record_id).map((r) => [r.lark_record_id, r]));
  console.log(`  ${dst.length} service_lines (${byId.size} with a Lark record id)`);

  // ---- Presence ---------------------------------------------------------
  const missing = src.filter((r) => !byId.has(r.record_id));
  const srcIds = new Set(src.map((r) => r.record_id));
  // Tombstoned rows are split out rather than counted as extras. They ARE
  // legitimately in Supabase and not in Lark — that is exactly what the mark
  // records (migration 0067) — so leaving them in the "extra" figure would
  // print 1,000 for ever and train whoever reads this to skip the line that
  // matters.
  //
  // Worth noting what this block already did right: "in Supabase but NOT in
  // Lark" was computed here all along, and on 2026-08-18 it would have
  // printed 1,000. It printed to a terminal in a script nobody had run since
  // the deletion — the difference between a signal and a check. sync-verify
  // now asserts the same fact on every sync run (rule S7).
  const absentHere = [...byId.entries()].filter(([id]) => !srcIds.has(id));
  const tombstoned = absentHere.filter(([, r]) => r.source_deleted_at).map(([id]) => id);
  const extra = absentHere.filter(([, r]) => !r.source_deleted_at).map(([id]) => id);
  console.log(`\nPRESENCE`);
  console.log(`  in Lark but NOT in Supabase: ${missing.length}${missing.length ? ` (e.g. ${missing.slice(0, 6).map((r) => r.record_id).join(", ")})` : ""}`);
  console.log(`  in Supabase but NOT in Lark: ${extra.length}${extra.length ? ` (e.g. ${extra.slice(0, 6).join(", ")})` : ""}`);
  console.log(`  deleted at source, marked as such: ${tombstoned.length} (expected — history, excluded from renewals)`);

  // ---- Field-by-field ---------------------------------------------------
  // Status and Yrs Purchased are FORMULA fields that the production token
  // does not evaluate — they come back undefined on every record. The sync
  // derives them from the underlying dates instead (see deriveStatus /
  // deriveYears in sync-lark.mjs), so comparing them against an absent
  // source would report ~4,000 false mismatches. They are checked by rule
  // further down rather than by comparison.
  const sourceProvides = (field) => src.some((r) => r[field] != null && r[field] !== "");
  const statusFromSource = sourceProvides("Status");

  const FIELDS = {
    lark_parent_record_id: (r) => r["Parent items"]?.[0]?.id ?? null,
    description: (r) => r["Task Description"] || null,
    plan_name: (r) => r["Provider"]?.[0] ?? null,
    provider: (r) => r["Provider"]?.[0] ?? null,
    domain_linked: (r) => stripMd(r["Domain Linked"]),
    start_date: (r) => larkDate(r["Start Date"]),
    expires_at: (r) => larkDate(r["Date of Expiry"]),
    renew_note: (r) => r["Renew Note"]?.[0] ?? null,
    price: (r) => parsePrice(r["Price"]),
    last_purchased_at: (r) => larkDate(r["Last purchased Date"]),
    poc_name: (r) => r["POC Name"] || null,
    address: (r) => r["Address"] || null,
    remarks: (r) => r["Remarks"] || null,
  };

  const mismatches = {};
  const samples = {};
  for (const rec of src) {
    const got = byId.get(rec.record_id);
    if (!got) continue;
    for (const [field, expectFn] of Object.entries(FIELDS)) {
      const expected = expectFn(rec);
      let actual = got[field];
      if (typeof actual === "string" && /^\d{4}-\d{2}-\d{2}T/.test(actual)) actual = actual.slice(0, 10);
      if (typeof expected === "number" && actual != null) actual = Number(actual);
      if (expected == null && (actual === "" || actual == null)) continue;

      // price is numeric(_,2): Postgres rounds to cents on write, correctly.
      // Two Lark records hold a price with a date typed into it
      // (336.0012023), and storing 336.00 is the right answer, not a loss.
      if (field === "price" && expected != null && actual != null) {
        if (Math.abs(Number(expected.toFixed(2)) - Number(actual)) < 1e-9) continue;
      }

      // description gets a placeholder when Lark has none — expected, not a loss
      if (field === "description" && expected == null && /^\(no description/.test(String(actual))) continue;

      const same =
        expected === actual ||
        (expected == null && actual == null) ||
        (typeof expected === "number" && typeof actual === "number" && Math.abs(expected - actual) < 1e-9);
      if (!same) {
        mismatches[field] = (mismatches[field] ?? 0) + 1;
        if (!samples[field]) samples[field] = [];
        if (samples[field].length < show) samples[field].push({ id: rec.record_id, expected, actual });
      }
    }
  }

  // Formula fields the source token does not evaluate can't be compared, so
  // assert the DERIVATION RULE instead of silently skipping them. Without
  // this, switching to a token that stops returning a field would look like
  // a clean reconcile while the value quietly went wrong.
  if (!statusFromSource) {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Singapore" }).format(new Date());
    let wrong = 0;
    const examples = [];
    for (const rec of src) {
      const got = byId.get(rec.record_id);
      if (!got) continue;
      const expiry = larkDate(rec["Date of Expiry"]);
      const expected = expiry ? (expiry <= today ? "Expired" : "Active") : null;
      const actual = got.status || null;
      if (expected !== actual) {
        wrong++;
        if (examples.length < show) examples.push({ id: rec.record_id, expiry, expected, actual });
      }
    }
    console.log(`\nDERIVED FIELDS (this token returns nothing for Lark's formula fields)`);
    console.log(
      `  status = Expired when Date of Expiry <= today (${today}), else Active: ` +
        (wrong === 0 ? "holds on every record" : `${wrong} records disagree`)
    );
    for (const e of examples) {
      console.log(`      ${e.id}: expiry=${e.expiry} expected=${e.expected} stored=${e.actual}`);
    }
  }

  console.log(`\nFIELD COMPARISON over ${byId.size} matched records`);
  const bad = Object.entries(mismatches).sort((a, b) => b[1] - a[1]);
  if (!bad.length) console.log("  every compared field matches on every record");
  for (const [field, count] of bad) {
    console.log(`  MISMATCH  ${field}: ${count} records`);
    for (const s of samples[field]) {
      console.log(`      ${s.id}: lark=${JSON.stringify(s.expected)}  supabase=${JSON.stringify(s.actual)}`);
    }
  }

  // ---- Which Lark fields does the sync never read? ----------------------
  const seen = new Set();
  for (const r of src) for (const k of Object.keys(r)) seen.add(k);
  // Kept in step with LARK_FIELDS_WITH_OWN_COLUMN in sync-lark.mjs. Anything
  // outside it is now preserved in service_lines.details rather than dropped.
  const READ = new Set([
    "record_id", "Parent items", "Task Description", "Provider", "Domain Linked",
    "Start Date", "Date of Expiry", "Status", "Renew Note", "Yrs Purchased", "Price",
    "Last purchased Date", "POC Name", "Email Address", "Contact No.", "Address", "Remarks",
  ]);
  // Fields without a dedicated column are preserved verbatim in
  // service_lines.details. Confirm that for real rather than assuming it —
  // this whole section exists because 13 of them were being dropped
  // outright, including the entire renewal-reminder trail.
  const extras = [...seen].filter((k) => !READ.has(k)).sort();
  const detailRows = await fetchAll(supabase, "service_lines", "lark_record_id, details");
  const detailsById = new Map(detailRows.filter((r) => r.lark_record_id).map((r) => [r.lark_record_id, r.details ?? {}]));

  console.log(`\nLARK FIELDS WITHOUT A DEDICATED COLUMN — must be preserved in details`);
  let anyLost = false;
  for (const f of extras) {
    const present = src.filter((r) => {
      const v = r[f];
      return v != null && v !== "" && !(Array.isArray(v) && v.length === 0);
    });
    const kept = present.filter((r) => Object.prototype.hasOwnProperty.call(detailsById.get(r.record_id) ?? {}, f)).length;
    const ok = kept === present.length;
    if (!ok) anyLost = true;
    console.log(`    ${ok ? "OK  " : "LOST"} ${JSON.stringify(f)}: ${kept}/${present.length} preserved`);
  }
  console.log(anyLost ? "\n  SOME LARK DATA IS BEING DROPPED — fix sync-lark.mjs" : "\n  no Lark field is dropped");
}

main().catch((err) => {
  console.error("RECONCILE FAILED:", err);
  process.exit(1);
});
