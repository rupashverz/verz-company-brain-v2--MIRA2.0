#!/usr/bin/env node
/**
 * One-off cleanup for the Lark family-domain-matching fix (see
 * sync-lark.mjs's "Resolve client identity per FAMILY" comment for the bug
 * this follows on from). Fixing that bug and re-running the sync moved
 * ~1,000+ clients' worth of service_lines/websites/contacts onto the
 * correct (usually Laravel-origin) client, but left the old wrongly-created
 * Lark client rows behind as empty husks — nothing points at them anymore,
 * but they still exist in `clients`, and some still carry a POC contact
 * that was captured under the wrong client before the fix.
 *
 * A client is a cleanup candidate if it now has zero service_lines, zero
 * maintenance_plans and zero tickets — the fixed sync no longer has any
 * reason to reference it. For each candidate:
 *   - If it has a website whose domain does NOT also exist under another
 *     client with real data, or a contact whose email doesn't also exist
 *     under another client with real data, that's real information that
 *     isn't duplicated anywhere else — leave it alone and flag for review
 *     rather than risk losing it.
 *   - Otherwise (everything attached is a pure duplicate of data that
 *     already exists correctly elsewhere, or there's nothing attached at
 *     all) it's safe to delete. `contacts`/`websites` cascade-delete with
 *     the client (confirmed via pg_constraint before writing this);
 *     maintenance_plans/tickets/service_lines are ON DELETE NO ACTION, so
 *     Postgres itself would refuse the delete if this classification were
 *     ever wrong and something genuine was still attached — a real safety
 *     net, not just this script's own logic.
 *
 * Usage: node scripts/cleanup-orphaned-lark-clients.mjs [--dry-run]
 */

