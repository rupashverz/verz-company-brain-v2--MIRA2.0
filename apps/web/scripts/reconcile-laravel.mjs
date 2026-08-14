#!/usr/bin/env node
/**
 * Regression check: read Laravel and Supabase INDEPENDENTLY and compare
 * them field by field, row by row.
 *
 * Rupash asked for this directly: "do very depth comparison ... check in the
 * laravel database and see some results, now check if you get same result in
 * your supabase ... then you will find the bugs".
 *
 * The point is that it does NOT reuse the sync's own transformation code. It
 * re-derives the expected value from the raw MySQL row and compares against
 * what actually landed. A bug in the sync's mapping is invisible to any test
 * that imports that mapping.
 *
 * Usage: node scripts/reconcile-laravel.mjs [--limit N] [--show N]
 */

import { readFileSync } from "node:fs";
import mysql from "mysql2/promise";
import { createClient } from "@supabase/supabase-js";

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

/** Laravel DATE/TIMESTAMP -> YYYY-MM-DD as the calendar date Laravel shows. */
function laravelDate(v) {
  if (!v) return null;
  if (v instanceof Date) {
    // mysql2 returns a JS Date built in the SERVER's local timezone. Taking
    // .toISOString() would shift it backwards for anyone east of UTC — which
    // is everyone in Singapore. Read the local components instead.
    const y = v.getFullYear();
    const m = String(v.getMonth() + 1).padStart(2, "0");
    const d = String(v.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  return String(v).slice(0, 10);
}

const num = (v) => (v == null || v === "" ? null : Number(v));
const txt = (v) => (v == null ? null : String(v));

async function main() {
  const args = process.argv.slice(2);
  const limitArg = args.find((a) => a.startsWith("--limit="));
  const showArg = args.find((a) => a.startsWith("--show="));
  const limit = limitArg ? Number(limitArg.split("=")[1]) : null;
  const show = showArg ? Number(showArg.split("=")[1]) : 5;

  const env = loadEnvLocal();
  const laravel = await mysql.createConnection({
    host: env.LARAVEL_DB_HOST,
    port: Number(env.LARAVEL_DB_PORT),
    user: env.LARAVEL_DB_USER,
    password: env.LARAVEL_DB_PASSWORD,
    database: env.LARAVEL_DB_NAME,
    connectTimeout: 15000,
    dateStrings: true, // compare the calendar date Laravel stores, not a shifted instant
  });
  const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
  });

  console.log("Reading Laravel...");
  const [src] = await laravel.query(`SELECT * FROM maintenances ORDER BY id${limit ? ` LIMIT ${limit}` : ""}`);
  console.log(`  ${src.length} maintenances rows`);

  console.log("Reading Supabase...");
  const dst = await fetchAll(
    supabase,
    "maintenance_plans",
    "laravel_maintenance_id, laravel_type_id, project_name, project_url, start_date, end_date, man_hours, total_man_hours, used_man_hours, bal_man_hours, sales_id, pm_id, pm_name, alert_30_days_before, alert_on_expiry_date, client_email_alerts_enabled, custom_expiry, hosting_type_raw, project_type_raw, contract_value, maintenance_value, renewal_rate, renewal_rate_amount, cr_addon, login_details, programmer_detail, maintenance_history, remarks, status_raw, contact_name, contact_email, contact_phone, project_manager_raw"
  );
  const byId = new Map(dst.filter((r) => r.laravel_maintenance_id != null).map((r) => [Number(r.laravel_maintenance_id), r]));
  console.log(`  ${dst.length} maintenance_plans rows (${byId.size} with a Laravel id)`);

  // ---- 1. Presence ------------------------------------------------------
  const missing = src.filter((r) => !byId.has(Number(r.id)));
  const srcIds = new Set(src.map((r) => Number(r.id)));
  const extra = [...byId.keys()].filter((id) => !srcIds.has(id));
  console.log(`\nPRESENCE`);
  console.log(`  in Laravel but NOT in Supabase: ${missing.length}${missing.length ? ` (ids ${missing.slice(0, 8).map((r) => r.id).join(", ")})` : ""}`);
  console.log(`  in Supabase but NOT in Laravel: ${extra.length}${extra.length ? ` (ids ${extra.slice(0, 8).join(", ")})` : ""}`);

  // ---- 2. Field-by-field -------------------------------------------------
  // Expected values are derived HERE from the raw MySQL row, deliberately
  // not by importing the sync's mapping.
  const FIELDS = {
    laravel_type_id: (r) => num(r.type),
    project_name: (r) => txt(r.project_name),
    project_url: (r) => txt(r.project_url),
    start_date: (r) => laravelDate(r.start_date),
    end_date: (r) => laravelDate(r.end_date),
    man_hours: (r) => num(r.man_hours),
    total_man_hours: (r) => num(r.total_man_hours),
    used_man_hours: (r) => num(r.used_man_hours),
    bal_man_hours: (r) => num(r.bal_man_hours),
    sales_id: (r) => num(r.sales_id),
    pm_id: (r) => num(r.pm_id),
    pm_name: (r) => txt(r.pm_name),
    alert_30_days_before: (r) => Boolean(r.before_expiry),
    alert_on_expiry_date: (r) => Boolean(r.date_of_expiry),
    client_email_alerts_enabled: (r) => Boolean(r.clinet_email_toggle),
    custom_expiry: (r) => Boolean(r.custom_expiry),
    hosting_type_raw: (r) => num(r.type_of_hosting),
    project_type_raw: (r) => num(r.type_of_projects),
    contract_value: (r) => num(r.contract_value),
    maintenance_value: (r) => num(r.maintenance_value),
    renewal_rate: (r) => num(r.renewal_rate),
    renewal_rate_amount: (r) => num(r.renewal_rate_amount),
    cr_addon: (r) => num(r.cr_addon),
    login_details: (r) => txt(r.login_details),
    programmer_detail: (r) => txt(r.programmer_detail),
    maintenance_history: (r) => txt(r.maintenance_history),
    remarks: (r) => txt(r.remarks),
    status_raw: (r) => num(r.status),
    project_manager_raw: (r) => num(r.project_manager),
    contact_name: (r) => txt(r.client_name)?.trim() || null,
    contact_email: (r) => txt(r.client_email)?.trim().toLowerCase() || null,
    contact_phone: (r) => txt(r.client_mobile)?.trim() || null,
  };

  const mismatches = {};
  const samples = {};
  for (const row of src) {
    const got = byId.get(Number(row.id));
    if (!got) continue;
    for (const [field, expectFn] of Object.entries(FIELDS)) {
      const expected = expectFn(row);
      let actual = got[field];
      // Normalize shapes that are equal in meaning: dates arrive as
      // timestamps, numerics as strings, empty text as null.
      if (typeof actual === "string" && /^\d{4}-\d{2}-\d{2}T/.test(actual)) actual = actual.slice(0, 10);
      if (typeof expected === "number" && actual != null) actual = Number(actual);
      if (expected === null && actual === "") actual = null;
      if (typeof expected === "string" && actual == null) actual = null;

      const same =
        expected === actual ||
        (expected == null && actual == null) ||
        (typeof expected === "number" && typeof actual === "number" && Math.abs(expected - actual) < 1e-9);
      if (!same) {
        mismatches[field] = (mismatches[field] ?? 0) + 1;
        if (!samples[field]) samples[field] = [];
        if (samples[field].length < show) {
          samples[field].push({ id: row.id, expected, actual });
        }
      }
    }
  }

  console.log(`\nFIELD COMPARISON over ${byId.size} matched rows`);
  const bad = Object.entries(mismatches).sort((a, b) => b[1] - a[1]);
  if (!bad.length) {
    console.log("  every compared field matches on every row");
  } else {
    for (const [field, count] of bad) {
      console.log(`  MISMATCH  ${field}: ${count} rows`);
      for (const s of samples[field]) {
        console.log(`      id ${s.id}: laravel=${JSON.stringify(s.expected)}  supabase=${JSON.stringify(s.actual)}`);
      }
    }
  }

  // ---- 3. Columns that are in Laravel but nowhere in the Brain ----------
  const [cols] = await laravel.query(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'maintenances'`,
    [env.LARAVEL_DB_NAME]
  );
  const SYNCED_SOURCE_COLUMNS = new Set([
    "id", "type", "project_name", "project_url", "start_date", "end_date",
    "man_hours", "total_man_hours", "used_man_hours", "bal_man_hours",
    "sales_id", "pm_id", "pm_name", "client_name", "client_email", "client_mobile",
    "before_expiry", "date_of_expiry", "clinet_email_toggle", "custom_expiry",
    "type_of_hosting", "type_of_projects", "contract_value", "maintenance_value",
    "renewal_rate", "renewal_rate_amount", "cr_addon", "login_details",
    "programmer_detail", "maintenance_history", "remarks", "status",
    "created_at", "updated_at", "project_manager",
  ]);
  const unsynced = cols.map((c) => c.COLUMN_NAME).filter((c) => !SYNCED_SOURCE_COLUMNS.has(c));
  console.log(`\nSOURCE COLUMNS NOT SYNCED: ${unsynced.length ? unsynced.join(", ") : "none"}`);
  for (const c of unsynced) {
    const [vals] = await laravel.query(
      `SELECT COUNT(*) AS total, COUNT(\`${c}\`) AS populated, COUNT(DISTINCT \`${c}\`) AS distinct_values FROM maintenances`
    );
    console.log(`    ${c}: ${vals[0].populated}/${vals[0].total} populated, ${vals[0].distinct_values} distinct values`);
  }

  // ---- 4. Values lost to a boolean cast ---------------------------------
  console.log(`\nINT COLUMNS STORED AS BOOLEAN (would lose any value beyond 0/1)`);
  for (const c of ["clinet_email_toggle", "custom_expiry", "before_expiry", "date_of_expiry", "status"]) {
    const [vals] = await laravel.query(
      `SELECT \`${c}\` AS v, COUNT(*) AS n FROM maintenances GROUP BY \`${c}\` ORDER BY n DESC LIMIT 6`
    );
    console.log(`    ${c}: ${vals.map((v) => `${v.v}×${v.n}`).join(", ")}`);
  }

  await laravel.end();
}

main().catch((err) => {
  console.error("RECONCILE FAILED:", err);
  process.exit(1);
});
