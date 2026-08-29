#!/usr/bin/env node
/**
 * R25 — does the nightly backup actually hold what it claims to?
 *
 *   node scripts/verify-backup.mjs                 # newest local backups/<ts>/
 *   node scripts/verify-backup.mjs --ref origin/backups   # what is PUBLISHED
 *
 * WHY THIS EXISTS. `backup-database.mjs` runs nightly, reports success, and
 * posts a green Lark message. Nobody has ever checked the file it produced.
 * An untested backup is a hope, and the specific way this one could be wrong
 * is not "it crashed" — it is that it looks complete and is not.
 *
 * THIS IS THE CHEAP HALF, AND IT IS DELIBERATELY NOT CALLED A RESTORE TEST.
 * It proves the bytes are internally consistent and that the table list is
 * explainable. It does NOT prove the data can rebuild a database — see the
 * closing summary this prints, and 16.D.5's container work, for that. Naming
 * this "verify" and stopping here would recreate the exact problem it is
 * about: a check that reassures without establishing the thing anyone cares
 * about.
 *
 * IT PRINTS NO ROW VALUES, EVER. Table names, counts and key names only. The
 * backup holds 5,132 contacts with names, emails and phone numbers, and a
 * verification tool that spills them into a terminal or a CI log has made the
 * problem worse. Every read below either counts lines or reads Object.keys().
 */
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// THREE levels: scripts -> web -> apps -> repo root. Two lands on `apps/`,
// where `supabase/migrations` does not exist and git's `<rev>:<path>` resolves
// against a different prefix — which surfaced as "no manifest.json exists",
// i.e. as a broken BACKUP rather than a broken path. Caught by running it.
const REPO = path.resolve(HERE, "..", "..", "..");
const MIGRATIONS = path.join(REPO, "supabase", "migrations");
if (!existsSync(MIGRATIONS)) {
  // Refuse rather than silently report zero schema objects in section 4, which
  // would read as "the schema is empty" instead of "the reader is lost".
  console.error(`verify-backup: cannot find ${MIGRATIONS} — REPO resolved to ${REPO}`);
  process.exit(2);
}

let pass = 0;
let fail = 0;
const ok = (name, cond, detail = "") => {
  if (cond) {
    pass++;
    console.log(`  PASS  ${name}${detail ? `  — ${detail}` : ""}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}${detail ? `  — ${detail}` : ""}`);
  }
};
const section = (t) => {
  console.log(`\n${t}`);
  console.log("─".repeat(78));
};

const refArg = process.argv.indexOf("--ref");
const ref = refArg === -1 ? null : process.argv[refArg + 1];

/**
 * Two sources, one shape. Reading a git ref is what checks the PUBLISHED
 * artifact rather than a local run that may never have been committed — and
 * the published one is the only copy a restore would actually have.
 */
function loadFromRef(gitRef) {
  const list = execFileSync("git", ["ls-tree", "--name-only", `${gitRef}:nightly`], {
    cwd: REPO,
    encoding: "utf8",
  })
    // Trim each line rather than only dropping empties: git prints CRLF on
    // Windows, so every name arrives as "manifest.json\r" and matches nothing.
    // The symptom is "no manifest exists" — which reads like a broken BACKUP
    // rather than a broken READER, the most misleading shape a checker can
    // have. Caught on the first run against the real branch.
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return {
    label: `${gitRef}:nightly`,
    files: list,
    read: (f) => execFileSync("git", ["show", `${gitRef}:nightly/${f}`], { cwd: REPO, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }),
  };
}

function loadFromDisk() {
  const root = path.join(REPO, "backups");
  if (!existsSync(root)) return null;
  const dirs = readdirSync(root).filter((d) => existsSync(path.join(root, d, "manifest.json"))).sort();
  if (!dirs.length) return null;
  const dir = path.join(root, dirs[dirs.length - 1]);
  return {
    label: path.relative(REPO, dir),
    files: readdirSync(dir),
    read: (f) => readFileSync(path.join(dir, f), "utf8"),
  };
}

const src = ref ? loadFromRef(ref) : loadFromDisk();