import { readFileSync, writeFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { writeAuditLog } from "./audit-log.mjs";

// Written next to the app, not to process.cwd() — these files were
// previously created wherever the script happened to be launched from, so
// running from the repo root produced an untracked copy outside the
// .gitignore rule that only covered apps/web/.
const REVIEW_FILE = new URL("../cleanup-needs-review.json", import.meta.url);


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
    return new URL(s).hostname.replace(/^www\./, "");
  } catch {
    return s.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/$/, "");
  }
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

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const env = loadEnvLocal();
  const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
  });

  console.log("Reading current state...");
  const [clients, serviceLines, maintenancePlans, tickets, contacts, websites] = await Promise.all([
    fetchAll(supabase, "clients", "id, name, parent_account_id"),
    fetchAll(supabase, "service_lines", "client_id"),
    fetchAll(supabase, "maintenance_plans", "client_id"),
    fetchAll(supabase, "tickets", "client_id"),
    fetchAll(supabase, "contacts", "id, client_id, email, full_name"),
    fetchAll(supabase, "websites", "id, client_id, primary_url"),
  ]);
  console.log(
    `  ${clients.length} clients, ${serviceLines.length} service_lines, ${maintenancePlans.length} maintenance_plans, ${tickets.length} tickets, ${contacts.length} contacts, ${websites.length} websites`
  );

  const clientsWithServiceLines = new Set(serviceLines.map((r) => r.client_id).filter(Boolean));
  const clientsWithPlans = new Set(maintenancePlans.map((r) => r.client_id).filter(Boolean));
  const clientsWithTickets = new Set(tickets.map((r) => r.client_id).filter(Boolean));

  const hasRealData = (clientId) =>
    clientsWithServiceLines.has(clientId) || clientsWithPlans.has(clientId) || clientsWithTickets.has(clientId);

  // Index of emails/domains that exist under a client WITH real data — the
  // set a duplicate needs to appear in to be considered safely redundant.
  const emailsUnderRealClients = new Set(
    contacts.filter((c) => c.email && hasRealData(c.client_id)).map((c) => c.email.toLowerCase())
  );
  const domainsUnderRealClients = new Set(
    websites
      .filter((w) => hasRealData(w.client_id))
      .map((w) => normalizeUrl(w.primary_url))
      .filter(Boolean)
  );

  const contactsByClient = new Map();
  for (const c of contacts) {
    if (!contactsByClient.has(c.client_id)) contactsByClient.set(c.client_id, []);
    contactsByClient.get(c.client_id).push(c);
  }
  const websitesByClient = new Map();
  for (const w of websites) {
    if (!websitesByClient.has(w.client_id)) websitesByClient.set(w.client_id, []);
    websitesByClient.get(w.client_id).push(w);
  }

  /**
   * A GROUPING PARENT IS NEVER AN ORPHAN, however empty it looks.
   *
   * `parent_account_id` (0070) lets one real company be held as several client
   * rows — ESR, NUS, Kumon, Terumo, Verz — and where no member is the natural
   * parent, the parent is a row created purely to hold the group together:
   * "National University of Singapore" has 14 departments beneath it and zero
   * service lines, plans, tickets, contacts and websites of its own.
   *
   * Which is precisely this script's definition of safe to delete. And the FK
   * is ON DELETE SET NULL, so deleting one would not fail loudly — it would
   * quietly blank 14 children's parent_account_id and the group would cease to
   * exist with nothing reporting that it had. The "Postgres would refuse"
   * backstop this script leans on does not apply to a column that nulls itself.
   *
   * So emptiness is not the test for these rows; being pointed at is. Checked
   * against the CHILDREN rather than a flag on the parent, because that is the
   * fact that matters and it cannot drift out of step with itself.
   */
  const groupParentIds = new Set(clients.map((c) => c.parent_account_id).filter(Boolean));
  const orphans = clients.filter((c) => !hasRealData(c.id) && !groupParentIds.has(c.id));
  const protectedParents = clients.filter((c) => !hasRealData(c.id) && groupParentIds.has(c.id));
  console.log(`\n${orphans.length} clients have zero service_lines/maintenance_plans/tickets.`);
  if (protectedParents.length) {
    console.log(
      `  ${protectedParents.length} empty client(s) EXCLUDED as grouping parents: ` +
        protectedParents.map((c) => `"${c.name}"`).join(", ")
    );
  }

  const safeToDelete = [];
  const needsReview = [];

  for (const client of orphans) {
    const ownContacts = contactsByClient.get(client.id) ?? [];
    const ownWebsites = websitesByClient.get(client.id) ?? [];

    const uniqueContacts = ownContacts.filter(
      (c) => !c.email || !emailsUnderRealClients.has(c.email.toLowerCase())
    );
    const uniqueWebsites = ownWebsites.filter((w) => {
      const d = normalizeUrl(w.primary_url);
      return d && !domainsUnderRealClients.has(d);
    });

    if (uniqueContacts.length === 0 && uniqueWebsites.length === 0) {
      safeToDelete.push({ id: client.id, name: client.name, contacts: ownContacts.length, websites: ownWebsites.length });
    } else {
      needsReview.push({
        id: client.id,
        name: client.name,
        unique_contacts: uniqueContacts.map((c) => ({ email: c.email, full_name: c.full_name })),
        unique_websites: uniqueWebsites.map((w) => w.primary_url),
      });
    }
  }

  console.log(`  safe to delete (fully duplicated elsewhere or empty): ${safeToDelete.length}`);
  console.log(`  needs review (has data not found under any other client): ${needsReview.length}`);

  writeFileSync(REVIEW_FILE, JSON.stringify(needsReview, null, 2));
  console.log(`  needs-review list written to cleanup-needs-review.json`);

  if (dryRun) {
    console.log("\n--dry-run: no deletes made.");
    console.log("Sample safe-to-delete (first 10):", safeToDelete.slice(0, 10));
    return;
  }

  let deleted = 0;
  const CHUNK = 200;
  for (let i = 0; i < safeToDelete.length; i += CHUNK) {
    const chunk = safeToDelete.slice(i, i + CHUNK).map((c) => c.id);
    const { error } = await supabase.from("clients").delete().in("id", chunk);
    if (error) throw new Error(`deleting clients chunk ${i}: ${error.message}`);
    deleted += chunk.length;
    console.log(`  deleted ${deleted}/${safeToDelete.length}`);
  }

  console.log("\nDone.");
  console.log(`  clients deleted: ${deleted}`);
  console.log(`  flagged for review (not deleted): ${needsReview.length}`);

  await writeAuditLog(supabase, {
    actorType: "system",
    actorId: "cleanup-orphaned-lark-clients.mjs",
    entityTable: "clients",
    action: "delete",
    metadata: {
      reason: "orphaned duplicate clients left behind by the pre-fix Lark family-domain-matching bug",
      clientsDeleted: deleted,
      flaggedForReview: needsReview.length,
    },
  });
}

main().catch((err) => {
  console.error("CLEANUP FAILED:", err);
  process.exit(1);
});
