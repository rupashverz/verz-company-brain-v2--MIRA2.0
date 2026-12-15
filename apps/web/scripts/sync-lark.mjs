#!/usr/bin/env node
/**
 * Lark renewals Base -> Company Brain, read-only sync.
 *
 * Reads via `lark-cli` under Rupash's own OAuth (user identity) — the
 * deployed app's bot identity still lacks the base:* scopes needed for
 * this (confirmed again 2026-08-14: `app_scope_not_applied` on
 * base:table:read), so this has to run interactively, not from a
 * deployed route. Shells out to `lark-cli base +record-list --output
 * <ndjson>` rather than reimplementing Lark's OAuth/token-refresh in this
 * script, since the CLI already owns that.
 *
 * The base token below is PRODUCTION — verified 2026-08-15 against the
 * production URL Rupash supplied; see the note above BASE_TOKEN. See
 * docs/DATA_SOURCES.md for the field list and the authority rules this
 * mapping follows (Status + Date of Expiry decide expiry, Renew Note is
 * commentary only, domain lives in either Domain Linked or Task
 * Description depending on line type).
 *
 * Client/website resolution matches Laravel's rule (docs/DATA_SOURCES.md):
 * domain first, name as fallback, never auto-merge an ambiguous name match.
 * Lark's own parent/child hierarchy (`Parent items`) is a real link field,
 * not reconstructed — every child inherits its parent's resolved client, so
 * records are processed in actual chain-depth order (not assumed to be a
 * single flat level — the documented sample was 2 levels, but the real
 * base turned out to have at least one genuine 3-level chain).
 *
 * NOT PURELY ADDITIVE ANY MORE. Until 2026-08-18 this script only ever
 * upserted, so it had no way to represent a record that had been deleted in
 * Lark; 1,000 such rows sat in the Brain looking live. It now reconciles both
 * directions — a record gone from the Base is marked `source_deleted_at`
 * (never deleted; CP0), and a record that comes back has that mark cleared.
 * Absence is CONFIRMED against Lark record by record before anything is
 * written, because missing from a paginated fetch and deleted at source are
 * not the same claim. See migration 0067 and `confirmAbsentAtSource` below.
 *
 * EVERYTHING THIS WRITES IS THE COMPANY'S, NOT A DEPARTMENT'S (16.B.9, 0123).
 * The four tables it touches — clients, websites, contacts, service_lines — are
 * the shared class the item names: a client is not Maintenance's client, and
 * Sales will need the same row. So the `lark` connection is registered
 * `scope = 'company'`, and this sync ASSERTS that before writing rather than
 * assuming it. The assertion is not ceremony: this Base is exactly the kind of
 * source a second department would register against itself, and the day
 * somebody does, these four tables have no department column to put the answer
 * in. Failing loudly then is the whole point — see `dept-ownership.mjs`.
 *
 * Usage: node scripts/sync-lark.mjs [--dry-run] [--limit N] [--allow-mass-delete]
 */

import { readFileSync, unlinkSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createClient } from "@supabase/supabase-js";
import { writeAuditLog } from "./audit-log.mjs";
import { verifySync } from "./sync-verify.mjs";
import { larkIdentityArgs as sharedLarkIdentityArgs, larkCliError, retryOnLarkRateLimit } from "./lark-identity.mjs";
import { recordRun, claimSyncOrExit, releaseSyncSlot, statusFromVerdict } from "./record-run.mjs";
import { loadSuppressions, isSuppressed } from "./suppression.mjs";
import { canonicalDomain, hasKnownSuffix } from "./canonical-domain.mjs";
import { isVerzOwnDomain } from "./verz-domains.mjs";
import { fetchAllOrdered } from "./paginate.mjs";
import { connectionScope, assertCompanyScope } from "./dept-ownership.mjs";
import { resolveLarkSourceConfig } from "./lark-source-config.mjs";

/** The `connections` row this sync ingests through, and the tables it writes. */
const CONNECTION_KEY = "lark";
const CONNECTION_TABLES = ["clients", "websites", "contacts", "service_lines"];

// Written next to the app, not to process.cwd() — these files were
// previously created wherever the script happened to be launched from, so
// running from the repo root produced an untracked copy outside the
// .gitignore rule that only covered apps/web/.
const REVIEW_FILE = new URL("../sync-lark-review.json", import.meta.url);


// PRODUCTION. Verified 2026-08-15, not assumed.
//
// Rupash supplied the production URL:
//   verzdesign.sg.larksuite.com/sheets/NF4SsIDuqhPYRjtOOO7uAegBs6d
//     ?sheet=aGF9OW&table=tblXOwOgQnqtrMxs
// which resolves (via the sheets workbook-info call, because a /sheets/ URL
// carries the SPREADSHEET token, not the base token) to base
// ONS5b3T0RaFxcjsdq5buaQP1smd / table tblXOwOgQnqtrMxs.
//
// The two bases share all 6,211 record ids and the same 29-field
// definitions, which made them look like one Base viewed two ways. They are
// NOT. A full paginated fetch of each, compared record by record, shows the
// OLD base (PObYbXjrPao8Pmsg2w1ldp8UgSe / tble3mRutryUkkRL) is a STALE COPY
// that misses renewals the team has already processed:
//
//   recukbhhfdS7mL  old: expiry 2026-07-31, "No Reply"
//                   new: expiry 2027-07-31, "Renewed"
//   recvsapGKdwZbb  old: expiry 2026-08-14
//                   new: expiry 2027-08-14
//   rec9ZLKL6n      same expiry, note "Renewed" vs "No Reply"
//
// Syncing the old base was quietly serving expiry dates a year out of date
// on live renewals. Hence this token.
//
// THE CATCH, and why the two formula fields are computed below: reading
// through the production token returns NOTHING for Status or Yrs Purchased
// (both `formula` type), even when requested explicitly with --field-id.
// Rather than lose Status — which drives Active vs Expired on ~4,000
// records — both are derived here from the underlying dates. Verified
// against the old base's own computed values before relying on it:
//   Status:        Expired when Date of Expiry <= today, else Active.
//                  Confirmed exactly — Active spans 2026-08-16..2030-04-23
//                  and Expired 2011-03-22..2026-08-15, a clean boundary on
//                  today with today counting as Expired.
//   Yrs Purchased: whole years between Start Date and Date of Expiry.
//                  Confirmed — the mean gap per bucket is 1.06, 2.03, 3.05,
//                  4.03, 5.06 … years for values 1, 2, 3, 4, 5.
//
// 16.F.6 (0143, 2026-08-25): these two constants are now the FALLBACK, not
// the primary source. `resolveLarkSourceConfig()` (imported below, from its
// own file — see that file's header for why it is not inline here) reads
// `connections.config` for the "lark" row first and only falls back to the
// values re-declared there — with a named console warning — if migration
// 0143 has not been applied yet, the row or its config is empty, or the
// database cannot be reached at all.

/**
 * Lark fields that already have a dedicated column on service_lines.
 * Everything NOT in this set is preserved verbatim in `details` — see the
 * details assignment below for why that direction (exclude, don't allow-list)
 * matters.
 */
const LARK_FIELDS_WITH_OWN_COLUMN = new Set([
  "record_id",
  "Parent items",
  "Task Description",
  "Provider",
  "Domain Linked",
  "Start Date",
  "Date of Expiry",
  "Status",
  "Renew Note",
  "Yrs Purchased",
  "Price",
  "Last purchased Date",
  "POC Name",
  "Email Address",
  "Contact No.",
  "Address",
  "Remarks",
]);

function loadEnvLocal() {
  const envPath = new URL("../.env.local", import.meta.url);
  const env = {};
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m) env[m[1]] = m[2].trim();
  }
  return env;
}

/** [text](url) -> text, leaving any characters outside the brackets in
 * place. lark-cli's ndjson export renders "text with an embedded link" as
 * markdown, and does it eagerly enough that a value like
 * "office@x.com.sg" (only "office@x.com" auto-linked by Lark) comes back
 * as "[office@x.com](mailto:office@x.com).sg" — stripping the brackets
 * and dropping the (...) reconstructs the real original string, since the
 * ".sg" outside the brackets was never touched. */
