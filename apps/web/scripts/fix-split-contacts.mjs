#!/usr/bin/env node
/**
 * Undo the contact spread the bundle split created.
 *
 *   node scripts/fix-split-contacts.mjs            # dry run
 *   node scripts/fix-split-contacts.mjs --apply
 *
 * WHAT WENT WRONG. `split-bundled-clients.mjs` copies the bundle's whole
 * contact list onto every company it creates, with this reasoning in the code:
 * "The contact person is the contact for every company in the bundle — that is
 * precisely why Laravel filed them together — so copy rather than move."
 *
 * The premise is right and the conclusion does not follow. Ken IS the contact
 * for all five of his companies — but `ken@reca.edu.sg` is his address AT RECA,
 * not at Toppan Forms. Copying every address to every company conflates "this
 * person is our contact here" with "this is their address here". Toppan Forms
 * ended up holding twelve contacts, including Ken at Wayward Tours, Dessert
 * Guru, RECC, PAF Advisory and Perfect Pairing.
 *
 * WHY IT MATTERS BEYOND TIDINESS. `search_clients` surfaces "client colleagues"
 * by matching everyone on the same @company-domain, so a question about one
 * company would return people who have nothing to do with it. And the merge
 * script uses a shared contact email domain as corroborating evidence, which
 * this quietly poisons.
 *
 * THE FIX WAS ALREADY IN THE SCHEMA AND WENT UNUSED. Migration 0016 put
 * `contact_name` and `contact_email` on `maintenance_plans` for precisely this
 * case, and said so in its own header: "Without it the pending bundle split
 * would have copied all ten Michelles onto all fifteen companies." It did
 * exactly that, because the split read the bundle's contact list instead of the
 * plans it was moving.
 *
 * So: a split-created client keeps the contacts its OWN plans name, and loses
 * the rest.
 *
 * TWO THINGS IT REFUSES TO DO, both to fail in the safe direction:
 *   - It never touches a contact with no email address. There is nothing to
 *     match on, and deleting an unattributable person loses information that
 *     cannot be recovered from anywhere.
 *   - It never empties a client. If none of a client's plans name a contact,
 *     everything stays. Too many contacts is a nuisance; none is a client
 *     nobody can reach.
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { writeAuditLog } from "./audit-log.mjs";

function loadEnvLocal() {
  const env = { ...process.env };
  try {
    for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m && !env[m[1]]) env[m[1]] = m[2].trim();
    }
  } catch {
    /* CI */
  }
  return env;
}
const env = loadEnvLocal();
const APPLY = process.argv.includes("--apply");

const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
  global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
});

/** `.select()` alone stops at 1000 rows with no warning. */
async function fetchAll(table, columns, filter) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    let q = supabase.from(table).select(columns).range(from, from + 999);
    if (filter) q = filter(q);
    const { data, error } = await q;
    if (error) throw new Error(`${table}: ${error.message}`);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

const norm = (e) => String(e ?? "").trim().toLowerCase();

// Clients the split created carry this in their notes. Matching on that rather
// than on a date range means re-running after a second split is still correct.
const created = await fetchAll("clients", "id, name, notes", (q) =>
  q.ilike("notes", "%Split from the bundled client record%")
);

// THE BUNDLE ORIGINALS NEED THIS TOO, and the first run missed them.
//
// The split creates a new client for every company EXCEPT one — the first
// group stays on the original record, which keeps its name and its full
// contact list. So Toppan Forms, which stayed put, still held Ken's addresses
// at five other companies after 2,341 contacts had been cleaned off the 606
// records that moved. Caught by checking the one client the whole
// investigation started from, rather than trusting the summary count.
//
// Their ids are in the split report, which is the only place that records
// which records WERE bundles.
let originals = [];
try {
  const report = JSON.parse(readFileSync(new URL("../split-clients-report.json", import.meta.url), "utf8"));
  const bundleIds = [...new Set((report.toSplit ?? []).map((b) => b.clientId))];
  for (let i = 0; i < bundleIds.length; i += 200) {
    const { data } = await supabase.from("clients").select("id, name, notes").in("id", bundleIds.slice(i, i + 200));
    originals.push(...(data ?? []));
  }
} catch (e) {
  console.log();
}

