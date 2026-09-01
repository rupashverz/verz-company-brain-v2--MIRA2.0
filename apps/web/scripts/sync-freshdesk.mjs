#!/usr/bin/env node
/**
 * Freshdesk -> Company Brain, read-only backfill.
 *
 * Pull-based, one-time/periodic — NOT the real-time path. Freshdesk's own
 * automation rules push new/updated tickets to
 * /api/integrations/freshdesk/webhook in real time; this script exists to
 * backfill history from before that webhook existed, and can be re-run to
 * catch anything the webhook missed. Both this script and the webhook route
 * must resolve client identity the same way — see the comment above
 * resolveDomain() in app/api/integrations/freshdesk/webhook/route.ts.
 *
 * Real Freshdesk data, checked before building this (2026-08-15): the
 * webhook route this repo shipped with assumed a `client_laravel_id`
 * custom field that does not exist. Real signal, confirmed against live
 * tickets: `cf_domain_url` exists but is empirically unpopulated on every
 * sampled ticket; Freshdesk's own "Company" feature exists (5 real
 * companies) but company_id is null on every sampled ticket too. What IS
 * consistently present: many automated ticket subjects embed the client's
 * domain in brackets ("[garibaldi.com.sg] Site Lockout Notification"), and
 * every ticket has a requester email. Resolution order: cf_domain_url (in
 * case it's populated on some tickets) -> subject-bracket domain -> the
 * requester's email domain -> unresolved, flagged for review, never
 * guessed.
 *
 * Backfill window: last 12 months by default (Rupash's original choice —
 * recent tickets carry the support context that matters most day to day).
 * --full widens this to all history — the newest ticket id was ~32,235 at
 * the time this was written, right around Freshdesk's own 300-page
 * list-API cap (300 pages x 100/page = 30,000 tickets), so a full run may
 * hit that ceiling; if it does, this logs a clear warning rather than
 * silently treating a truncated fetch as complete.
 *
 * Usage: node scripts/sync-freshdesk.mjs [--dry-run] [--full] [--limit N]
 */

import { readFileSync, writeFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { writeAuditLog } from "./audit-log.mjs";
import { verifySync } from "./sync-verify.mjs";
import { recordRun, claimSyncOrExit, releaseSyncSlot, statusFromVerdict } from "./record-run.mjs";
import { classifyTicket } from '../lib/tickets/classify.ts';
import { canonicalDomain } from "./canonical-domain.mjs";
import { fetchAllOrdered } from "./paginate.mjs";

// Written next to the app, not to process.cwd() — these files were
// previously created wherever the script happened to be launched from, so
// running from the repo root produced an untracked copy outside the
// .gitignore rule that only covered apps/web/.
const REVIEW_FILE = new URL("../sync-freshdesk-review.json", import.meta.url);


const PER_PAGE = 100;
const MAX_PAGES = 300; // Freshdesk's own hard cap on the list endpoint

const STATUS_MAP = { 2: "open", 3: "pending", 4: "resolved", 5: "closed" };
const PRIORITY_MAP = { 1: "low", 2: "medium", 3: "high", 4: "urgent" };

function loadEnvLocal() {
  const envPath = new URL("../.env.local", import.meta.url);
  const env = {};
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m) env[m[1]] = m[2].trim();
  }
  return env;
}

// The shared helper, exactly as the Laravel and Lark syncs use it, and the
// exact twin of the websites.domain generated column. Previously this file
// had its own new URL()-based version, which meant Freshdesk resolved
// domains by a DIFFERENT rule from the other two syncs — so a website whose
// primary_url carried Lark's markdown link syntax ("[www.x.com](http://…)",
// 230 real rows) or several urls in one field was invisible to ticket
// matching even though the other syncs resolved it fine. All three now
// canonicalize identically and match on the database's own `domain` column.
const normalizeUrl = canonicalDomain;

const FREE_EMAIL_DOMAINS = new Set(["gmail.com", "yahoo.com", "hotmail.com", "outlook.com", "icloud.com"]);

// Verz's own infrastructure/tooling vendors — a ticket FROM one of these is
// never identifying a client, it's a notification about a client, and the
// vendor's own domain must never be mistaken for the client's. Found by
// inspecting the real review queue on a first pass (uptime monitoring
// alerts, the hosting panel's own notification sender, the domain
// registrar); likely incomplete — extend as more turn up.
const INFRA_DOMAINS = new Set(["verzdesign.com", "uptimerobot.com", "gocloudeasy.com", "webvis.net", "vodien.com"]);