function stripMarkdownLinks(raw) {
  if (raw == null) return null;
  return String(raw).replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
}

// The shared helper, not a local normalizer — it is the exact twin of the
// websites.domain generated column (it strips markdown itself, so Lark's
// "[www.x.com](http://www.x.com)" export format is handled). Keys computed
// here therefore always match what Postgres stored; a local variant that
// drifted by one character would silently create duplicate clients for the
// subset of rows where the two disagreed.
const normalizeUrl = canonicalDomain;

function normalizeName(raw) {
  if (!raw) return null;
  const s = String(raw).trim().replace(/\s+/g, " ");
  return s || null;
}

/**
 * Lark date fields come back as ISO instants representing SGT midnight
 * (e.g. "2025-05-09T16:00:00.000+00:00" = 2025-05-10 00:00 in Singapore) —
 * taking the UTC calendar date directly would be off by one day. Format in
 * the Asia/Singapore timezone explicitly instead of doing manual offset
 * math, so this stays correct regardless of how the instant is expressed.
 */
function parseLarkDate(raw) {
  if (!raw) return null;
  const d = new Date(raw);
  if (isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Singapore" }).format(d); // YYYY-MM-DD
}

function parsePrice(raw) {
  if (raw == null || raw === "") return null;
  if (typeof raw === "number") return raw;
  const cleaned = String(raw).replace(/[^0-9.]/g, "");
  const n = Number(cleaned);
  return Number.isFinite(n) && cleaned !== "" ? n : null;
}

function parseYears(raw) {
  if (raw == null || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/**
 * Lark's `Status` formula, reproduced.
 *
 * The production base returns nothing for `Status` (it is a formula field
 * and the API does not evaluate it through this token), so it is derived
 * from the same input Lark's own formula uses. The rule was reverse-engineered
 * from ~4,000 records the old base HAD computed, and the boundary is exact:
 * every "Active" row expires 2026-08-16 or later, every "Expired" row
 * 2026-08-15 or earlier — i.e. expiry on or before today counts as expired.
 *
 * Returns null when there is no expiry date, matching Lark, which leaves
 * Status empty on the company header rows that carry no dates.
 */
function deriveStatus(expiryDate) {
  if (!expiryDate) return null;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Singapore" }).format(new Date());
  return expiryDate <= today ? "Expired" : "Active"; // ISO dates compare correctly as strings
}

/**
 * Lark's `Yrs Purchased` formula, reproduced — whole years between Start
 * Date and Date of Expiry. Verified against the old base's computed values:
 * the mean gap for each bucket is 1.06, 2.03, 3.05, 4.03, 5.06 … years for
 * stored values 1, 2, 3, 4, 5, so rounding the span to whole years
 * reproduces it.
 */
function deriveYears(startDate, expiryDate) {
  if (!startDate || !expiryDate) return null;
  const days = (new Date(expiryDate).getTime() - new Date(startDate).getTime()) / 86400000;
  if (!Number.isFinite(days) || days < 0) return null;
  return Math.round(days / 365.25);
}

function parseEmails(raw) {
  const stripped = stripMarkdownLinks(raw);
  if (!stripped) return [];
  return stripped
    .split(/[;/,\s]+/)
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.includes("@"));
}

/**
 * Rule-based, not an LLM pass — deliberately conservative. The real base
 * turned out far more varied than the documented sample (mail hosting,
 * AWS backups, Google Workspace, VPS, dozens of provider names never seen
 * in the original screenshots), so this only classifies what it can match
 * with real confidence and leaves everything else as 'other'. Per
 * docs/DATA_SOURCES.md: never guess 'hosting' as a default, because a
 * misfiled line silently disappears from renewal sweeps. Widening this
 * (likely with an LLM classifier, as the doc originally proposed) is
 * legitimate follow-up work once the 'other' bucket's real size is known.
 */
function classifyLineType(description, provider) {
  const d = (description || "").toLowerCase();
  const p = (provider || "").toLowerCase();

  if (/^domain\s*:/.test(d) || d.includes("domain name")) return "domain";
  if (/rapidssl|\bssl\b|certificate/.test(d) || /rapidssl/.test(p)) return "ssl";
  if (/cloudflare/.test(d) || /cloudflare/.test(p)) return "cdn";
  if (/annual mt service|maintenance/.test(d)) return "maintenance";
  if (
    /^hosting\s*:/.test(d) ||
    /business\s?\d|isv\s?\d|vps|managed/.test(d) ||
    /vodien|gce hosting|hostso|hostelite|siteground|web guard|managed (aws|pro)/.test(p)
  ) {
    return "hosting";
  }
  return "other";
}

/**
 * The identity flags every Lark read in this file shares.
 *
 * `--as bot`, and this is what makes the sync SCHEDULABLE.
 *
 * Without it lark-cli falls back to user identity: Rupash's own OAuth
 * token, cached in his OS keychain. That works on his laptop and
 * nowhere else — no keychain and no browser in a container or a CI
 * runner — which is why this was the one sync that could not be
 * automated anywhere, on any host.
 *
 * `--as bot` mints a tenant token from the app id and secret in
 * lark-cli's own config instead, so there is no human session in the
 * loop. It needed two things on the Lark side, both now done and both
 * verified by the error CHANGING rather than by anyone's say-so:
 *   base:record:read granted    99991672 app_scope_not_applied -> gone
 *   MIRA added to the Base      91403 no permission            -> gone
 *
 * The bot has `base:record:read` and NOTHING ELSE — `base:table:read` is
 * still unapplied (99991672, re-confirmed 2026-08-18), so `+table-list`
 * and the authoritative `records_count` it reports are NOT available to
 * the scheduled sync. That ruled out the obvious way to prove a fetch was
 * complete, and is why `confirmAbsentAtSource` below asks about records
 * one at a time instead.
 *
 * The profile carrying MIRA's credentials must be selected by the
 * caller (LARK_CLI_PROFILE); the app secret is never passed on the
 * command line, where it would show up in a process list.
 */
// Moved to scripts/lark-identity.mjs (2026-09-02) so the wiki sync cannot
// drift from it. `requireBot` preserves this file's own invariant exactly:
// there is no user-identity path here to accidentally take, and a bad config
// must fail loudly rather than fall back to a browser OAuth prompt that would
// hang a runner. Verified identical output for both env shapes before landing.
function larkIdentityArgs(env) {
  return sharedLarkIdentityArgs(env, { requireBot: true });
}

/**
 * Run a lark-cli command that writes an ndjson artifact; return the parsed
 * stdout, the records, and the manifest. Always cleans up both files.
 *
 * shell: true on Windows — npx resolves to npx.cmd via PATHEXT the way a
 * shell finds it; execFileSync without a shell doesn't do that resolution
 * and fails with ENOENT even though `npx ...` works fine typed directly
 * into a terminal. Node warns that shell:true args are concatenated rather
 * than escaped, so NO ARGUMENT HERE MAY CONTAIN A SPACE. That is not a
 * theoretical constraint: adding `--field-id "Task Description"` to the
 * confirmation call below split it into two args and the CLI rejected
 * `Description` as a positional. Every argument this file passes is a
 * hardcoded flag, a token, a number, a relative path, or a Lark record id
 * (`rec` plus alphanumerics) — space-free by construction, never external
 * input.
 */
function runLarkNdjson(args, tmpFile) {
  const manifestFile = tmpFile.replace(/\.ndjson$/, ".manifest.json");
  try {
    // The CLI's own explanation survives a non-zero exit. Without this the
    // thrown message is the command line, which is how a wiki sync failure
    // spent a night saying nothing (see larkCliError).
    //
    // A "too busy" answer from Lark is asked again, a few seconds apart, rather
    // than ending the sync (2026-12-15: every run died on its first call).
    const raw = retryOnLarkRateLimit(() => {
      try {
        return execFileSync("npx", args, { encoding: "utf8", maxBuffer: 1024 * 1024 * 64, shell: true });
      } catch (err) {
        throw larkCliError(err, args);
      }
    });
    const stdout = JSON.parse(raw);
    const records = readFileSync(tmpFile, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const manifest = existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, "utf8")) : null;
    return { stdout, records, manifest };
  } finally {
    if (existsSync(tmpFile)) unlinkSync(tmpFile);
    if (existsSync(manifestFile)) unlinkSync(manifestFile);
  }
}

/**
 * Returns { records, exhausted, revs }.
 *
 * `exhausted` is true ONLY when pagination ended because Lark said
 * has_more: false — this is the whole table, not a prefix of it. A run that
 * stopped early on --limit returns false, and the tombstone pass refuses to
 * run on it. Before this the two exits were indistinguishable from outside
 * the function, which is exactly the ambiguity that lets a partial fetch be
 * read as "everything else was deleted".
 *
 * `revs` is the Base revision each page reported. Offset pagination over a
 * table somebody is editing can skip rows that shift between pages, so a rev
 * that moves mid-fetch means this is not a consistent snapshot. It does not
 * make the upserts wrong — every record fetched is still current — but it
 * does make "absent from the fetch" unreliable, which the tombstone pass
 * accounts for.
 */
async function fetchAllLarkRecords(env, limit, baseToken, tableId) {
  const records = [];
  const revs = [];
  let offset = 0;
  let exhausted = false;
  const PAGE = 2000;
  for (;;) {
    // Relative, not absolute — an absolute path here ("...AI Transformation...")
    // contains a space that cmd.exe's shell-quoting (via execFileSync's
    // shell:true) did not escape correctly, splitting it into two args and
    // breaking the CLI call. A relative path sidesteps that entirely.
    const tmpFile = `scripts/_lark-page-${offset}.ndjson`;
    const args = [
      "lark-cli",
      "base",
      "+record-list",
      "--base-token",
      baseToken,
      "--table-id",
      tableId,
      "--output",
      tmpFile,
      "--limit",
      String(Math.min(PAGE, limit ? limit - records.length : PAGE)),
      "--offset",
      String(offset),
      "--minimal-stdout",
      ...larkIdentityArgs(env),
    ];
    const { stdout, records: page, manifest } = runLarkNdjson(args, tmpFile);
    records.push(...page);
    if (manifest?.rev != null) revs.push(manifest.rev);
    offset += page.length;
    if (!stdout.has_more) {
      exhausted = true;
      break;
    }
    if (limit && records.length >= limit) break;
  }
  return { records, exhausted, revs };
}

/**
 * Ask Lark directly whether each of these record ids still exists.
 *
 * THE POINT OF THIS FUNCTION IS THAT "MISSING FROM THE LIST" IS NOT EVIDENCE.
 * A record can be absent from a paginated fetch because it was deleted at
 * source, or because a page came back short, or because the table changed
 * underneath the offsets, or because a permission narrowed. Only the first
 * justifies a tombstone, and the cost of getting it wrong is a live renewal
 * silently dropping out of the morning digest — the same failure this whole
 * change exists to fix, pointed the other way. So every candidate is
 * confirmed one by one before anything is written.
 *
 * `+record-get` reports absences in its manifest's `record_not_found`, and
 * that is the authoritative signal. The ndjson artifact is NOT: a missing
 * record still gets a row there with every field null, so reading the
 * records would make a deleted line and an empty live one look identical.
 *
 * Batched at 100, Lark's cap for a batch get. Measured 2026-08-18 on a
 * deliberately mixed batch of 95 known-deleted and 5 known-live ids:
 * 95 reported absent, 0 false positives, 1.7s per batch.
 */
const CONFIRM_BATCH = 100;

function confirmAbsentAtSource(env, recordIds, baseToken, tableId) {
  const absent = [];
  const stillPresent = [];
  for (let i = 0; i < recordIds.length; i += CONFIRM_BATCH) {
    const batch = recordIds.slice(i, i + CONFIRM_BATCH);
    const tmpFile = `scripts/_lark-confirm-${i}.ndjson`;
    const args = [
      "lark-cli",
      "base",
      "+record-get",
      "--base-token",
      baseToken,
      "--table-id",
      tableId,
      ...batch.flatMap((id) => ["--record-id", id]),
      "--output",
      tmpFile,
      "--minimal-stdout",
      ...larkIdentityArgs(env),
    ];
    const { manifest } = runLarkNdjson(args, tmpFile);
    // No manifest means no `record_not_found`, and an absence we cannot read
    // is not an absence we may act on — treat the whole batch as present.
    const notFound = new Set(manifest?.record_not_found ?? []);
    for (const id of batch) (notFound.has(id) ? absent : stillPresent).push(id);
    console.log(`  confirmed ${Math.min(i + CONFIRM_BATCH, recordIds.length)}/${recordIds.length}`);
  }
  return { absent, stillPresent };
}

async function fetchAll(supabase, table, columns, opts) {
  return fetchAllOrdered(supabase, table, columns, opts);
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");

  // ── ONE RUN AT A TIME (0196, roadmap 2.4.5.3) ──────────────────────────
  //
  // Taken HERE, in the script, rather than in the console route or the worker
  // handler, because the script is the one thing both callers run. Cron
  // invokes this file directly in its own container; the "run now" button
  // enqueues a job whose handler invokes this same file. A lock either of
  // them could skip would not be a lock.
  //
  // AFTER the dry-run flag is read, deliberately: a dry run writes nothing,
  // so making it queue behind a real run would stop the one command anybody
  // reaches for while a sync is misbehaving.
  //
  // Fails OPEN — see acquireSyncSlot. Only somebody else's live lease stops
  // this, and it exits 3 with the holder named rather than 0 (which would
  // tell cron the sync ran) or 1 (which is indistinguishable from a crash).
  if (!dryRun) await claimSyncOrExit("lark");
  // Escape hatch for the mass-deletion guard below. Not a flag anyone should
  // reach for casually — it exists so that a genuinely huge, genuinely
  // intended source-side clearout can be completed in one run instead of
  // needing this file edited under time pressure.
  const allowMassDelete = args.includes("--allow-mass-delete");
  const limitArg = args.find((a) => a.startsWith("--limit"));
  const limit = limitArg ? Number(limitArg.split("=")[1] ?? args[args.indexOf(limitArg) + 1]) : null;

  const env = loadEnvLocal();
  const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
  });

  // 16.F.6 (0143). Resolved before anything else needs it — both the fetch
  // below and the confirm-absent pass further down read the same base/table,
  // and threading one resolved value is how they are kept from disagreeing
  // rather than each re-deriving it. Never throws; see the function.
  const { baseToken, tableId, source: larkSourceOf } = await resolveLarkSourceConfig(supabase, CONNECTION_KEY);
  console.log(`Lark source parameters: ${larkSourceOf}`);

  // ONE timestamp for the whole run, stamped on every row it writes.
  //
  // This used to be `new Date()` evaluated per row, which spread a single
  // run across 372 distinct values of `synced_at` — measured. That made
  // "which rows did the last full sync touch?" unanswerable except by
  // eyeballing a date, and that question is the entire basis of the
  // tombstone pass below and of the two integrity checks that police it.
  // One value per run makes it exact set membership instead of a guess.
  const runStartedAt = new Date().toISOString();

  // 16.B.9. WHOSE ROWS ARE THESE — asked before the Base is read, not after.
  //
  // Everything below writes into company-shared tables that have no department
  // column, so the only class this sync can honestly serve is `company`. A dry
  // run skips the check: it writes nothing, and refusing to PREVIEW because the
  // database is one migration behind would make the safe mode the fragile one.
  if (!dryRun) {
    assertCompanyScope(await connectionScope(supabase, CONNECTION_KEY), CONNECTION_TABLES);
  }

  console.log("Fetching Lark records (paginated)...");
  const { records, exhausted, revs } = await fetchAllLarkRecords(env, limit, baseToken, tableId);
  console.log(`  ${records.length} records`);

  const recordById = new Map(records.map((r) => [r.record_id, r]));

  // Sort by actual chain depth, not a single has-parent/no-parent split.
  // docs/DATA_SOURCES.md's documented example is 2 levels (company ->
  // domain/hosting), but the real base turned out to have at least one
  // genuine 3-level chain (found via the review queue on a first pass: a
  // record whose own parent was itself a child) — a simple boolean sort
  // processes every child in one undifferentiated group, so a grandchild
  // could land before the parent-child it depends on. Walking each
  // record's real chain depth and sorting ascending handles any depth
  // correctly instead of assuming a fixed one.
  function depthOf(record, seen = new Set()) {
    const parentId = record["Parent items"]?.[0]?.id;
    if (!parentId || seen.has(record.record_id)) return 0;
    const parent = recordById.get(parentId);
    if (!parent) return 0;
    seen.add(record.record_id);
    return 1 + depthOf(parent, seen);
  }
  const depths = new Map(records.map((r) => [r.record_id, depthOf(r)]));

  /**
   * The TRUE root's Task Description, not just the immediate parent's —
   * confirmed as a real bug against production-scale data, not theoretical:
   * for a genuine 3-level chain, the immediate parent is frequently itself
   * a product/domain line ("Vodien ISV20", "Domain: www.x.com"), not a
   * company name, so a naive one-hop lookup stored the wrong thing in
   * `parent_company_name` for every record under it. client_id resolution
   * was already correct (recordClientId cascades through recursion in the
   * main loop below) — this only fixes the human-readable display field,
   * which matters on its own: a field literally named parent_company_name
   * showing a hosting plan name instead of the company is a real
   * correctness bug even though it didn't corrupt any client linkage.
   */
  function rootDescriptionOf(record, seen = new Set()) {
    const parentId = record["Parent items"]?.[0]?.id;
    if (!parentId || seen.has(record.record_id)) return record["Task Description"] || null;
    const parent = recordById.get(parentId);
    if (!parent) return record["Task Description"] || null;
    seen.add(record.record_id);
    return rootDescriptionOf(parent, seen);
  }
  records.sort((a, b) => depths.get(a.record_id) - depths.get(b.record_id));

  console.log("Reading current Supabase clients/websites...");
  const existingClients = await fetchAll(supabase, "clients", "id, name");
  // `domain` is a generated canonical hostname (migration 0009) — prefer it
  // over re-normalizing primary_url here, so the sync matches on exactly
  // the same value the database and the search tool use. Falls back to
  // local normalization only if the column is somehow absent.
  const existingWebsites = await fetchAll(supabase, "websites", "id, client_id, primary_url, domain");
  console.log(`  ${existingClients.length} clients, ${existingWebsites.length} websites`);

  const websiteByUrl = new Map();
  // Who owns each website, so a service line can follow its own domain rather
  // than its Lark family — see "A LINE FOLLOWS ITS OWN WEBSITE" below.
  const websiteOwnerById = new Map();
  for (const w of existingWebsites) {
    const key = w.domain || normalizeUrl(w.primary_url);
    if (key) websiteByUrl.set(key, w);
    if (w.client_id) websiteOwnerById.set(w.id, w.client_id);
  }
  const clientsByName = new Map();
  for (const c of existingClients) {
    // Markdown-unwrapped on BOTH sides, exactly as `nameKey` is built from the
    // Lark description below. Normalising only the incoming side would make
    // this fix depend on `fix-client-name-markdown.mjs` having already run:
    // the 79 rows still holding "[GD FOOD PTE. LTD.](…zoho…)" would stop
    // matching their own families and get a duplicate created instead. The two
    // meet in the middle — the same reasoning as searchable_name() in 0057 —
    // so the sync is correct before, during and after the repair.
    const key = normalizeName(stripMarkdownLinks(c.name))?.toLowerCase();
    if (!key) continue;
    if (!clientsByName.has(key)) clientsByName.set(key, []);
    clientsByName.get(key).push(c);
  }

  // Former names of merged-away clients (migration 0014) — same reasoning
  // as the Laravel sync: without this, a merge is undone on the next run
  // for any family that resolves by name rather than by domain.
  const aliasRows = await fetchAll(supabase, "client_aliases", "alias, client_id", { orderBy: "alias" });
  const clientIdByAlias = new Map(aliasRows.map((a) => [a.alias, a.client_id]));
  console.log(`  ${clientIdByAlias.size} client aliases loaded`);

  const newClients = new Map();
  const newWebsites = new Map();
  const recordClientId = new Map(); // lark record_id -> resolved client id (temp or real)
  // POC Name / Email Address / Contact No. are frequently only populated on
  // the PARENT (company-header) record, empty on the child domain/hosting
  // rows that actually matter operationally — confirmed against real data
  // (Rupash flagged this, verified: KBL Healthcare's POC "Dr. Wang Yi" only
  // lives on the parent row, both its child service_lines had null). Track
  // the first non-empty POC info seen per resolved client — parent-first
  // processing order means the parent's info wins by default, matching how
  // the Laravel sync captures client_email — and turn it into a real
  // contacts row rather than losing it.
  const clientContacts = new Map();
  const needsReview = [];
  const lineTypeCounts = {};
  const lineRows = [];

  // ==========================================================================
  // HOW A LARK FAMILY MAPS TO THE BRAIN — read this before changing anything
  // below. Rupash spelled this out explicitly (2026-08-15) and it drives both
  // sync correctness and search accuracy.
  //
  // A "family" is a parent row plus its child rows. The parent carries the
  // COMPANY (and usually the POC name/email/phone); the children are the
  // individual things Verz sells them — a domain line, a hosting line, an
  // SSL line, and so on.
  //
  // ONE FAMILY = ONE CLIENT, BUT POSSIBLY SEVERAL DIFFERENT DOMAINS.
  // This is the part that is easy to get wrong. His own worked example:
  //
  //   Ucommune                                   <- parent: the company
  //     Domain : www.uclub.asia                  <- child: domain line
  //       "Domain Linked" column = "Will not renew anymore"   (a NOTE)
  //     Business 40                              <- child: hosting line
  //       "Domain Linked" column = www.ucommune.com.sg        (a real domain)
  //
  // The correct reading is: the client is Ucommune; they hold the domain
  // uclub.asia with us and that domain has NO hosting; they also have
  // hosting with us, and the domain that hosting actually serves is
  // ucommune.com.sg. Two different domains, one client, and neither domain
  // is "the" client's domain to the exclusion of the other.
  //
  // Three consequences the code below must honour:
  //   1. The domain can arrive in EITHER field. On the domain line it is in
  //      the Task Description ("Domain : www.uclub.asia") while the
  //      "Domain Linked" column holds free-text commentary; on the hosting
  //      line it is the other way round. So urlKey tries Domain Linked
  //      first, then the description — and canonicalDomain() returns null
  //      for free text, which is what stops "Will not renew anymore" from
  //      being treated as a domain.
  //   2. Client resolution is per FAMILY (every member's domain is tried),
  //      but website linking is per RECORD (each service_line points at the
  //      website for ITS OWN domain). A hosting line must not be filed
  //      under the domain line's website just because they share a parent.
  //   3. Every distinct domain in the family becomes its own website row
  //      under that one client — so searching EITHER uclub.asia OR
  //      ucommune.com.sg finds Ucommune, which is the whole point.
  //
  // Resolve client identity per FAMILY, not per record. Fixed 2026-08-14
  // after Rupash flagged doubt about Laravel/Lark cross-linking and it was
  // confirmed at scale: the old logic only tried a domain match on
  // top-level (parent-less) records, and had every child blindly inherit
  // whatever client the parent resolved to. But the domain that should
  // bridge to Laravel's website almost always lives on a CHILD row (the
  // actual hosting/SSL/domain line) — the parent is usually just a bare
  // company-name header with no domain of its own. Verified against real
  // data before this fix: of 308 domains present in both Laravel and Lark,
  // 304 (98.7%) resolved to two different client rows instead of one,
  // because the child's own matching domain was never even checked.
  // ==========================================================================
  function familyRootId(record, seen = new Set()) {
    const parentId = record["Parent items"]?.[0]?.id;
    if (!parentId || seen.has(record.record_id)) return record.record_id;
    const parent = recordById.get(parentId);
    if (!parent) return record.record_id;
    seen.add(record.record_id);
    return familyRootId(parent, seen);
  }

  const recordInfo = new Map();
  const familyMembers = new Map(); // rootId -> recordId[], root always first (depth-sorted fetch order)
  for (const row of records) {
    const recordId = row.record_id;
    const description = row["Task Description"] || "";
    const parentId = row["Parent items"]?.[0]?.id ?? null;
    const domainLinked = stripMarkdownLinks(row["Domain Linked"]);
    /**
     * A domain line labels itself ("Domain: www.x.com") — usually. 134 rows
     * put the BARE domain in the description with no label at all, and every
     * one of them produced no key and therefore no website: measured
     * 2026-08-18, 134 of 134 linked to nothing. 12 real domains
     * (`fotonsg.com`, `globalmove.com.sg`, `evvocybersecurity.com`,
     * `warenest.com.sg`, …) existed nowhere in `websites` because of it, and
     * 10 clients had no website at all as a result.
     *
     * THE UNLABELLED FALLBACK NEEDS A PUBLIC-SUFFIX CHECK AND THE LABELLED
     * ONE DOES NOT. "Domain:" is a human asserting that what follows is a
     * domain, so `canonicalDomain` alone can be trusted after it. Without
     * that assertion the description is arbitrary free text, and
     * `canonicalDomain` accepts any dot-separated tokens — so the first word
     * of "Y.H.H Marine Engineering Pte Ltd" becomes the domain `y.h.h`, and
     * "S.K OVERSEAS PTE LTD" becomes `s.k`. Those then behave as shared
     * domains and false-match unrelated clients, which is precisely what
     * "Released Live app in App Store" -> `released` did before 0011.
     * `hasKnownSuffix` rejects 11 such values and keeps all 123 real ones.
     *
     * FIRST TOKEN ONLY, never the whole string: a description like
     * "www.x.com renewed until 2027" must not turn into a key that includes
     * the note. `canonicalDomain` already cuts at whitespace, so this is
     * belt and braces rather than the only guard.
     */
    const domainFromDescMatch = description.match(/domain\s*(?:name)?\s*:\s*(\S+)/i);
    let domainFromDescription = domainFromDescMatch ? domainFromDescMatch[1] : null;
    if (!domainFromDescription) {
      const firstToken = stripMarkdownLinks(description).trim().split(/\s+/)[0] ?? "";
      if (hasKnownSuffix(canonicalDomain(firstToken))) domainFromDescription = firstToken;
    }
    // urlKey and urlSource must come from the SAME field. "Domain Linked"
    // sometimes holds free text rather than a domain (a real value: "Will
    // not renew anymore"), in which case the key falls through to the
    // description. Storing the other field's raw value as primary_url then
    // produced a website whose generated `domain` was null while the lookup
    // key was not — so the next run couldn't find it and created it again,
    // every run, forever.
    const urlKey = normalizeUrl(domainLinked) ?? normalizeUrl(domainFromDescription);
    const urlSource = normalizeUrl(domainLinked) ? domainLinked : normalizeUrl(domainFromDescription) ? domainFromDescription : null;
    recordInfo.set(recordId, { row, description, parentId, domainLinked, domainFromDescription, urlKey, urlSource });

    // A parentId that isn't in this fetch at all is a genuine gap in the
    // Lark source data (confirmed twice via the Lark API directly returning
    // "Record not found"), not a sync bug — flag it distinctly rather than
    // folding it into the generic "no domain and no name" reason below.
    if (parentId && !recordById.has(parentId)) {
      needsReview.push({ lark_record_id: recordId, reason: "dangling parent reference (confirmed gap in Lark source data)", parent_id: parentId, description });
    }

    const rootId = familyRootId(row);
    if (!familyMembers.has(rootId)) familyMembers.set(rootId, []);
    familyMembers.get(rootId).push(recordId);
  }

  for (const [rootId, memberIds] of familyMembers) {
    const rootDescription = recordInfo.get(rootId)?.description ?? "";
    /**
     * The company NAME, with lark-cli's markdown link syntax unwrapped —
     * the same treatment "Domain Linked", "Contact No." and every email
     * already get, and which the description path had been missing. The
     * ndjson export auto-links whatever looks like a URL or an invoice
     * contact, so a Task Description arrives as
     * "[GD FOOD PTE. LTD.](https://invoice.zoho.com/app/…)" and that whole
     * string was being stored as `clients.name` (79 rows on 2026-08-18)
     * and used as the resolution key.
     *
     * BOTH derivations below must use it, not just the stored name. If the
     * key stayed raw while the name was cleaned, a family that resolves by
     * NAME would stop matching its own repaired client and create a
     * duplicate on the very next run — which is rule S6 read backwards:
     * the sync would undo the fix by inventing a second client rather than
     * by rewriting the first.
     *
     * Unwrap in place rather than taking the bracket text, because the
     * export links only the part it recognises: "[199deal.com](http://…).sg"
     * is one name whose ".sg" sits OUTSIDE the brackets, and link-text-only
     * would silently truncate it to a different company's domain.
     */
    const rootCompanyName = stripMarkdownLinks(rootDescription) ?? "";
    const nameKey = normalizeName(rootCompanyName)?.toLowerCase();

    // Try every family member's domain, root first then children in fetch
    // order — first match against an existing (or this-run-created) website
    // wins. Only if NOTHING in the whole family has a usable domain do we
    // fall back to name-matching the root's own description.
    let clientId = null;
    for (const memberId of memberIds) {
      const info = recordInfo.get(memberId);
      if (!info.urlKey) continue;
      const existing = websiteByUrl.get(info.urlKey) ?? newWebsites.get(info.urlKey);
      // .client_id (real) / .tempClientId (pending) — NOT .id/.tempId,
      // which are the *website's own* identifier, not its owning client's.
      if (existing) {
        clientId = existing.client_id ?? existing.tempClientId;
        break;
      }
    }

    // A recorded alias is a verified human decision — it outranks the
    // name-similarity fallback below.
    if (!clientId && nameKey && clientIdByAlias.has(nameKey)) {
      clientId = clientIdByAlias.get(nameKey);
    }

    let ambiguousName = false;
    if (!clientId && nameKey) {
      const candidates = clientsByName.get(nameKey) ?? [];
      const pendingMatch = newClients.get(nameKey);
      const total = candidates.length + (pendingMatch ? 1 : 0);
      if (total === 1) {
        const match = pendingMatch ?? candidates[0];
        clientId = match.id ?? match.tempId;
      } else if (total > 1) {
        ambiguousName = true;
        needsReview.push({ lark_record_id: rootId, reason: "ambiguous client_name match", description: rootDescription, candidate_count: total });
      }
    }

    // `ambiguousName` guard: without it, a name flagged as ambiguous above
    // falls straight into this block and gets a NEW client created under
    // the same contested name — which makes the name more ambiguous next
    // run, so the same families create another client again, compounding
    // on every sync. The documented contract (this file's header) is that
    // an ambiguous name is left for a human, never auto-resolved.
    const anyUrlKey = memberIds.map((id) => recordInfo.get(id).urlKey).find(Boolean);
    if (!clientId && !ambiguousName && (nameKey || anyUrlKey)) {
      const key = nameKey ?? anyUrlKey;
      let pending = newClients.get(key);
      if (!pending) {
        pending = { tempId: `newl:${newClients.size}`, name: rootCompanyName.trim() || `Unknown Lark record ${rootId}`, status: "active" };
        newClients.set(key, pending);
      }
      clientId = pending.tempId;
    }

    if (!clientId) {
      needsReview.push({ lark_record_id: rootId, reason: "no description and no domain anywhere in the family", description: rootDescription, family_size: memberIds.length });
    }

    for (const memberId of memberIds) recordClientId.set(memberId, clientId);
  }

  for (const row of records) {
    const recordId = row.record_id;
    const { description, parentId, domainLinked, domainFromDescription, urlKey, urlSource } = recordInfo.get(recordId);
    const clientId = recordClientId.get(recordId) ?? null;

    if (clientId) {
      const pocName = row["POC Name"]?.trim() || null;
      const emails = parseEmails(row["Email Address"]);
      const phone = stripMarkdownLinks(row["Contact No."])?.trim() || null;

      // ONE CONTACT PER EMAIL, AND EVERY ROW IN THE FAMILY IS READ.
      //
      // This block used to be guarded by `!clientContacts.has(clientId)` and
      // stored `emails[0]`, which is rule S5 broken twice over in the file
      // that documents it: the first row of a family won, and within that row
      // the first address won. Rupash found it by asking MIRA for the contact
      // at pactrims.org and getting one address when Lark plainly shows two.
      //
      // Measured before fixing: **818 service lines carry more than one POC
      // email, across 682 clients** — and they are not one person with two
      // addresses. Real examples: dickson.teo@ and albert.wong@aprentalshk.com,
      // or leowcailing@gmail.com and pa.engleeho@proinvest.com.sg. Those are
      // different people, and one of each pair was invisible to search, to
      // client_360 and to MIRA.
      //
      // The first address keeps the POC name, because that is who Lark says
      // the point of contact is. Later addresses take their name from the
      // local part — the SAME fallback this file already uses when there is no
      // POC name at all. Naming the second contact "Kim Teo" would assert that
      // Albert Wong is called Dickson Teo, which is a worse failure than an
      // unpolished name.
      const bucket = clientContacts.get(clientId) ?? new Map();
      emails.forEach((email, i) => {
        const fullName = i === 0 ? pocName || email.split("@")[0] : email.split("@")[0];
        // Dedup within the client: the same address on the parent row and a
        // child row is one person, not two.
        if (!bucket.has(email)) {
          bucket.set(email, {
            full_name: fullName,
            email,
            // The phone sits beside the POC name in Lark, so it belongs to the
            // named contact. Attaching it to a colleague's row would invent a
            // number for someone who never gave one.
            phone: i === 0 ? phone : null,
            /**
             * A VERZ ADDRESS IN THE POC FIELD IS OUR ACCOUNT MANAGER, NOT THE
             * CLIENT'S POINT OF CONTACT — so it never becomes the primary.
             *
             * Lark's "Email Address" sometimes holds the Verz person handling
             * the renewal. Written as primary, that is what a screen and MIRA
             * then offer as the person to email AT the client: 16 of 21 such
             * rows were is_primary before 0074.
             *
             * Kept rather than dropped — knowing who at Verz owns the account
             * is real, and rule S2 means the raw list survives in
             * `service_lines.poc_emails` regardless. It just lands as
             * verz_team.
             *
             * `contacts.is_verz_staff` is GENERATED (0074), so the flag does
             * not depend on this line being remembered. This keeps
             * role/is_primary honest at the source too.
             */
            role: isVerzOwnDomain(email.split("@")[1]) ? "verz_team" : i === 0 ? "primary" : "additional",
            is_primary: i === 0 && !isVerzOwnDomain(email.split("@")[1]),
          });
        }
      });

      // A POC with a name or phone but NO email at all still has to land, and
      // it has no email to key on — hence the name/phone identity fallback.
      if (!emails.length) {
        const fullName = pocName || phone || null;
        if (fullName && !bucket.has(fullName)) {
          bucket.set(fullName, { full_name: fullName, email: null, phone, role: "primary", is_primary: true });
        }
      }

      if (bucket.size) clientContacts.set(clientId, bucket);
    }

    let websiteId = null;
    if (urlKey && clientId) {
      let pending = websiteByUrl.get(urlKey) ?? newWebsites.get(urlKey);
      if (!pending) {
        // primary_url MUST be urlSource — the field urlKey was derived
        // from — so the generated `domain` column round-trips back to
        // urlKey and the next run finds this row instead of recreating it.
        // `name` is unwrapped, `primary_url` is NOT — deliberately, and the two
        // are no longer the same string. primary_url is the raw observed value
        // whose whole normalisation story lives in the generated `domain`
        // column (0009-0012), and the invariant above is about the round-trip,
        // which only `domain` participates in. `name` is the label a human
        // reads on the client screen, and "[www.x.com](http://www.x.com)" is
        // not a website name. 230 existing rows are repaired separately —
        // websites are INSERT-only here, so unlike service_lines they do not
        // heal themselves on the next run.
        pending = { tempId: `neww:${newWebsites.size}`, tempClientId: clientId, name: stripMarkdownLinks(urlSource), primary_url: urlSource, status: "live" };
        newWebsites.set(urlKey, pending);
      }
      websiteId = pending.id ?? pending.tempId;
    }

    // A LINE FOLLOWS ITS OWN WEBSITE, NOT ITS FAMILY.
    //
    // `clientId` above is resolved once per Lark FAMILY, which was right when
    // one family meant one client. The bundle split ended that: a family can
    // now span several clients, because "Yeo Law" was holding Divorce Bureau
    // and HCLI was holding SGLN.HCLI — separated on Rupash's own instruction.
    // The family client then pulled every line back to the root while the
    // websites stayed with the children.
    //
    // 135 lines had drifted this way. `fix-service-line-owners.mjs` corrected
    // them in the morning and THIS SYNC PUT THEM BACK the same evening, which
    // is the alias-table lesson in a new place: **a one-off data fix that the
    // sync will undo on its next run is not a fix.** The invariant belongs
    // here, where it holds every run.
    //
    // The website's owner wins because that link is evidence (this domain
    // belongs to this client) where the family link is an inference. Lines
    // with no website keep the family client — there is nothing better.
    let lineClientId = clientId;
    if (websiteId) {
      const owner =
        websiteOwnerById.get(websiteId) ??
        (typeof websiteId === "string" && websiteId.startsWith("neww:") ? clientId : null);
      if (owner) lineClientId = owner;
    }

    const lineType = classifyLineType(description, row["Provider"]?.[0]);
    lineTypeCounts[lineType] = (lineTypeCounts[lineType] || 0) + 1;

    // Every record is written every run, including ones already synced —
    // the upsert on lark_record_id refreshes them with current values, so
    // a re-run actually picks up a status/note/date change in Lark instead
    // of silently going stale. Same design as the Laravel sync.
    lineRows.push({
      lark_record_id: recordId,
      _tempClientId: lineClientId,
      _tempWebsiteId: websiteId,
      lark_parent_record_id: parentId,
      /**
       * Both unwrapped at the WRITE, not at `description` in `recordInfo`.
       * That distinction is load-bearing: `domainFromDescription` is a raw
       * `(\S+)` capture off the same string, and every website key in this
       * sync flows from it. Cleaning the string upstream would rewrite the
       * input to domain resolution across 5,211 records to fix two display
       * fields — a blast radius wildly out of proportion to the defect, and
       * the exact shape of change that created 6 clients and 16 websites on a
       * supposedly idempotent re-run. `canonicalDomain` already strips
       * markdown itself, so the domain path needs nothing from this.
       *
       * These two heal on their own: every record is re-upserted every run
       * (see the note above), so the 1,677 descriptions and 223
       * parent_company_names carrying markdown are corrected by the next sync
       * rather than by a repair script. `websites.name` is the opposite case
       * — INSERT-only — and does need one.
       */
      parent_company_name: parentId ? stripMarkdownLinks(rootDescriptionOf(row)) : null,
      line_type: lineType,
      description: stripMarkdownLinks(description) || `(no description — record ${recordId})`,
      plan_name: row["Provider"]?.[0] ?? null,
      domain_linked: domainLinked,
      domain_from_description: domainFromDescription,
      provider: row["Provider"]?.[0] ?? null,
      start_date: parseLarkDate(row["Start Date"]),
      expires_at: parseLarkDate(row["Date of Expiry"]),
      status: row["Status"] || deriveStatus(parseLarkDate(row["Date of Expiry"])),
      renew_note: row["Renew Note"]?.[0] ?? null,
      years_purchased:
        parseYears(row["Yrs Purchased"]) ??
        deriveYears(parseLarkDate(row["Start Date"]), parseLarkDate(row["Date of Expiry"])),
      price: parsePrice(row["Price"]),
      currency: "SGD",
      last_purchased_at: parseLarkDate(row["Last purchased Date"]),
      poc_name: row["POC Name"] || null,
      poc_emails: parseEmails(row["Email Address"]),
      address: row["Address"] || null,
      remarks: row["Remarks"] || null,
      // EVERY Lark field that has no column of its own is captured here, so
      // a field can never be silently dropped again. reconcile-lark.mjs
      // found 13 that the sync was ignoring outright, including the whole
      // renewal-reminder trail — "1 Month Before", "1st Remind",
      // "2nd Remind", "3rd Reminder", "Final Reminder", "R1/R2/R3 Done",
      // "Final Done" — and "Owner", the person responsible for chasing the
      // renewal. That is exactly the state a future proactive expiry sweep
      // has to read before sending anything, or it will chase renewals the
      // team has already chased (docs/PROGRAMME_PLAN.md §9 warns about
      // colliding with the two existing reminder systems).
      //
      // Built by exclusion rather than an allow-list on purpose: a new
      // column added in Lark lands here automatically instead of being
      // invisible until someone notices.
      details: Object.fromEntries(
        Object.entries(row).filter(([k]) => !LARK_FIELDS_WITH_OWN_COLUMN.has(k))
      ),
      synced_at: runStartedAt,
      // A record present in this fetch is present at source, full stop. If it
      // carried a tombstone from an earlier run it has been restored in Lark
      // (or was never really gone), and clearing it here — on the same upsert
      // that refreshes every other value — is what keeps the mark honest.
      // Leaving resurrection to a separate pass would mean a restored line
      // stayed invisible to the digest until somebody noticed.
      source_deleted_at: null,
      sync_warnings: [],
    });
  }

  console.log(`Resolved: ${newClients.size} new clients, ${newWebsites.size} new websites, ${lineRows.length} service_lines to write, ${needsReview.length} rows flagged for review`);
  console.log("Line type distribution:", lineTypeCounts);

  // ---------------------------------------------------------------------------
  // RECONCILE AGAINST THE SOURCE: which rows vanished, and which came back
  // ---------------------------------------------------------------------------
  //
  // Everything above this point only ever ADDS knowledge. That was the whole
  // gap: `service_lines` is upsert-only on `lark_record_id`, so a record
  // deleted in Lark kept its last-known expiry date, its status and its
  // renew_note forever, and nothing downstream could tell it apart from a
  // live line. It stayed in `v_service_expiry`, which is what MIRA answers
  // renewal questions from and what the 08:00 digest reads, so a service
  // nobody sells any more could still be reported as an upcoming renewal.
  //
  // Read BEFORE the upsert, so both halves of the reconciliation are measured
  // against the same snapshot: what disappeared, and what was tombstoned but
  // has reappeared.
  const existingLines = await fetchAll(supabase, "service_lines", "lark_record_id, source_deleted_at");
  const fetchedIds = new Set(lineRows.map((r) => r.lark_record_id));
  const larkKeyed = existingLines.filter((l) => l.lark_record_id);
  const revivedIds = larkKeyed.filter((l) => l.source_deleted_at && fetchedIds.has(l.lark_record_id));
  const candidates = larkKeyed
    .filter((l) => !l.source_deleted_at && !fetchedIds.has(l.lark_record_id))
    .map((l) => l.lark_record_id);

  // A source-side clearout this large is either a genuine archive sweep or a
  // sign that something about this fetch is wrong in a way the guards below
  // did not catch. Either way it deserves a human before 1 in 4 of the
  // renewal book stops being reported. Today's real event — 1,000 dead lines
  // of 6,211, 16.1% — sits under this deliberately, so the threshold has
  // headroom over a known-legitimate purge rather than being set at it.
  const MASS_DELETE_FRACTION = 0.25;

  let toTombstone = [];
  let tombstoneSkipped = null;
  if (limit) {
    // A bounded run sees a prefix of the table by construction. Everything
    // past the limit would look deleted.
    tombstoneSkipped = `--limit ${limit} was passed, so this run saw only part of the table`;
  } else if (!exhausted) {
    tombstoneSkipped = "pagination did not reach the end of the table (has_more was still true)";
  } else if (candidates.length === 0) {
    tombstoneSkipped = null;
  } else if (candidates.length > larkKeyed.length * MASS_DELETE_FRACTION && !allowMassDelete) {
    tombstoneSkipped =
      `${candidates.length} of ${larkKeyed.length} rows (${((candidates.length / larkKeyed.length) * 100).toFixed(1)}%) ` +
      `are missing from this fetch, over the ${MASS_DELETE_FRACTION * 100}% ceiling. ` +
      `Nothing was marked. Check the Base, then re-run with --allow-mass-delete if this is real`;
  }

  if (candidates.length && !tombstoneSkipped) {
    // The revs are context, not a gate. An inconsistent snapshot (someone
    // editing the Base mid-fetch) can make a live record miss its page, but
    // the per-record confirmation below catches exactly that case — such a
    // record answers "present" and is left alone. Worth printing because it
    // explains a run where confirmation contradicts the fetch.
    if (new Set(revs).size > 1) {
      console.log(`  note: Base revision changed mid-fetch (${[...new Set(revs)].join(" -> ")}) — not a consistent snapshot`);
    }
    console.log(`\nConfirming ${candidates.length} record(s) absent at source before marking anything...`);
    const { absent, stillPresent } = confirmAbsentAtSource(env, candidates, baseToken, tableId);
    toTombstone = absent;
    if (stillPresent.length) {
      // This is the good outcome of the confirmation step doing its job: the
      // paginated fetch missed rows that genuinely exist. Loud, because it
      // means the fetch is unreliable even though the sync "succeeded".
      console.warn(
        `  WARNING: ${stillPresent.length} record(s) were missing from the fetch but DO still exist at source. ` +
          `Not marked. The paginated read is dropping rows: e.g. ${stillPresent.slice(0, 5).join(", ")}`
      );
    }
    console.log(`  ${absent.length} confirmed deleted at source, ${stillPresent.length} still present`);
  }

  if (tombstoneSkipped) console.log(`\nSource-deletion check skipped: ${tombstoneSkipped}`);
  if (revivedIds.length) {
    console.log(`${revivedIds.length} previously-deleted record(s) are back at source and will be un-marked`);
  }

  if (dryRun) {
    const { writeFileSync } = await import("node:fs");
    writeFileSync(REVIEW_FILE, JSON.stringify(needsReview, null, 2));
    console.log(`--dry-run: no writes made. Review queue written to sync-lark-review.json (${needsReview.length} rows)`);
    console.log("Sample new clients:", [...newClients.values()].slice(0, 5));
    console.log("Sample service_lines:", lineRows.slice(0, 3));
    console.log(
      `--dry-run: would mark ${toTombstone.length} service_lines deleted at source and un-mark ${revivedIds.length}`
    );
    return;
  }

  const INSERT_CHUNK = 500;

  const tempClientIdToReal = new Map();
  const pendingClients = [...newClients.values()];
  for (let i = 0; i < pendingClients.length; i += INSERT_CHUNK) {
    const chunk = pendingClients.slice(i, i + INSERT_CHUNK);
    const { data, error } = await supabase.from("clients").insert(chunk.map(({ tempId, ...c }) => c)).select("id");
    if (error) throw new Error(`inserting clients chunk ${i}: ${error.message}`);
    chunk.forEach((pending, idx) => tempClientIdToReal.set(pending.tempId, data[idx].id));
  }
  const resolveClientId = (id) => (typeof id === "string" && id.startsWith("newl:") ? tempClientIdToReal.get(id) : id);

  const tempWebsiteIdToReal = new Map();
  const pendingWebsites = [...newWebsites.values()];
  for (let i = 0; i < pendingWebsites.length; i += INSERT_CHUNK) {
    const chunk = pendingWebsites.slice(i, i + INSERT_CHUNK);
    const toInsert = chunk.map(({ tempId, tempClientId, ...w }) => ({ ...w, client_id: resolveClientId(tempClientId) }));
    const { data, error } = await supabase.from("websites").insert(toInsert).select("id");
    if (error) throw new Error(`inserting websites chunk ${i}: ${error.message}`);
    chunk.forEach((pending, idx) => tempWebsiteIdToReal.set(pending.tempId, data[idx].id));
  }
  const resolveWebsiteId = (id) => (typeof id === "string" && id.startsWith("neww:") ? tempWebsiteIdToReal.get(id) : id);

  // Contacts have no unique constraint to upsert against (same situation as
  // the Laravel sync's contacts step) — read what already exists and dedupe
  // on (client_id, identity), where identity falls back through
  // email -> name -> phone since a Lark POC frequently has no email at all.
  const existingContacts = await fetchAll(supabase, "contacts", "client_id, email, full_name, phone");
  const existingContactKeys = new Set(
    existingContacts.map((c) => `${c.client_id}:${(c.email || c.full_name || c.phone || "").toLowerCase()}`)
  );
  // R24 — fetched ONCE per run, not per candidate: both syncs consider
  // thousands of people and this table holds a handful of rows. The JS
  // matcher is a twin of SQL is_subject_suppressed() (0169) and
  // evals/suppression.mjs proves the two agree — the same arrangement
  // canonical_domain has, and for a worse failure: drift here silently
  // re-creates someone who asked to be erased.
  const suppressions = await loadSuppressions(supabase);
  let suppressedContacts = 0;

  const contactsToInsert = [];
  for (const [tempOrRealClientId, bucket] of clientContacts) {
    const clientId = resolveClientId(tempOrRealClientId);
    if (!clientId) continue;
    // `bucket` is a Map of identity -> contact, because a client has MANY
    // contacts. It was a single object until 2026-08-16, which is what lost
    // one of the two addresses on 682 clients.
    for (const contact of bucket.values()) {
      const identity = (contact.email || contact.full_name || contact.phone || "").toLowerCase();
      if (!identity) continue;
      const key = `${clientId}:${identity}`;
      if (existingContactKeys.has(key)) continue;
      // R24 — this person asked not to be held (0169). Checked BEFORE the
      // insert, not cleaned up after, because deleting the row is undone by
      // this very loop on the next run (rule S6). Lark is the path where a
      // POC can have a name and phone and no email at all, which is why the
      // suppression list carries that key shape too.
      if (isSuppressed(suppressions, contact)) { suppressedContacts++; continue; }
      // Guard against the same new contact being queued twice in one run —
      // `existingContactKeys` only knows what was in the database when this
      // step started.
      existingContactKeys.add(key);
      // role and is_primary now come FROM the contact: only the first address
      // on a row is the primary one, and hardcoding them here would have
      // marked every colleague as the primary contact.
      contactsToInsert.push({ client_id: clientId, ...contact });
    }
  }
  for (let i = 0; i < contactsToInsert.length; i += INSERT_CHUNK) {
    const { error } = await supabase.from("contacts").insert(contactsToInsert.slice(i, i + INSERT_CHUNK));
    if (error) throw new Error(`inserting contacts chunk ${i}: ${error.message}`);
  }

  let upserted = 0;
  for (let i = 0; i < lineRows.length; i += INSERT_CHUNK) {
    const chunk = lineRows.slice(i, i + INSERT_CHUNK).map(({ _tempClientId, _tempWebsiteId, ...line }) => ({
      ...line,
      client_id: resolveClientId(_tempClientId),
      website_id: resolveWebsiteId(_tempWebsiteId),
    }));
    const { error } = await supabase.from("service_lines").upsert(chunk, { onConflict: "lark_record_id" });
    if (error) throw new Error(`upserting service_lines chunk ${i}: ${error.message}`);
    upserted += chunk.length;
    console.log(`  upserted ${upserted}/${lineRows.length}`);
  }

  // NOT A DELETE. CP0 in docs/SYNC_RUNBOOK.md — history is never collapsed —
  // and a line Verz invoiced against is history whatever Lark says today. The
  // row keeps every value it had, its client link and its place in the
  // renewal chain; it stops counting as a live renewal. `source_deleted_at`
  // rather than 0062's `deleted_at`/`deleted_by`, because nobody here did
  // this: see the header of migration 0067 for that distinction.
  //
  // Chunked at 200, not INSERT_CHUNK's 500. This filter travels in the query
  // string of a PATCH, and 500 record ids is roughly 6KB of URL — past the
  // 8KB header buffer proxies commonly default to, and a truncated filter on
  // an UPDATE is not a failure mode worth risking.
  const TOMBSTONE_CHUNK = 200;
  let tombstoned = 0;
  for (let i = 0; i < toTombstone.length; i += TOMBSTONE_CHUNK) {
    const chunk = toTombstone.slice(i, i + TOMBSTONE_CHUNK);
    const { error } = await supabase
      .from("service_lines")
      .update({ source_deleted_at: runStartedAt })
      .in("lark_record_id", chunk);
    if (error) throw new Error(`marking service_lines deleted at source, chunk ${i}: ${error.message}`);
    tombstoned += chunk.length;
    console.log(`  marked deleted at source ${tombstoned}/${toTombstone.length}`);
  }

  const { writeFileSync } = await import("node:fs");
  writeFileSync(REVIEW_FILE, JSON.stringify(needsReview, null, 2));

  console.log("\nDone.");
  console.log(`  clients created: ${newClients.size}`);
  console.log(`  websites created: ${newWebsites.size}`);
  console.log(`  contacts created: ${contactsToInsert.length}`);
  console.log(`  contacts suppressed (R24): ${suppressedContacts}${suppressions.length ? "" : "  (no active suppressions on file)"}`);
  console.log(`  service_lines upserted: ${upserted}`);
  console.log(`  service_lines marked deleted at source: ${tombstoned}`);
  console.log(`  service_lines un-marked (back at source): ${revivedIds.length}`);
  console.log(`  rows flagged for review: ${needsReview.length} (see sync-lark-review.json)`);
  console.log(`  line type distribution:`, lineTypeCounts);

  await writeAuditLog(supabase, {
    actorType: "system",
    actorId: "sync-lark.mjs",
    entityTable: "clients,websites,contacts,service_lines",
    action: "update",
    metadata: {
      clientsCreated: newClients.size,
      websitesCreated: newWebsites.size,
      contactsCreated: contactsToInsert.length,
      contactsSuppressed: suppressedContacts,
      serviceLinesUpserted: upserted,
      // Recorded alongside the upsert count on purpose. The cliff that
      // exposed this bug was only visible because serviceLinesUpserted was
      // in every run's metadata — 19 runs at 6,211, then 5,211 — so the
      // number that explains such a drop belongs in the same place.
      serviceLinesSourceDeleted: tombstoned,
      serviceLinesRevived: revivedIds.length,
      ...(tombstoneSkipped ? { sourceDeletionCheckSkipped: tombstoneSkipped } : {}),
      flaggedForReview: needsReview.length,
      lineTypeCounts,
    },
  });

  console.log("\nPost-sync integrity checks:");
  const verdict = await verifySync(supabase);
  console.log(`\n  ${verdict.passed} passed, ${verdict.failed} failed.`);
  if (verdict.failed > 0) {
    console.error("\n  WARNING: the sync completed but data integrity checks FAILED.");
    console.error("  See scripts/sync-verify.mjs for what each check means and why it exists.");
    process.exitCode = 1;
  }

  await recordRun("lark", {
    status: statusFromVerdict(verdict),
    summary: `${upserted} service lines upserted, ${tombstoned} marked deleted at source, ${revivedIds.length} revived, ${newClients.size} new clients, ${newWebsites.size} new websites, ${needsReview.length} flagged for review`,
  });
}

main()
  // The lock is released on BOTH paths, and the lease in 0196 is only the
  // backstop for a process that dies without reaching either.
  .finally(() => releaseSyncSlot("lark"))
  .catch(async (err) => {
  console.error("SYNC FAILED:", err);
  // Record the failure, or a sync broken for a week looks identical to one
  // that simply ran a week ago.
  await recordRun("lark", { status: "failed", summary: String(err?.message ?? err) });
  process.exit(1);
});