if (!src) {
  console.log("R25 — backup verification");
  console.log("  SKIPPED — no local backups/<timestamp>/ directory and no --ref given.");
  console.log("  Run `npm run backup` first, or pass --ref origin/backups to check the published one.");
  process.exitCode = 0;
} else {
  console.log(`R25 — backup verification against ${src.label}`);

  // ── 1 ──────────────────────────────────────────────────────────────────────
  section("1. The manifest and the files agree with each other");

  const manifestRaw = src.files.includes("manifest.json") ? src.read("manifest.json") : null;
  ok("a manifest exists", Boolean(manifestRaw), manifestRaw ? "" : "no manifest.json — nothing else can be checked");

  let manifest = null;
  if (manifestRaw) {
    try {
      manifest = JSON.parse(manifestRaw);
    } catch (e) {
      ok("the manifest parses", false, String(e));
    }
  }

  if (manifest) {
    ok("the manifest parses", true, `taken_at=${manifest.taken_at} migration=${manifest.latest_migration}`);
    ok(
      "the backup reported itself complete",
      manifest.complete === true,
      `complete=${manifest.complete}`
    );

    const ndjson = src.files.filter((f) => f.endsWith(".ndjson"));
    const manifestTables = (manifest.tables ?? []).map((t) => t.table);

    const missingFile = manifestTables.filter((t) => !ndjson.includes(`${t}.ndjson`));
    ok("every table in the manifest has a file", missingFile.length === 0, missingFile.join(", ") || `${manifestTables.length} tables`);

    const orphanFile = ndjson.map((f) => f.replace(/\.ndjson$/, "")).filter((t) => !manifestTables.includes(t));
    // An unlisted file is the more dangerous direction: it would be restored
    // by a loop over the directory and be invisible to a loop over the manifest.
    ok("every file is listed in the manifest", orphanFile.length === 0, orphanFile.join(", ") || `${ndjson.length} files`);

    // ── 2 ────────────────────────────────────────────────────────────────────
    section("2. Every line parses, and the counts are the manifest's own");

    let badLines = 0;
    let totalRows = 0;
    const mismatched = [];
    for (const entry of manifest.tables ?? []) {
      const file = `${entry.table}.ndjson`;
      if (!src.files.includes(file)) continue;
      const text = src.read(file);
      const lines = text.split("\n").filter((l) => l.length > 0);
      totalRows += lines.length;
      for (const line of lines) {
        try {
          JSON.parse(line);
        } catch {
          badLines++;
        }
      }
      if (lines.length !== entry.written) mismatched.push(`${entry.table}: file ${lines.length} vs manifest ${entry.written}`);
      if (entry.complete !== true) mismatched.push(`${entry.table}: complete=${entry.complete}`);
    }

    ok("every line in every file is valid JSON", badLines === 0, `${badLines} malformed line(s)`);
    ok("every file's line count matches its manifest entry", mismatched.length === 0, mismatched.slice(0, 5).join(" · ") || "all tables");
    ok(
      "the row total matches the manifest's own total",
      totalRows === manifest.total_rows,
      `${totalRows.toLocaleString()} vs ${Number(manifest.total_rows).toLocaleString()}`
    );

    // ── 3 ────────────────────────────────────────────────────────────────────
    section("3. The table list is EXPLAINED, not merely tolerated");

    // The check that matters most. `backup-database.mjs` discovers tables from
    // PostgREST's OpenAPI document and filters names beginning "v_" to drop
    // views. That is a NAMING CONVENTION standing in for a type check: a real
    // table named v_something would be silently omitted — no file, no manifest
    // entry, and a green Lark message. Comparing against the migrations is the
    // only thing that would notice.
    // ONLY MIGRATIONS THAT EXISTED WHEN THE SNAPSHOT WAS TAKEN. Comparing a
    // backup against today's schema flags every table added since as
    // "missing", which is false and is worse than no check: a check that cries
    // wolf on every new table teaches people to ignore it. Caught on the first
    // real run — `jobs` (0167) was reported missing from a snapshot whose own
    // manifest says it stopped at 0164.
    const highWater = Number((manifest.latest_migration ?? "9999").slice(0, 4));
    const atSnapshot = readdirSync(MIGRATIONS)
      .filter((f) => f.endsWith(".sql"))
      .filter((f) => Number(f.slice(0, 4)) <= highWater);
    console.log(`  note  comparing against the ${atSnapshot.length} migrations that existed at ${manifest.latest_migration}, not today's ${readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).length}`);

    const createTable = new Set();
    for (const f of atSnapshot) {
      const sql = readFileSync(path.join(MIGRATIONS, f), "utf8");
      for (const m of sql.matchAll(/^\s*create table (?:if not exists )?(?:public\.)?([a-z_][a-z0-9_]*)/gim)) {
        createTable.add(m[1]);
      }
      for (const m of sql.matchAll(/^\s*drop table (?:if exists )?(?:public\.)?([a-z_][a-z0-9_]*)/gim)) {
        createTable.delete(m[1]);
      }
    }

    // Every difference must be named here. An unexplained one fails, which is
    // the point: the failure is how a silently-dropped table becomes visible.
    const EXPLAINED = {
      site_monitor_keys: "deliberate exclusion (NEVER_BACKED_UP) — per-site CAPTCHA-bypass secrets, regenerable, and this backup is committed to git",
    };

    const inSchemaNotBackup = [...createTable].filter((t) => !manifestTables.includes(t)).sort();
    const unexplained = inSchemaNotBackup.filter((t) => !EXPLAINED[t]);

    for (const t of inSchemaNotBackup.filter((t) => EXPLAINED[t])) {
      console.log(`  note  ${t} is absent by design — ${EXPLAINED[t]}`);
    }

    ok(
      "no table exists in the schema but is missing from the backup without a stated reason",
      unexplained.length === 0,
      unexplained.length
        ? `${unexplained.length} unexplained: ${unexplained.join(", ")} — either add it to EXPLAINED with a reason, or find out why the backup skipped it`
        : `${manifestTables.length} backed up, ${Object.keys(EXPLAINED).length} deliberately skipped`
    );

    const viewShaped = manifestTables.filter((t) => t.startsWith("v_"));
    ok(
      "no backed-up table is named v_* (the filter that drops views would have eaten it)",
      viewShaped.length === 0,
      viewShaped.join(", ") || "none"
    );

    // ── 4 ────────────────────────────────────────────────────────────────────
    section("4. What this backup CANNOT do, counted rather than asserted");

    // Not pass/fail. These are the numbers that turn "we have a backup" into
    // "we have half a restore", and printing them is the whole point of R25.
    // DISTINCT NAMES, not statement counts. A first version counted matches,
    // which double-counts every `create or replace` — it reported 37 views
    // where 18 exist and 68 functions where far fewer do. Overstating the
    // gap to make the point is the same dishonesty as understating it, and
    // this number is quoted to argue for real work.
    const named = (re, sql, set) => {
      for (const m of sql.matchAll(re)) set.add(m[1]);
    };
    const fns = new Set(), views = new Set(), policies = new Set(), indexes = new Set(), triggers = new Set(), exts = new Set();
    let fk = 0;
    for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql"))) {
      const sql = readFileSync(path.join(MIGRATIONS, f), "utf8");
      named(/create (?:or replace )?function\s+(?:public\.)?([a-z_][a-z0-9_]*)/gi, sql, fns);
      named(/create (?:or replace )?view\s+(?:public\.)?([a-z_][a-z0-9_]*)/gi, sql, views);
      named(/create policy\s+"?([^"\n(]+?)"?\s+on/gi, sql, policies);
      named(/create (?:unique )?index\s+(?:if not exists\s+)?([a-z_][a-z0-9_]*)/gi, sql, indexes);
      named(/create trigger\s+([a-z_][a-z0-9_]*)/gi, sql, triggers);
      named(/create extension\s+(?:if not exists\s+)?"?([a-z_-]+)"?/gi, sql, exts);
      fk += [...sql.matchAll(/\breferences\s+[a-z_]/gi)].length;
    }
    console.log(`  The backup holds ROWS ONLY. Absent from it, and required for the rows to mean anything:`);
    console.log(`    ${fns.size} functions · ${views.size} views · ${policies.size} RLS policies`);
    console.log(`    ${indexes.size} indexes · ${triggers.size} triggers · ${exts.size} extensions · ${fk} foreign-key clauses`);
    console.log(`  (distinct names, so a create-or-replace is counted once; FK clauses are statements)`);
    console.log(`  These live in supabase/migrations/ on main. The only link between the two is`);
    console.log(`  manifest.latest_migration = ${manifest.latest_migration}, one string, enforced by nothing.`);
    console.log(`  RLS in particular: restoring rows without policies yields a database that is OPEN,`);
    console.log(`  not one that is merely broken.`);

    // ── 5 ────────────────────────────────────────────────────────────────────
    section("5. Provenance the manifest claims to carry");

    ok("the manifest records the code commit it was taken at", Boolean(manifest.git_commit), manifest.git_commit ?? "(null)");
    // docs/VERSIONS.md asserts the tag "is read directly from the code repo at
    // backup time — not typed in by hand, so the two cannot silently drift
    // apart". actions/checkout@v4 fetches depth 1 with no tags, so
    // `git describe --tags` throws in the nightly job and the bare catch
    // swallows it. The commit sha still pins the snapshot, so this is a
    // weakened guarantee rather than a lost one — but the document overstates
    // it, and a warning is the honest shape for that.
    if (!manifest.git_tag) {
      console.log(`  warn  git_tag is null. docs/VERSIONS.md says it cannot drift from the code;`);
      console.log(`        in the nightly job it is never captured at all (checkout is depth 1,`);
      console.log(`        no tags, and git describe throws into a bare catch). git_commit still`);
      console.log(`        pins it, so provenance is weaker than documented, not absent.`);
    } else {
      ok("the manifest records a git tag", true, manifest.git_tag);
    }
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  console.log(
    `\nTHIS IS NOT A RESTORE TEST. It proves the file is internally consistent and its\n` +
      `table list is explainable. Whether these rows can rebuild a working database is a\n` +
      `different question, and the answer today is no without the migrations applied first\n` +
      `— see docs/VERSIONS.md and roadmap R25.\n`
  );
  process.exitCode = fail === 0 ? 0 : 1;
}
