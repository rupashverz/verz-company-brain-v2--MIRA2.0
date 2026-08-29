/**
 * backup-database — a real, restorable snapshot of the Brain's data.
 *
 * WHY THIS EXISTS
 *
 * Tagging v1.0.0 protected the CODE. It protected none of the data, and
 * Rupash caught that: "did you also put or dump the database in version 1
 * else we may loose". He is right, and the gap is worse than it looks —
 * Supabase's free tier has no automated backups. There was nothing to
 * restore from at all.
 *
 * `supabase db dump` is the obvious tool and needs Docker, which is not
 * installed here. Rather than make Docker a prerequisite for taking a
 * backup — the one operation that must never be blocked by tooling — this
 * pages every table out through PostgREST, which is already how everything
 * else in this repo reads the database.
 *
 * WHAT IT WRITES
 *
 *   backups/<timestamp>/
 *     manifest.json      row counts, git commit, migration version
 *     <table>.ndjson     one JSON object per line
 *
 * NDJSON rather than one big JSON array, deliberately: a 30,000-row array
 * has to be parsed whole before you can look at any of it, and a truncated
 * write leaves an unparseable file. NDJSON streams, greps, and survives a
 * partial write with everything up to the cut still readable.
 *
 * THIS FILE CONTAINS REAL CLIENT DATA — names, emails, phone numbers,
 * contract values. `backups/` is git-ignored and must stay that way. Same
 * rule as the Laravel mysqldump.
 *
 * BUT THE OUTPUT IS PUBLISHED ANYWAY, AND THAT IS NOT WHAT THIS SAYS
 * (corrected 2026-08-28). `.github/workflows/daily-backup.yml` copies this
 * script's output into a separate worktree on the orphan `backups` branch,
 * under `nightly/` — a different path, so the `/backups/` ignore rule never
 * applies and provides no protection while reading as though it does. That
 * branch is on a PUBLIC repository. The paragraph above is true about this
 * directory and misleading about the data's fate; see that workflow's header
 * for the measured exposure and for Rupash's decision about it.
 *
 *   node scripts/backup-database.mjs
 *   node scripts/backup-database.mjs --out /some/other/path
 */
import { readFileSync, writeFileSync, mkdirSync, appendFileSync, statSync } from "node:fs";
import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Real environment first, `.env.local` as the local convenience.
 *
 * This threw outright when the file was missing, which is fine on a laptop and
 * fatal in CI — the nightly backup workflow failed on its very first run for
 * exactly that, with the credentials sitting right there in the environment.
 * Every other script here already tolerates the missing file; this one was the
 * odd one out, and it was the one that mattered most.
 */
function loadEnvLocal() {
  const env = { ...process.env };
  try {
    for (const line of readFileSync(path.join(here, "..", ".env.local"), "utf8").split("\n")) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      // Anything already in the real environment wins — in CI that is the
      // secret, and a stale committed file must never quietly outrank it.
      if (m && !env[m[1]]) env[m[1]] = m[2].trim();
    }
  } catch {
    /* CI, or a fresh clone. The environment is expected to carry them. */
  }
  return env;
}

const env = loadEnvLocal();
const SUPABASE_URL = env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_KEY = env.SUPABASE_SERVICE_ROLE_KEY;
if (!SUPABASE_URL || !SERVICE_KEY) {
  console.error(
    "NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set — in the environment, or in apps/web/.env.local"
  );
  process.exit(1);
}

const PAGE = 1000; // PostgREST's own cap; asking for more silently returns 1000

