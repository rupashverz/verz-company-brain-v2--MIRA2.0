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

function loadEnvLocal() {
  const envPath = new URL("../.env.local", import.meta.url);
  const env = {};
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m) env[m[1]] = m[2].trim();
  }
  return env;
}

function normalizeUrl(raw) {
  if (!raw) return null;
  let s = String(raw).trim().toLowerCase();
  if (!s) return null;
  if (!/^https?:\/\//.test(s)) s = "https://" + s;
  try {
    const u = new URL(s);
    return u.hostname.replace(/^www\./, "");
  } catch {
    return s.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/$/, "");
  }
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

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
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
  const existingWebsites = await fetchAll(supabase, "websites", "id, client_id, primary_url");
  console.log(`  ${existingClients.length} existing clients, ${existingWebsites.length} existing websites`);

  // In-memory indexes, seeded from Supabase's current state and updated as
  // this run resolves new clients/websites, so duplicates never form within
  // a run and a second run finds what this one created.
  const websiteByUrl = new Map();
  for (const w of existingWebsites ?? []) {
    const key = normalizeUrl(w.primary_url);
    if (key) websiteByUrl.set(key, w);
  }
  const clientsByName = new Map();
  for (const c of existingClients ?? []) {
    const key = normalizeName(c.name)?.toLowerCase();
    if (!key) continue;
    if (!clientsByName.has(key)) clientsByName.set(key, []);
    clientsByName.get(key).push(c);
  }

  const newClients = new Map(); // key: normalized name -> pending client object
  const newWebsites = new Map(); // key: normalized url -> pending website object
  const clientEmailByClientKey = new Map(); // first non-null email seen per resolved client

  const planRows = [];
  const needsReview = [];

  for (const row of rows) {
    const urlKey = normalizeUrl(row.project_url);
    const nameKey = normalizeName(row.client_name)?.toLowerCase() ?? null;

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
    if (!clientId && nameKey) {
      const candidates = clientsByName.get(nameKey) ?? [];
      const pendingMatch = newClients.get(nameKey);
      const totalCandidates = candidates.length + (pendingMatch ? 1 : 0);
      if (totalCandidates === 1) {
        const match = pendingMatch ?? candidates[0];
        clientId = match.id ?? match.tempId;
        resolvedVia = "name";
      } else if (totalCandidates > 1) {
        needsReview.push({
          maintenance_id: row.id,
          reason: "ambiguous client_name match",
          client_name: row.client_name,
          project_url: row.project_url,
          candidate_count: totalCandidates,
        });
      }
    }

    // 3. Genuinely new client — create it (not ambiguous, just unseen).
    if (!clientId && (nameKey || urlKey)) {
      const key = nameKey ?? urlKey;
      let pending = newClients.get(key);
      if (!pending) {
        pending = {
          tempId: `new:${newClients.size}`,
          name: row.client_name?.trim() || row.project_name?.trim() || `Unknown (${row.project_url || "no url"})`,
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

    if (clientId && row.client_email && !clientEmailByClientKey.has(clientId)) {
      clientEmailByClientKey.set(clientId, {
        full_name: row.client_name?.trim() || null,
        email: row.client_email.trim(),
        phone: row.client_mobile?.trim() || null,
      });
    }

    planRows.push({
      laravel_maintenance_id: row.id,
      _tempClientId: clientId,
      _tempWebsiteId: websiteId,
      laravel_type_id: row.type ?? null,
      plan_type: typeById.get(row.type) ?? (row.type != null ? `Unknown type ${row.type}` : null),
      project_name: row.project_name,
      project_url: row.project_url,
      start_date: row.start_date ? new Date(row.start_date).toISOString() : null,
      end_date: row.end_date ? new Date(row.end_date).toISOString() : null,
      man_hours: row.man_hours,
      total_man_hours: row.total_man_hours,
      used_man_hours: row.used_man_hours,
      bal_man_hours: row.bal_man_hours,
      sales_id: row.sales_id,
      pm_id: row.pm_id,
      pm_name: row.pm_name,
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
    writeFileSync("sync-review.json", JSON.stringify(needsReview, null, 2));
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
  const existingContacts = await fetchAll(supabase, "contacts", "client_id, email");
  const existingContactKeys = new Set(
    existingContacts.filter((c) => c.email).map((c) => `${c.client_id}:${c.email.toLowerCase()}`)
  );

  const contactsToInsert = [];
  for (const [tempOrRealClientId, contact] of clientEmailByClientKey) {
    const clientId = resolveClientId(tempOrRealClientId);
    if (!clientId) continue;
    const key = `${clientId}:${contact.email.toLowerCase()}`;
    if (existingContactKeys.has(key)) continue;
    contactsToInsert.push({ client_id: clientId, ...contact, role: "primary", is_primary: true });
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

  writeFileSync("sync-review.json", JSON.stringify(needsReview, null, 2));

  console.log("\nDone.");
  console.log(`  clients created: ${newClients.size}`);
  console.log(`  websites created: ${newWebsites.size}`);
  console.log(`  contacts created: ${contactsToInsert.length}`);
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
      maintenanceTypesSynced: typeRows.length,
      maintenancePlansUpserted: upserted,
      flaggedForReview: needsReview.length,
    },
  });
}

main().catch((err) => {
  console.error("SYNC FAILED:", err);
  process.exit(1);
});