const splitClients = [...created, ...originals];
console.log(`${created.length} clients created by the split, plus ${originals.length} bundle originals that kept their name`);

const ids = splitClients.map((c) => c.id);
const plans = await fetchAll("maintenance_plans", "client_id, contact_email");
const contacts = await fetchAll("contacts", "id, client_id, full_name, email");
const websites = await fetchAll("websites", "client_id, domain");

// Each client's OWN domains, so a colleague at the same company is recognised.
const domainsByClient = new Map();
for (const w of websites) {
  if (!w.domain) continue;
  if (!domainsByClient.has(w.client_id)) domainsByClient.set(w.client_id, new Set());
  domainsByClient.get(w.client_id).add(String(w.domain).toLowerCase());
}

const plansByClient = new Map();
for (const p of plans) {
  if (!ids.includes(p.client_id)) continue;
  if (!plansByClient.has(p.client_id)) plansByClient.set(p.client_id, new Set());
  if (p.contact_email) plansByClient.get(p.client_id).add(norm(p.contact_email));
}

let toDelete = [];
let untouched = 0;
const examples = [];

for (const c of splitClients) {
  const own = plansByClient.get(c.id) ?? new Set();
  const theirs = contacts.filter((x) => x.client_id === c.id);

  // A SECOND WAY TO BELONG HERE, and it matters: the plan's named contact is
  // one person, but a company usually has several. Anyone whose email domain
  // matches one of THIS client's own website domains is a genuine colleague —
  // exactly the "client colleagues" relationship `search_clients` exists to
  // surface — and dropping them would be losing real data to fix a different
  // problem.
  //
  // The first version of this kept only the plan contact and would have removed
  // 2,404 contacts, leaving almost every client with exactly one. Caught by
  // noticing that "keeps 1" appeared on every single example, which is the kind
  // of suspiciously uniform result that usually means the rule is too blunt.
  const ownDomains = domainsByClient.get(c.id) ?? new Set();
  const belongsHere = (email) => {
    const e = norm(email);
    if (own.has(e)) return true;
    const d = e.split("@")[1];
    return Boolean(d && ownDomains.has(d));
  };

  if (!own.size) {
    // No plan on this client names a contact, so there is nothing to judge
    // against. Everything stays — see the header.
    untouched++;
    continue;
  }
  const wrong = theirs.filter((x) => x.email && !belongsHere(x.email));
  if (!wrong.length) continue;
  // Never empty a client.
  if (wrong.length >= theirs.length) {
    untouched++;
    continue;
  }
  toDelete.push(...wrong.map((w) => w.id));
  if (examples.length < 8) {
    examples.push(
      `  ${c.name.slice(0, 30).padEnd(32)} keeps ${theirs.length - wrong.length}, drops ${wrong.length}: ${wrong
        .map((w) => w.email)
        .slice(0, 4)
        .join(", ")}`
    );
  }
}

console.log(`  contacts to remove: ${toDelete.length}`);
console.log(`  clients left alone (no plan contact, or it would empty them): ${untouched}`);
console.log("\nexamples:");
for (const e of examples) console.log(e);

if (!APPLY) {
  console.log("\nDry run — nothing deleted. Re-run with --apply.");
  process.exit(0);
}

let removed = 0;
for (let i = 0; i < toDelete.length; i += 200) {
  const chunk = toDelete.slice(i, i + 200);
  const { error } = await supabase.from("contacts").delete().in("id", chunk);
  if (error) throw new Error(`deleting contacts: ${error.message}`);
  removed += chunk.length;
}
console.log(`\nRemoved ${removed} contacts that belonged to a different company in the same bundle.`);

await writeAuditLog(supabase, {
  actorType: "system",
  actorId: "fix-split-contacts",
  entityTable: "contacts",
  entityId: "bundle-split-cleanup",
  action: "delete",
  after: { removed, clients: splitClients.length },
});
