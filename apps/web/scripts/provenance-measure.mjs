#!/usr/bin/env node
/**
 * MEASURE WHAT PROVENANCE DATA ALREADY EXISTS BEFORE TRUSTING THE ITEM'S OWN
 * WORDING. Roadmap 16.B.5 says "partly present as synced_at / verified_at,
 * but never surfaced" — this is the script that checked that against live v2
 * rather than designing lib/brain/provenance.ts around a sentence.
 *
 * READ-ONLY. Refuses any project that is not v2 (v2Client()).
 *
 *   node scripts/provenance-measure.mjs
 *   node scripts/provenance-measure.mjs --json
 *
 * ── WHAT IT FOUND (2026-08-24), FOR CONTEXT ─────────────────────────────────
 *
 * "Partly present, never surfaced" turned out to be true of exactly ONE
 * column (service_lines.synced_at) and false in two different directions for
 * the rest: service_lines.verified_at is present in the SCHEMA and empty in
 * the DATA (0 of 6,221 — nothing has ever written it, so there is nothing to
 * surface yet), and clients/websites/maintenance_plans carry no dedicated
 * sync timestamp AT ALL, under any name — only the generic updated_at every
 * table gets from trg_set_updated_at, which CLAUDE.md's own
 * tickets.updated_at section already establishes means "when WE last wrote
 * this row", not "when this fact last changed".
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";

const JSON_OUT = process.argv.includes("--json");

async function countWhere(sb, table, notNullColumn) {
  let q = sb.from(table).select("*", { count: "exact", head: true });
  if (notNullColumn) q = q.not(notNullColumn, "is", null);
  const { count, error } = await q;
  if (error) throw new Error(`count ${table}${notNullColumn ? `.${notNullColumn}` : ""}: ${error.message}`);
  return count ?? 0;
}

function pct(part, whole) {
  if (whole === 0) return "n/a (0 rows)";
  return `${((part / whole) * 100).toFixed(2)}%`;
}

async function columnsOf(sb, table) {
  const { data, error } = await sb.from(table).select("*").limit(1).maybeSingle();
  if (error) throw new Error(`columns ${table}: ${error.message}`);
  return data ? Object.keys(data) : [];
}

async function measure(sb) {
  const report = { tables: {}, columnsWithoutAnySyncTimestamp: [] };

  const serviceLinesTotal = await countWhere(sb, "service_lines", null);
  report.tables.service_lines = {
    total: serviceLinesTotal,
    synced_at: { populated: await countWhere(sb, "service_lines", "synced_at"), total: serviceLinesTotal },
    verified_at: { populated: await countWhere(sb, "service_lines", "verified_at"), total: serviceLinesTotal },
    registrar_expires_at: { populated: await countWhere(sb, "service_lines", "registrar_expires_at"), total: serviceLinesTotal },
    tls_expires_at: { populated: await countWhere(sb, "service_lines", "tls_expires_at"), total: serviceLinesTotal },
  };

  const ticketsTotal = await countWhere(sb, "tickets", null);
  report.tables.tickets = {
    total: ticketsTotal,
    source_updated_at: { populated: await countWhere(sb, "tickets", "source_updated_at"), total: ticketsTotal },
  };

  const knowledgeTotal = await countWhere(sb, "knowledge_documents", null);
  report.tables.knowledge_documents = {
    total: knowledgeTotal,
    source_synced_at: { populated: await countWhere(sb, "knowledge_documents", "source_synced_at"), total: knowledgeTotal },
  };

  const siteChecksTotal = await countWhere(sb, "site_checks", null);
  report.tables.site_checks = {
    total: siteChecksTotal,
    last_checked_at: { populated: await countWhere(sb, "site_checks", "last_checked_at"), total: siteChecksTotal },
  };

  // Tables the item's own wording implies should carry something similar,
  // checked directly against a real row rather than assumed absent.
  const SYNC_TIMESTAMP_NAMES = ["synced_at", "verified_at", "source_synced_at", "source_updated_at", "last_checked_at"];
  for (const table of ["clients", "websites", "maintenance_plans", "contacts"]) {
    const cols = await columnsOf(sb, table);
    const found = cols.filter((c) => SYNC_TIMESTAMP_NAMES.includes(c));
    report.tables[table] = { columns: cols, dedicatedSyncTimestamps: found };
    if (found.length === 0) report.columnsWithoutAnySyncTimestamp.push(table);
  }

  return report;
}

function print(report) {
  console.log("═".repeat(78));
  console.log("PROVENANCE INVENTORY — 16.B.5, measured against live v2");
  console.log("═".repeat(78));

  for (const [table, cols] of Object.entries(report.tables)) {
    if (cols.total === undefined) continue;
    console.log(`\n${table}  (${cols.total} rows)`);
    for (const [col, { populated, total }] of Object.entries(cols)) {
      if (col === "total") continue;
      console.log(`  ${col.padEnd(24)} ${String(populated).padStart(6)} / ${total}  (${pct(populated, total)})`);
    }
  }

  console.log(`\nTables with NO dedicated sync/verification timestamp under any name:`);
  for (const t of report.columnsWithoutAnySyncTimestamp) {
    console.log(`  ${t} — only the generic created_at/updated_at (trigger-managed, means "when WE wrote it")`);
  }
  console.log("═".repeat(78));
}

async function main() {
  const env = loadEnvLocal();
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    console.log("SKIPPED — no credentials (.env.local absent and no env vars set). This is a live-only report.");
    return;
  }
  const sb = v2Client(env);
  const report = await measure(sb);
  if (JSON_OUT) console.log(JSON.stringify(report, null, 2));
  else print(report);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
}
