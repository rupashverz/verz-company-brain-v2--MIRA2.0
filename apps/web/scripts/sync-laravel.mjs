#!/usr/bin/env node
/**
 * Laravel -> Company Brain, read-only sync.
 *
 * Connects directly to Laravel's MySQL with a SELECT-only user (see
 * LARAVEL_DB_* in .env.local) and syncs `maintenances` into the Brain's
 * clients/websites/contacts/maintenance_plans tables. Laravel is never
 * written to. Re-running this is safe — every write is either an upsert on
 * a real unique key (maintenance_plans.laravel_maintenance_id) or a
 * read-before-write check against Supabase's current state (clients,
 * websites, contacts), so a second run finds what the first run created
 * instead of duplicating it.
 *
 * Laravel has no clients/websites tables — client and website identity is
 * denormalized onto every maintenances row and has to be resolved here.
 * Per docs/DATA_SOURCES.md ("Client identity resolution"), the match order
 * is: website primary_url first (client_name/client_email are frequently
 * NULL on real rows; project_url is populated almost everywhere), then
 * client_name as a fallback. A row that matches MORE THAN ONE existing
 * client by name is never auto-merged — it's written with client_id/
 * website_id left null and reported, for a human to resolve by hand.
 *
 * Usage: node scripts/sync-laravel.mjs [--dry-run] [--limit N]
 */

import { readFileSync, writeFileSync } from "node:fs";
import mysql from "mysql2/promise";
import { createClient } from "@supabase/supabase-js";
import { writeAuditLog } from "./audit-log.mjs";
import { verifySync } from "./sync-verify.mjs";
import { planDeletionReconcile } from "./reconcile-deletions.mjs";
import { loadSuppressions, isSuppressed } from "./suppression.mjs";
import { isVerzOwnDomain } from "./verz-domains.mjs";
import { recordRun, claimSyncOrExit, releaseSyncSlot, statusFromVerdict } from "./record-run.mjs";
import { canonicalDomain } from "./canonical-domain.mjs";
import { fetchAllOrdered } from "./paginate.mjs";

// Written next to the app, not to process.cwd() — these files were
// previously created wherever the script happened to be launched from, so
// running from the repo root produced an untracked copy outside the
// .gitignore rule that only covered apps/web/.
const REVIEW_FILE = new URL("../sync-review.json", import.meta.url);


function loadEnvLocal() {
  const envPath = new URL("../.env.local", import.meta.url);
  const env = {};
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m) env[m[1]] = m[2].trim();
  }
  return env;
}

// Deliberately the shared helper, not a local normalizer. It is the exact
// twin of the websites.domain generated column, so a key computed here
// always matches what Postgres stored. A previous local version built on
// new URL() disagreed with the database on Laravel's malformed project_url
// values (multiple urls in one field, free text like "Mobile App") and a
// supposedly no-op re-run created 6 clients and 16 websites as a result.
const normalizeUrl = canonicalDomain;

/**
 * A Laravel DATE/TIMESTAMP as the calendar date it actually is.
 *
 * With `dateStrings: true` the driver hands back "2016-02-20 00:00:00", so
 * the first ten characters are the answer. Guarded against a Date sneaking
 * through (a future driver option change) by reading LOCAL components, not
 * UTC ones — the whole off-by-one bug came from UTC conversion.
 */