// Loose but TLD-anchored — deliberately permissive since anything it finds
// still has to match a REAL website.primary_url before being used, so a
// false-positive "domain-looking" extraction just falls through to review
// like today, no worse than not trying.
const DOMAIN_IN_TEXT = /\b([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+(com|net|org|sg|co|io|edu|gov|biz|info)(\.[a-z]{2})?\b/i;

function isInfraDomain(domain) {
  return !domain || [...INFRA_DOMAINS].some((d) => domain === d || domain.endsWith(`.${d}`));
}

/**
 * cf_domain_url -> a domain-looking token anywhere in the subject ->
 * requester email domain. A bracketed subject prefix is checked first
 * within that tier since it's the most explicit signal when present
 * ("[garibaldi.com.sg] Site Lockout Notification"), but the same
 * DOMAIN_IN_TEXT pattern also catches it unbracketed
 * ("Monitor is UP: vereduslabs.com", "stolz.com.sg - Stolz Account...") —
 * both matched against the SAME regex so there's one rule, not two. Any
 * hit against an infra vendor's own domain (the monitoring service, the
 * hosting panel, the registrar — never the client) is skipped, whether it
 * comes from the subject or the requester's email.
 */
function resolveDomain(ticket) {
  const cf = normalizeUrl(ticket.custom_fields?.cf_domain_url);
  if (cf && !isInfraDomain(cf)) return { domain: cf, source: "cf_domain_url" };

  const subjectMatch = ticket.subject?.match(DOMAIN_IN_TEXT);
  const subjectDomain = subjectMatch ? normalizeUrl(subjectMatch[0]) : null;
  if (subjectDomain && !isInfraDomain(subjectDomain)) {
    return { domain: subjectDomain, source: "subject" };
  }

  const email = ticket.requester?.email;
  const emailDomain = email?.split("@")[1]?.toLowerCase();
  if (emailDomain && !FREE_EMAIL_DOMAINS.has(emailDomain) && !isInfraDomain(emailDomain)) {
    return { domain: emailDomain, source: "requester_email" };
  }

  return { domain: null, source: null };
}

async function fetchAll(supabase, table, columns, opts) {
  return fetchAllOrdered(supabase, table, columns, opts);
}

async function fetchFreshdeskTickets(env, limit, monthsBack) {
  const since = new Date();
  since.setMonth(since.getMonth() - monthsBack);
  const auth = "Basic " + Buffer.from(`${env.FRESHDESK_API_KEY}:X`).toString("base64");
  const base = `https://${env.FRESHDESK_DOMAIN}/api/v2`;

  const tickets = [];
  let reachedPageCap = false;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const url = `${base}/tickets?per_page=${PER_PAGE}&page=${page}&include=requester&updated_since=${since.toISOString()}`;

    let res = await fetch(url, { headers: { Authorization: auth } });
    if (res.status === 429) {
      // Freshdesk's own rate-limit response — honor Retry-After rather
      // than guessing a backoff. 100/min confirmed via x-ratelimit-total
      // on this account; the fixed 200ms delay below implied ~300/min and
      // tripped this on a real run, so this path isn't hypothetical.
      const retryAfter = Number(res.headers.get("retry-after")) || 30;
      console.log(`  rate limited, waiting ${retryAfter}s...`);
      await new Promise((r) => setTimeout(r, retryAfter * 1000));
      res = await fetch(url, { headers: { Authorization: auth } });
    }
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Freshdesk API ${res.status}: ${text.slice(0, 300)}`);
    }
    const batch = await res.json();
    tickets.push(...batch);
    console.log(`  page ${page}: ${tickets.length} tickets so far`);
    if (limit && tickets.length >= limit) break;
    if (batch.length < PER_PAGE) break; // genuinely out of data, not just out of pages
    if (page === MAX_PAGES) {
      // Freshdesk's own list-API ceiling, hit with a full last page —
      // there is more data than this fetch could reach. Never silently
      // report this as "done" when it isn't.
      reachedPageCap = true;
    }
    await new Promise((r) => setTimeout(r, 700)); // ~85 req/min, under the 100/min cap
  }
  if (reachedPageCap) {
    console.warn(
      `  WARNING: hit Freshdesk's ${MAX_PAGES}-page list-API cap (${tickets.length} tickets fetched) with more data still available. ` +
        `This fetch is INCOMPLETE — narrow the window (a smaller --months-back) or fetch in date-range chunks to get the rest.`
    );
  }
  return { tickets: limit ? tickets.slice(0, limit) : tickets, truncated: reachedPageCap };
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
  if (!dryRun) await claimSyncOrExit("freshdesk");
  const full = args.includes("--full");
  const limitArg = args.find((a) => a.startsWith("--limit"));
  const limit = limitArg ? Number(limitArg.split("=")[1] ?? args[args.indexOf(limitArg) + 1]) : null;
  const monthsBackArg = args.find((a) => a.startsWith("--months-back"));
  const monthsBack = monthsBackArg
    ? Number(monthsBackArg.split("=")[1] ?? args[args.indexOf(monthsBackArg) + 1])
    : full
      ? 240 // 20 years — effectively "everything", Freshdesk's own account is nowhere near this old
      : 12;

  const env = loadEnvLocal();
  const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
  });

  console.log(`Fetching Freshdesk tickets updated in the last ${monthsBack} months...`);
  const { tickets, truncated } = await fetchFreshdeskTickets(env, limit, monthsBack);
  console.log(`  ${tickets.length} tickets${truncated ? " (INCOMPLETE — see warning above)" : ""}`);

  console.log("Reading current Supabase websites...");
  // Key on the database's own generated `domain` column, not on a locally
  // re-normalized primary_url — same rule as the Laravel and Lark syncs, so
  // all three resolve a given website identically.
  const existingWebsites = await fetchAll(supabase, "websites", "id, client_id, primary_url, domain");
  const websiteByUrl = new Map();
  for (const w of existingWebsites) {
    const key = w.domain || normalizeUrl(w.primary_url);
    if (key) websiteByUrl.set(key, w);
  }
  console.log(`  ${existingWebsites.length} websites`);

  const rows = [];
  const needsReview = [];
  const resolvedBySource = {};

  for (const t of tickets) {
    const { domain, source } = resolveDomain(t);
    const website = domain ? websiteByUrl.get(domain) : null;

    if (website) {
      resolvedBySource[source] = (resolvedBySource[source] || 0) + 1;
    } else {
      needsReview.push({ freshdesk_ticket_id: t.id, subject: t.subject, domain_tried: domain, requester_email: t.requester?.email ?? null });
    }

    rows.push({
      freshdesk_ticket_id: String(t.id),
      client_id: website?.client_id ?? null,
      website_id: website?.id ?? null,
      subject: t.subject || `(no subject — ticket ${t.id})`,
      // 16.0.7. Classified on arrival, or the backfill decays from the day it
      // runs. Same function the webhook calls, so a synced ticket and a
      // pushed one cannot disagree about what they are.
      ...(() => { const c = classifyTicket(t.subject, t.requester?.email); return { source_class: c.sourceClass, source_class_rule: c.rule }; })(),
      status: STATUS_MAP[t.status] ?? null,
      priority: PRIORITY_MAP[t.priority] ?? null,
      category: t.type ?? null,
      requester_email: t.requester?.email ?? null,
      created_at: t.created_at,
      resolved_at: t.status >= 4 ? t.updated_at : null, // resolved/closed
      // Freshdesk's own last-update time goes in source_updated_at (0056), NOT
      // updated_at. The set_updated_at trigger overwrites updated_at with now()
      // on every write, so this value was silently discarded for the whole life
      // of the sync — and nobody could ask when a ticket last actually changed.
      source_updated_at: t.updated_at,
    });
  }

  console.log(`Resolved: ${rows.length - needsReview.length}/${rows.length} tickets matched to a client`);
  console.log("Resolved by signal:", resolvedBySource);
  console.log(`Unresolved: ${needsReview.length}`);

  if (dryRun) {
    writeFileSync(REVIEW_FILE, JSON.stringify(needsReview.slice(0, 200), null, 2));
    console.log(`--dry-run: no writes made. Review sample written to sync-freshdesk-review.json (first 200 of ${needsReview.length})`);
    console.log("Sample resolved ticket:", rows.find((r) => r.client_id));
    return;
  }

  // ---- Only write what actually changed ----------------------------------
  //
  // This used to upsert all 30,000 tickets every night. Comparing two backups a
  // day apart showed 29,966 rows differing and `updated_at` as the ONLY field
  // that had changed on any of them — the trigger stamping now() on every
  // write. So the sync was rewriting ~15,000 rows nightly without changing a
  // single piece of ticket data: write load, WAL, and a backup diff that made
  // the largest table look completely rewritten every day.
  //
  // Comparing first costs one read of the columns we write. That is cheaper
  // than the writes it avoids, and it makes `updated_at` mean something again:
  // a row that says it changed last night actually did.
  const existing = new Map();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from("tickets")
      .select("freshdesk_ticket_id, client_id, website_id, subject, status, priority, category, requester_email, resolved_at, source_updated_at")
      .range(from, from + 999);
    if (error) throw new Error(`reading existing tickets: ${error.message}`);
    for (const r of data ?? []) existing.set(String(r.freshdesk_ticket_id), r);
    if (!data || data.length < 1000) break;
  }

  const same = (a, b) => {
    if (!b) return false;
    for (const k of ["client_id", "website_id", "subject", "status", "priority", "category", "requester_email"]) {
      if ((a[k] ?? null) !== (b[k] ?? null)) return false;
    }
    // Timestamps compare as instants, not as strings — Postgres returns
    // "+00:00" where Freshdesk sends "Z", and string equality would call every
    // row different and defeat the whole point of this.
    const t = (v) => (v ? new Date(v).getTime() : null);
    return t(a.resolved_at) === t(b.resolved_at) && t(a.source_updated_at) === t(b.source_updated_at);
  };

  const changed = rows.filter((r) => !same(r, existing.get(String(r.freshdesk_ticket_id))));
  const unchanged = rows.length - changed.length;
  console.log(`  ${changed.length} tickets changed, ${unchanged} unchanged and skipped`);

  const CHUNK = 500;
  let upserted = 0;
  for (let i = 0; i < changed.length; i += CHUNK) {
    const chunk = changed.slice(i, i + CHUNK);
    const { error } = await supabase.from("tickets").upsert(chunk, { onConflict: "freshdesk_ticket_id" });
    if (error) throw new Error(`upserting tickets chunk ${i}: ${error.message}`);
    upserted += chunk.length;
    console.log(`  upserted ${upserted}/${changed.length}`);
  }

  writeFileSync(REVIEW_FILE, JSON.stringify(needsReview.slice(0, 200), null, 2));

  console.log("\nDone.");
  console.log(`  tickets upserted: ${upserted}`);
  console.log(`  resolved to a client: ${rows.length - needsReview.length}`);
  console.log(`  unresolved: ${needsReview.length} (sample in sync-freshdesk-review.json)`);
  if (truncated) {
    console.warn(
      `  WARNING: this run hit Freshdesk's page cap and is INCOMPLETE — older tickets beyond ${tickets.length} were not fetched.`
    );
  }

  await writeAuditLog(supabase, {
    actorType: "system",
    actorId: "sync-freshdesk.mjs",
    entityTable: "tickets",
    action: "update",
    metadata: {
      ticketsUpserted: upserted,
      resolvedToClient: rows.length - needsReview.length,
      unresolved: needsReview.length,
      monthsBack,
      truncated,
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

  await recordRun("freshdesk", {
    status: truncated ? "degraded" : statusFromVerdict(verdict),
    summary: `${upserted} tickets upserted, ${rows.length - needsReview.length} resolved to a client, ${needsReview.length} unresolved${truncated ? " — INCOMPLETE, hit Freshdesk's page cap" : ""}`,
  });
}

main()
  // The lock is released on BOTH paths, and the lease in 0196 is only the
  // backstop for a process that dies without reaching either.
  .finally(() => releaseSyncSlot("freshdesk"))
  .catch(async (err) => {
  console.error("SYNC FAILED:", err);
  // Record the failure, or a sync that has been broken for a week looks
  // identical to one that simply ran a week ago.
  await recordRun("freshdesk", { status: "failed", summary: String(err?.message ?? err) });
  process.exit(1);
});