async function rest(pathAndQuery, extraHeaders = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${pathAndQuery}`, {
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, ...extraHeaders },
  });
  if (!res.ok) throw new Error(`${pathAndQuery} -> HTTP ${res.status} ${await res.text()}`);
  return res;
}

/**
 * Every table PostgREST exposes, taken from its own OpenAPI document rather
 * than a hand-kept list. A hardcoded list is a backup that silently stops
 * covering the table someone added last week — which is exactly the table
 * you would want back.
 *
 * Views are skipped: they are derived, they restore themselves from the
 * migrations, and dumping them doubles the size of the backup for nothing.
 */
/**
 * Tables deliberately NOT backed up.
 *
 * DISCOVERY IS THE RIGHT DEFAULT AND THIS IS THE ONE EXCEPTION TO IT. Every
 * other table is included precisely because nobody has to remember to add it.
 * That is correct for business data and wrong for a credential: this backup is
 * committed to git, so a secret written into it is in history permanently, on
 * every clone, and cannot be removed by deleting the row later.
 *
 * `site_monitor_keys` holds the per-site keys that let the health monitor past
 * a client site's CAPTCHA. They are REGENERABLE — press the button again and
 * paste the new value into that site's wp-config.php — which is what makes
 * excluding them safe rather than a hole in the backup.
 *
 * Anything added here must be regenerable. A table that cannot be rebuilt does
 * not belong on this list, whatever it contains.
 */
const NEVER_BACKED_UP = new Set(["site_monitor_keys"]);

async function discoverTables() {
  const spec = await (await rest("")).json();
  const tables = Object.keys(spec.paths ?? {})
    .filter((p) => p !== "/" && !p.includes("{") && !p.startsWith("/rpc"))
    .map((p) => p.slice(1))
    .filter((name) => !name.startsWith("v_"))
    .filter((name) => !NEVER_BACKED_UP.has(name))
    .sort();

  // Stable pagination needs a deterministic ORDER BY, and not every table has
  // an "id": client_aliases is keyed on `alias`, lark_events on `event_id`.
  // Assuming "id" failed on both, and a backup that skips a table is exactly
  // the backup you find out about when you need it.
  //
  // The order column comes from PostgREST's own schema: "id" when the table
  // has one, otherwise the first declared column, which in every table here is
  // the primary key. Read from the API rather than hardcoded, so a new table
  // is covered without anyone remembering to add it.
  return tables.map((name) => {
    const props = Object.keys(spec.definitions?.[name]?.properties ?? {});
    const orderBy = props.includes("id") ? "id" : props[0];
    return { name, orderBy };
  });
}

async function countRows(table) {
  const res = await rest(`${table}?select=*&limit=1`, { Prefer: "count=exact" });
  const range = res.headers.get("content-range") ?? "";
  return Number(range.split("/")[1] ?? 0);
}

async function dumpTable({ name: table, orderBy }, outDir) {
  const expected = await countRows(table);
  const file = path.join(outDir, `${table}.ndjson`);
  writeFileSync(file, "");

  let written = 0;
  for (let from = 0; ; from += PAGE) {
    // Explicit .range() pagination, always. A plain select stops at 1000 rows
    // with no error and no warning — documented in CLAUDE.md, and walked into
    // twice on this project before it stuck.
    const rows = await (
      await rest(`${table}?select=*&order=${orderBy}.asc&offset=${from}&limit=${PAGE}`)
    ).json();
    if (!rows.length) break;
    appendFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
    written += rows.length;
    if (rows.length < PAGE) break;
  }

  // A backup that quietly holds fewer rows than the table is worse than no
  // backup, because it will be trusted. Say so loudly instead.
  const complete = written === expected;
  return { table, orderBy, expected, written, complete, bytes: statSync(file).size };
}

const outArg = process.argv.indexOf("--out");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir =
  outArg > -1 ? process.argv[outArg + 1] : path.join(here, "..", "..", "..", "backups", stamp);
mkdirSync(outDir, { recursive: true });

console.log(`Backing up ${SUPABASE_URL}`);
console.log(`  -> ${outDir}\n`);

const tables = await discoverTables();
const results = [];
for (const table of tables) {
  process.stdout.write(`  ${table.name.padEnd(24)}`);
  try {
    const r = await dumpTable(table, outDir);
    results.push(r);
    console.log(
      `${String(r.written).padStart(6)} rows  ${(r.bytes / 1024).toFixed(0).padStart(6)} KB` +
        (r.complete ? "" : `   INCOMPLETE — expected ${r.expected}`)
    );
  } catch (err) {
    results.push({ table: table.name, error: String(err.message ?? err) });
    console.log(`FAILED — ${err.message}`);
  }
}

let gitCommit = null;
let gitTag = null;
try {
  gitCommit = execSync("git rev-parse HEAD", { cwd: here, encoding: "utf8" }).trim();
  gitTag = execSync("git describe --tags --abbrev=0", { cwd: here, encoding: "utf8" }).trim();
} catch {
  /* not a git checkout, or no tags yet — not worth failing a backup over */
}

// The migration high-water mark is what makes this restorable: data without
// the schema version it was written against is a guessing game.
const migrationsDir = path.join(here, "..", "..", "..", "supabase", "migrations");
let latestMigration = null;
try {
  const { readdirSync } = await import("node:fs");
  latestMigration = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort().pop();
} catch {
  /* ignore */
}

const manifest = {
  taken_at: new Date().toISOString(),
  supabase_url: SUPABASE_URL,
  git_commit: gitCommit,
  git_tag: gitTag,
  latest_migration: latestMigration,
  tables: results,
  total_rows: results.reduce((a, r) => a + (r.written ?? 0), 0),
  complete: results.every((r) => r.complete),
};
writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));

const failed = results.filter((r) => r.error || !r.complete);
console.log(`\n${manifest.total_rows.toLocaleString()} rows across ${results.length} tables`);
console.log(`tag ${gitTag ?? "-"} · commit ${gitCommit?.slice(0, 7) ?? "-"} · schema ${latestMigration ?? "-"}`);
if (failed.length) {
  console.error(`\n${failed.length} table(s) incomplete — this backup is NOT safe to rely on:`);
  for (const f of failed) console.error(`  ${f.table}: ${f.error ?? `${f.written}/${f.expected}`}`);
  process.exit(1);
}
console.log("\nAll tables complete.");
