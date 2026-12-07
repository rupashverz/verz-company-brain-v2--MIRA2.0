#!/usr/bin/env node
/**
 * Read-only check that .env.local is filled in and both ends answer.
 * It writes nothing anywhere and prints no secret values.
 *
 *   node/bin/node preflight.mjs
 */
import { readFileSync } from "node:fs";
import mysql from "mysql2/promise";
import { createClient } from "@supabase/supabase-js";

const env = {};
for (const line of readFileSync(new URL("./.env.local", import.meta.url), "utf8").split("\n")) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) env[m[1]] = m[2].trim();
}

const need = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
  "LARAVEL_DB_HOST",
  "LARAVEL_DB_PORT",
  "LARAVEL_DB_NAME",
  "LARAVEL_DB_USER",
  "LARAVEL_DB_PASSWORD",
];
const missing = need.filter((k) => !env[k]);
if (missing.length) {
  console.error("FAIL  empty in .env.local:", missing.join(", "));
  process.exit(1);
}
console.log("ok    all 7 keys present");

const ref = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split(".")[0];
if (ref !== "jevlmkmfchxuwpuehmgy") {
  console.error(`FAIL  Supabase project is '${ref}', expected the v2 project 'jevlmkmfchxuwpuehmgy'`);
  process.exit(1);
}
console.log("ok    Supabase project is v2");

try {
  const db = await mysql.createConnection({
    host: env.LARAVEL_DB_HOST,
    port: Number(env.LARAVEL_DB_PORT),
    user: env.LARAVEL_DB_USER,
    password: env.LARAVEL_DB_PASSWORD,
    database: env.LARAVEL_DB_NAME,
    connectTimeout: 15000,
  });
  const [rows] = await db.query("SELECT COUNT(*) AS n FROM maintenances");
  console.log(`ok    Laravel MySQL answers: ${rows[0].n} rows in maintenances`);
  await db.end();
} catch (e) {
  console.error("FAIL  Laravel MySQL:", e.code || e.message);
  process.exit(1);
}

const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});
const { count, error } = await supabase.from("maintenance_plans").select("id", { count: "exact", head: true });
if (error) {
  console.error("FAIL  Supabase read:", error.message);
  process.exit(1);
}
console.log(`ok    Supabase answers: ${count} maintenance_plans`);
console.log("\nAll good. Safe to run:  ./run-laravel-sync.sh");