function laravelDate(v) {
  if (!v) return null;
  if (v instanceof Date) {
    const y = v.getFullYear();
    const m = String(v.getMonth() + 1).padStart(2, "0");
    const d = String(v.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  return String(v).slice(0, 10);
}

/** Split into batches — PostgREST has a URL length limit, so an .in() over
 *  thousands of ids has to go in pieces. */
function chunkArray(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function normalizeName(raw) {
  if (!raw) return null;
  const s = String(raw).trim().replace(/\s+/g, " ");
  return s || null;
}

/**
 * PostgREST caps a plain `.select()` at 1000 rows by default — hit this the
 * hard way on the first real run: with >1000 clients already synced, the
 * "what already exists" read silently truncated, so the resolver couldn't
 * find ~961 of them and duplicated them instead. Paginate explicitly rather
 * than trust an unbounded `.select()` to return everything, here and
 * anywhere else this script reads a table that could grow past 1000 rows.
 */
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
  if (!dryRun) await claimSyncOrExit("laravel");
  const limitArg = args.find((a) => a.startsWith("--limit"));
  const limit = limitArg ? Number(limitArg.split("=")[1] ?? args[args.indexOf(limitArg) + 1]) : null;

  const env = loadEnvLocal();

  const laravel = await mysql.createConnection({
    host: env.LARAVEL_DB_HOST,
    port: Number(env.LARAVEL_DB_PORT),
    user: env.LARAVEL_DB_USER,
    password: env.LARAVEL_DB_PASSWORD,
    database: env.LARAVEL_DB_NAME,
    connectTimeout: 15000,
    // DATE/TIMESTAMP columns come back as plain strings, not JS Dates.
    //
    // This is the fix for an off-by-one-day error on EVERY date in the
    // system, found by reconcile-laravel.mjs comparing both databases
    // directly: 4,464 start_dates and 4,450 end_dates were each one day
    // earlier in Supabase than in Laravel. mysql2 builds a JS Date in the
    // machine's local timezone (Singapore, UTC+8), so 2016-02-20 00:00 SGT
    // became 2016-02-19T16:00Z, and writing that into a `date` column
    // truncated it to 2016-02-19. Every maintenance start and expiry date
    // was a day early — which for expiry dates is not cosmetic.
    dateStrings: true,
  });

  const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
  });

  console.log("Reading maintenance_types lookup...");
  const [typeRows] = await laravel.query("SELECT id, title, color, view_order FROM maintenance_types");
  const typeById = new Map(typeRows.map((t) => [t.id, t.title]));

  console.log("Reading maintenances...");
  const [rows] = await laravel.query(
    `SELECT * FROM maintenances ORDER BY id${limit ? ` LIMIT ${limit}` : ""}`
  );
  console.log(`  ${rows.length} rows`);
  await laravel.end();

  console.log("Reading current Supabase clients/websites...");
  const existingClients = await fetchAll(supabase, "clients", "id, name");
  // Read the generated `domain` column (migration 0009), not just
  // primary_url. This script's own normalizeUrl() deliberately does NOT
  // strip markdown link syntax — Laravel's MySQL values never contain any —
  // but websites CREATED BY THE LARK SYNC can, because Lark's ndjson export
  // emits "[www.x.com](http://www.x.com)". Normalizing those with this
  // file's normalizeUrl produced a garbage key that could never match, so
  // Laravel rows silently failed to find a Lark-created website for the
  // same real domain and created a duplicate client instead. Matching on
  // the database's own canonical column removes that whole class of
  // cross-source mismatch.
  const existingWebsites = await fetchAll(supabase, "websites", "id, client_id, primary_url, domain");
  console.log(`  ${existingClients.length} existing clients, ${existingWebsites.length} existing websites`);

  // In-memory indexes, seeded from Supabase's current state and updated as
  // this run resolves new clients/websites, so duplicates never form within
  // a run and a second run finds what this one created.
  const websiteByUrl = new Map();
  for (const w of existingWebsites ?? []) {
    const key = w.domain || normalizeUrl(w.primary_url);
    if (key) websiteByUrl.set(key, w);
  }
  const clientsByName = new Map();
  for (const c of existingClients ?? []) {
    const key = normalizeName(c.name)?.toLowerCase();
    if (!key) continue;
    if (!clientsByName.has(key)) clientsByName.set(key, []);
    clientsByName.get(key).push(c);
  }

  // Former names of clients that have been merged away (migration 0014).
  // Laravel's maintenances rows still carry the OLD client_name text, so
  // without this a merged-away name whose project_url doesn't resolve to a
  // website falls through to "unseen name" and gets recreated as a fresh
  // duplicate — undoing the merge on every single run. Confirmed for real:
  // "Agnes" came straight back on the first sync after being merged into
  // "Hong Seh Marine Pte Ltd".
  const aliasRows = await fetchAll(supabase, "client_aliases", "alias, client_id", { orderBy: "alias" });
  const clientIdByAlias = new Map(aliasRows.map((a) => [a.alias, a.client_id]));
  console.log(`  ${clientIdByAlias.size} client aliases loaded`);

  const newClients = new Map(); // key: normalized name -> pending client object
  const newWebsites = new Map(); // key: normalized url -> pending website object
  const clientEmailByClientKey = new Map(); // first non-null email seen per resolved client

  const planRows = [];
  const needsReview = [];

  for (const row of rows) {
    const urlKey = normalizeUrl(row.project_url);

    // A CLIENT IS A COMPANY, NOT A CONTACT PERSON.
    //
    // Laravel's `client_name` is very often a contact's first name —
    // "Michelle", "David", "Alvin" — while `project_name` holds the actual
    // company ("Sands Global", "Welcia Singapore", "Acez Sensing Pte Ltd").
    // Rupash confirmed this from the maintenance portal on 2026-08-15:
    // one screen showed six different companies all filed under the single
    // client name "Michelle".
    //
    // Resolving identity on client_name therefore fuses unrelated companies
    // into one record, because every row sharing a first name matches the
    // same client. Measured on live data before this fix: 425 client rows
    // had swallowed 1,295 distinct companies between them, the worst single
    // record holding 22. That is the same root cause as the earlier
    // "Ace"/"Vic" problem, just at scale.
    //
    // So the company name is the identity key, and the person becomes a
    // CONTACT on that client (captured below via clientEmailByClientKey).
    // client_name is only used as a last resort, when there is no company
    // name and no url to go on at all.
    const companyName = normalizeName(row.project_name);
    const personName = normalizeName(row.client_name);
    const nameKey = (companyName ?? personName)?.toLowerCase() ?? null;
    const identityIsCompany = Boolean(companyName);

    let clientId = null;
    let websiteId = null;
    let resolvedVia = null;

    // 1. Match by website URL first — the more reliably populated signal.
    if (urlKey) {
      const existing = websiteByUrl.get(urlKey) ?? newWebsites.get(urlKey);
      if (existing) {
        websiteId = existing.id ?? existing.tempId;
        clientId = existing.client_id ?? existing.tempClientId;
        resolvedVia = "url";
      }
    }

    // 2. Fall back to client name — only if unambiguous. `candidates` is
    // pre-existing Supabase clients only (clientsByName is never mutated
    // after the initial seed); `newClients` is this run's own creations.
    // Checking both without double-counting is what lets a client created
    // earlier in this same run be found and reused on a later row instead
    // of being flagged as a false "ambiguous" match against itself.
    // A recorded alias is a decision a human already made and verified, so
    // it outranks the name-similarity fallback below.
    if (!clientId && nameKey && clientIdByAlias.has(nameKey)) {
      clientId = clientIdByAlias.get(nameKey);
      resolvedVia = "alias";
    }

    let ambiguousName = false;
    if (!clientId && nameKey) {
      const candidates = clientsByName.get(nameKey) ?? [];
      const pendingMatch = newClients.get(nameKey);
      const totalCandidates = candidates.length + (pendingMatch ? 1 : 0);
      if (totalCandidates === 1 && identityIsCompany) {
        // Only match on a COMPANY name. Matching on a person's name is what
        // built the 425 bundle records — two rows sharing the contact
        // "Michelle" are not the same client, they are two companies that
        // happen to share an account manager or a contact person.
        const match = pendingMatch ?? candidates[0];
        clientId = match.id ?? match.tempId;
        resolvedVia = "name";
      } else if (totalCandidates > 1) {
        ambiguousName = true;
        needsReview.push({
          maintenance_id: row.id,
          reason: "ambiguous company-name match",
          company_name: row.project_name,
          client_name: row.client_name,
          project_url: row.project_url,
          candidate_count: totalCandidates,
        });
      } else if (totalCandidates === 1 && !identityIsCompany) {
        // A person-name-only row that matches an existing client. Refuse to
        // attach it — that is exactly how unrelated companies got fused —
        // and report it instead.
        ambiguousName = true;
        needsReview.push({
          maintenance_id: row.id,
          reason: "row has no company name (project_name empty); refusing to attach it to a client by contact name alone",
          client_name: row.client_name,
          project_url: row.project_url,
        });
      }
    }

    // 3. Genuinely new client — create it (not ambiguous, just unseen).
    // `ambiguousName` is what makes that parenthetical true. Without it,
    // step 2 would flag the row for review and then fall straight into this
    // block and create yet another client under the same contested name —
    // which makes the name MORE ambiguous on the next run, so the same rows
    // create another client again, compounding every time the sync runs.
    // The documented contract (see this file's header) is that an ambiguous
    // name is left unlinked for a human, not silently resolved by inventing
    // a new client.
    if (!clientId && !ambiguousName && (nameKey || urlKey)) {
      const key = nameKey ?? urlKey;
      let pending = newClients.get(key);
      if (!pending) {
        pending = {
          tempId: `new:${newClients.size}`,
          // COMPANY first, person only as a last resort — the reverse of
          // what this used to do. Naming a client after the contact is
          // what produced records like "Michelle" holding 15 unrelated
          // companies. The person is still captured, as a contact.
          name: companyName || personName || `Unknown (${row.project_url || "no url"})`,
          status: "active",
        };
        newClients.set(key, pending);
      }
      clientId = pending.tempId;
      resolvedVia = resolvedVia ?? "new";
    }

    if (!clientId) {
      needsReview.push({
        maintenance_id: row.id,
        reason: "no client_name and no usable project_url",
        client_name: row.client_name,
        project_url: row.project_url,
      });
    }

    // Website: create one under the resolved client if the URL is new.
    if (urlKey && !websiteId) {
      let pending = newWebsites.get(urlKey);
      if (!pending) {
        pending = {
          tempId: `neww:${newWebsites.size}`,
          tempClientId: clientId,
          name: row.project_name?.trim() || row.project_url,
          primary_url: row.project_url,
          status: "live",
        };
        newWebsites.set(urlKey, pending);
      }
      websiteId = pending.tempId;
    }

    // EVERY distinct person, keyed on EMAIL — not the first one seen, and
    // never keyed on name.
    //
    // This used to store one contact per client, "the first non-null email
    // seen", which silently discarded everyone after them. Laravel's rows
    // with client_name = 'Michelle' carry TEN different email addresses at
    // nine different companies (michelle.low@acez.com.sg,
    // michelle@sandsglobal.com.sg, michelle_centeno@welcia.com.sg, …) —
    // different women who happen to share a first name. 294 client names
    // across the table cover more than one email. Keeping only the first
    // meant nine of those ten people were never recorded at all.
    //
    // The email is the identity. A name is not: it collides constantly, and
    // one row here even has a contact called "Michelle" whose address is
    // pohcp@seiko-mfg.sg.
    const contactEmail = row.client_email?.trim().toLowerCase() || null;
    const contactPhone = row.client_mobile?.trim() || null;
    if (clientId && (contactEmail || contactPhone)) {
      const identity = `${clientId}|${contactEmail ?? `phone:${contactPhone}`}`;
      if (!clientEmailByClientKey.has(identity)) {
        clientEmailByClientKey.set(identity, {
          clientId,
          full_name: row.client_name?.trim() || contactEmail?.split("@")[0] || contactPhone,
          email: contactEmail,
          phone: contactPhone,
        });
      }
    }

    planRows.push({
      laravel_maintenance_id: row.id,
      // The contact travels WITH the maintenance row, preserving which
      // person belongs to which company and contract period. Without this
      // the association is lost the moment two people share a first name,
      // and any later split of a bundled client would copy every contact
      // onto every company.
      contact_name: row.client_name?.trim() || null,
      contact_email: contactEmail,
      contact_phone: contactPhone,
      _tempClientId: clientId,
      _tempWebsiteId: websiteId,
      laravel_type_id: row.type ?? null,
      plan_type: typeById.get(row.type) ?? (row.type != null ? `Unknown type ${row.type}` : null),
      project_name: row.project_name,
      project_url: row.project_url,
      // Take the calendar date Laravel stores, verbatim. Never route a
      // date through a Date object and .toISOString() — that reinterprets
      // a plain calendar date as a local-midnight instant and shifts it.
      start_date: laravelDate(row.start_date),
      end_date: laravelDate(row.end_date),
      man_hours: row.man_hours,
      total_man_hours: row.total_man_hours,
      used_man_hours: row.used_man_hours,
      bal_man_hours: row.bal_man_hours,
      sales_id: row.sales_id,
      pm_id: row.pm_id,
      pm_name: row.pm_name,
      project_manager_raw: row.project_manager ?? null,
      // All four are `not null` on maintenance_plans (confirmed against the
      // live schema after the first run failed on this) — Laravel's source
      // columns can be NULL, so a missing value defaults to false (alerts
      // off) rather than being passed through as null.
      alert_30_days_before: Boolean(row.before_expiry),
      alert_on_expiry_date: Boolean(row.date_of_expiry),
      client_email_alerts_enabled: Boolean(row.clinet_email_toggle),
      custom_expiry: Boolean(row.custom_expiry),
      hosting_type_raw: row.type_of_hosting,
      project_type_raw: row.type_of_projects,
      contract_value: row.contract_value,
      maintenance_value: row.maintenance_value,
      renewal_rate: row.renewal_rate,
      renewal_rate_amount: row.renewal_rate_amount,
      cr_addon: row.cr_addon,
      login_details: row.login_details,
      programmer_detail: row.programmer_detail,
      maintenance_history: row.maintenance_history,
      remarks: row.remarks,
      status_raw: row.status,
    });
  }

  console.log(`Resolved: ${newClients.size} new clients, ${newWebsites.size} new websites, ${needsReview.length} rows flagged for review`);

  if (dryRun) {
    console.log("--dry-run: no writes made. Sample of what would happen:");
    console.log("New clients (first 5):", [...newClients.values()].slice(0, 5));
    console.log("Review queue (first 10):", needsReview.slice(0, 10));
    writeFileSync(REVIEW_FILE, JSON.stringify(needsReview, null, 2));
    console.log(`Full review list written to sync-review.json (${needsReview.length} rows)`);
    return;
  }

  // maintenance_types: the local mirror table (0007) that
  // maintenance_plans.laravel_type_id will get an FK against (0008), so
  // Rupash's "rename-safe ID reference" request actually has something real
  // to reference — upsert on the real primary key, always safe to re-run.
  const { error: typesError } = await supabase.from("maintenance_types").upsert(
    typeRows.map((t) => ({ id: t.id, title: t.title, color: t.color ?? null, view_order: t.view_order ?? null, synced_at: new Date().toISOString() })),
    { onConflict: "id" }
  );
  if (typesError) throw new Error(`upserting maintenance_types: ${typesError.message}`);
  console.log(`  maintenance_types: ${typeRows.length} synced`);

  // Insert new clients, then new websites (which reference client ids), in
  // chunks — both because a single .insert(array).select() return is
  // subject to the same 1000-row PostgREST cap as the read above, and
  // because correlating by array index within one chunk (Postgres preserves
  // VALUES-list order in a simple RETURNING) is more reliable than
  // re-matching by name, which can collide when two different new clients
  // share a name (not rare given the "Unknown (...)" fallback).
  const INSERT_CHUNK = 500;

  const tempClientIdToReal = new Map();
  const pendingClients = [...newClients.values()];
  for (let i = 0; i < pendingClients.length; i += INSERT_CHUNK) {
    const chunk = pendingClients.slice(i, i + INSERT_CHUNK);
    const { data, error } = await supabase
      .from("clients")
      .insert(chunk.map(({ tempId, ...c }) => c))
      .select("id");
    if (error) throw new Error(`inserting clients chunk ${i}: ${error.message}`);
    chunk.forEach((pending, idx) => tempClientIdToReal.set(pending.tempId, data[idx].id));
  }

  const resolveClientId = (id) => (typeof id === "string" && id.startsWith("new:") ? tempClientIdToReal.get(id) : id);

  const tempWebsiteIdToReal = new Map();
  const pendingWebsites = [...newWebsites.values()];
  for (let i = 0; i < pendingWebsites.length; i += INSERT_CHUNK) {
    const chunk = pendingWebsites.slice(i, i + INSERT_CHUNK);
    const toInsert = chunk.map(({ tempId, tempClientId, ...w }) => ({
      ...w,
      client_id: resolveClientId(tempClientId),
    }));
    const { data, error } = await supabase.from("websites").insert(toInsert).select("id");
    if (error) throw new Error(`inserting websites chunk ${i}: ${error.message}`);
    chunk.forEach((pending, idx) => tempWebsiteIdToReal.set(pending.tempId, data[idx].id));
  }

  const resolveWebsiteId = (id) => (typeof id === "string" && id.startsWith("neww:") ? tempWebsiteIdToReal.get(id) : id);

  // Contacts: one per resolved client with a known email, deduped above.
  // contacts has no unique constraint to upsert against (unlike
  // maintenance_plans), so — same lesson as clients/websites — a re-run has
  // to check what already exists itself, not assume a second run is a
  // no-op by default. Confirmed this the hard way too: doubled to 3627
  // rows after one extra run before this check was added.
  const existingContacts = await fetchAll(supabase, "contacts", "client_id, email, phone");
  const existingContactKeys = new Set(
    existingContacts
      .map((c) => {
        const identity = c.email ? c.email.toLowerCase() : c.phone ? `phone:${c.phone}` : null;
        return identity ? `${c.client_id}:${identity}` : null;
      })
      .filter(Boolean)
  );

  // Deduplicated on EMAIL (phone as the fallback when there is no email),
  // never on name — see the per-row comment above for why: one first name
  // routinely covers a dozen different people at a dozen companies.
  // R24 — fetched ONCE per run, not per candidate: both syncs consider
  // thousands of people and this table holds a handful of rows. The JS
  // matcher is a twin of SQL is_subject_suppressed() (0169) and
  // evals/suppression.mjs proves the two agree — the same arrangement
  // canonical_domain has, and for a worse failure: drift here silently
  // re-creates someone who asked to be erased.
  const suppressions = await loadSuppressions(supabase);
  let suppressedContacts = 0;

  const contactsToInsert = [];
  for (const entry of clientEmailByClientKey.values()) {
    const clientId = resolveClientId(entry.clientId);
    if (!clientId) continue;
    const identity = entry.email ?? `phone:${entry.phone}`;
    if (!identity) continue;
    const key = `${clientId}:${identity}`;
    if (existingContactKeys.has(key)) continue;
    // R24 — this person asked not to be held (0169). Checked BEFORE the
    // insert: Laravel keys on email with phone as the fallback, and a deleted
    // row has no key, so without this it is reinserted verbatim every night.
    if (isSuppressed(suppressions, entry)) { suppressedContacts++; continue; }
    existingContactKeys.add(key); // guard against a repeat within this run too
    /**
     * A VERZ EMPLOYEE IS NOT THE CLIENT'S PRIMARY CONTACT.
     *
     * Laravel's `client_email` sometimes holds the sales rep rather than the
     * client — hou@verzdesign.com was on six unrelated clients, henry@ on four,
     * and 16 of the 21 were written here as `is_primary: true`. So "who do I
     * email about Yeo Law's site" answered with Verz's own salesman.
     *
     * Still recorded, not dropped: knowing Hou Feng handles the account is real
     * information, and Laravel says so. It just lands as `verz_team` rather
     * than as the person to contact AT the client.
     *
     * `contacts.is_verz_staff` (0074) is a GENERATED column, so the flag itself
     * does not depend on this check — that is the point of putting it in the
     * database. This sets role/is_primary correctly at the source anyway, so
     * anything reading the table directly sees the truth without having to
     * know about the generated column.
     */
    const isVerzStaff = isVerzOwnDomain(String(entry.email ?? "").split("@")[1]);
    contactsToInsert.push({
      client_id: clientId,
      full_name: entry.full_name,
      email: entry.email,
      phone: entry.phone,
      role: isVerzStaff ? "verz_team" : "primary",
      is_primary: !isVerzStaff,
    });
  }
  for (let i = 0; i < contactsToInsert.length; i += INSERT_CHUNK) {
    const { error } = await supabase.from("contacts").insert(contactsToInsert.slice(i, i + INSERT_CHUNK));
    if (error) throw new Error(`inserting contacts chunk ${i}: ${error.message}`);
  }

  // maintenance_plans, chunked, upserted on the real unique key.
  const CHUNK = 500;
  let upserted = 0;
  for (let i = 0; i < planRows.length; i += CHUNK) {
    const chunk = planRows.slice(i, i + CHUNK).map(({ _tempClientId, _tempWebsiteId, ...plan }) => ({
      ...plan,
      client_id: resolveClientId(_tempClientId),
      website_id: resolveWebsiteId(_tempWebsiteId),
    }));
    const { error } = await supabase.from("maintenance_plans").upsert(chunk, { onConflict: "laravel_maintenance_id" });
    if (error) throw new Error(`upserting maintenance_plans chunk ${i}: ${error.message}`);
    upserted += chunk.length;
    console.log(`  upserted ${upserted}/${planRows.length}`);
  }

  /**
   * A CONTRACT DELETED IN THE PORTAL STOPS BEING A LIVE CONTRACT (0073, rule S7).
   *
   * This sync was upsert-only, so it could write every row it fetched and had no
   * way to represent one that had gone. A maintenance record deleted in Laravel
   * kept its end_date here forever and stayed indistinguishable from a live one
   * — and since `maintenance_plans` is what makes a client read as MAINTAINED,
   * that client stayed green-badged and sorted to the top of "live work first".
   * Same hole 0067 closed for the Lark Base, on the table where it matters more.
   *
   * Absence is trustworthy HERE in a way it was not for Lark: this is one
   * statement (`SELECT * FROM maintenances ORDER BY id`), not a paginated walk,
   * so the returned set IS the table. What has to be guarded is the fetch being
   * partial — which is exactly what `--limit` produces, and what a half-failed
   * query looks like. `planDeletionReconcile` refuses unless the caller states
   * the fetch was complete, and refuses again on an empty source or a drop above
   * 10% without `--allow-mass-delete`.
   *
   * The decision lives in `reconcile-deletions.mjs` rather than inline because
   * THIS SCRIPT CANNOT RUN ON A LAPTOP — the Laravel host IP-whitelists — so
   * anything written here ships unexecuted. `npm run eval:deletions` exercises
   * the rule, including the number-vs-string id case that would otherwise
   * tombstone all 4,538 contracts at once.
   */
  const fetchWasComplete = !limit;
  let deletionSummary = { marked: 0, unmarked: 0, skipped: "not attempted" };
  if (!fetchWasComplete) {
    console.log("\n--limit run: deletion reconciliation SKIPPED (a partial fetch cannot prove absence).");
    deletionSummary.skipped = "--limit run";
  } else {
    const existingPlans = await fetchAll(supabase, "maintenance_plans", "id, laravel_maintenance_id, source_deleted_at");
    try {
      const plan = planDeletionReconcile({
        sourceIds: rows.map((r) => r.id),
        localRows: existingPlans.map((p) => ({
          id: p.id,
          source_id: p.laravel_maintenance_id,
          source_deleted_at: p.source_deleted_at,
        })),
        fetchWasComplete: true,
        allowMassDelete: process.argv.includes("--allow-mass-delete"),
      });

      const stamp = new Date().toISOString();
      for (const chunk of chunkArray(plan.toMark, 200)) {
        const { error } = await supabase
          .from("maintenance_plans")
          .update({ source_deleted_at: stamp })
          .in("id", chunk.map((r) => r.id));
        if (error) throw new Error(`marking deleted: ${error.message}`);
      }
      // Revival matters as much as marking: a record restored in the portal must
      // lose its tombstone or it stays invisible to every renewal view while
      // being perfectly live at source.
      for (const chunk of chunkArray(plan.toUnmark, 200)) {
        const { error } = await supabase
          .from("maintenance_plans")
          .update({ source_deleted_at: null })
          .in("id", chunk.map((r) => r.id));
        if (error) throw new Error(`clearing deletion mark: ${error.message}`);
      }
      deletionSummary = { marked: plan.toMark.length, unmarked: plan.toUnmark.length, skipped: null };
      console.log(
        `\n  deleted at source: marked ${plan.toMark.length}, un-marked ${plan.toUnmark.length} ` +
          `(${plan.skippedNoSourceId} rows have no laravel id and were skipped)`
      );
    } catch (err) {
      // A refusal is a finding, not a crash: the upserts above are already
      // committed and correct, and stopping the whole sync over an unsafe
      // deletion pass would throw away good work to avoid a bad optional step.
      console.error(`\n  DELETION RECONCILIATION REFUSED: ${err.message}`);
      deletionSummary.skipped = err.message;
    }
  }

  writeFileSync(REVIEW_FILE, JSON.stringify(needsReview, null, 2));

  console.log("\nDone.");
  console.log(`  clients created: ${newClients.size}`);
  console.log(`  websites created: ${newWebsites.size}`);
  console.log(`  contacts created: ${contactsToInsert.length}`);
  console.log(`  contacts suppressed (R24): ${suppressedContacts}${suppressions.length ? "" : "  (no active suppressions on file)"}`);
  console.log(`  maintenance_plans upserted: ${upserted}`);
  console.log(`  rows flagged for review: ${needsReview.length} (see sync-review.json)`);

  await writeAuditLog(supabase, {
    actorType: "system",
    actorId: "sync-laravel.mjs",
    entityTable: "clients,websites,contacts,maintenance_types,maintenance_plans",
    action: "update",
    metadata: {
      clientsCreated: newClients.size,
      websitesCreated: newWebsites.size,
      contactsCreated: contactsToInsert.length,
      contactsSuppressed: suppressedContacts,
      maintenanceTypesSynced: typeRows.length,
      maintenancePlansUpserted: upserted,
      flaggedForReview: needsReview.length,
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

  await recordRun("laravel", {
    status: statusFromVerdict(verdict),
    summary: `${upserted} maintenance plans upserted, ${newClients.size} new clients, ${newWebsites.size} new websites, ${needsReview.length} flagged for review`,
  });
}

main()
  // The lock is released on BOTH paths, and the lease in 0196 is only the
  // backstop for a process that dies without reaching either.
  .finally(() => releaseSyncSlot("laravel"))
  .catch(async (err) => {
  console.error("SYNC FAILED:", err);
  // Record the failure, or a sync broken for a week looks identical to one
  // that simply ran a week ago.
  await recordRun("laravel", { status: "failed", summary: String(err?.message ?? err) });
  process.exit(1);
});
