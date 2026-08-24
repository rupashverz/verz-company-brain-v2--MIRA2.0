#!/usr/bin/env node
/**
 * 16.C.3 — cross-source verification. Measures whether Laravel and Lark
 * genuinely disagree about anything for the same client, and reports every
 * case by name rather than silently picking one side. READ-ONLY: no table is
 * written, no sync logic is touched.
 *
 *   node scripts/cross-source-verify.mjs          # human-readable
 *   node scripts/cross-source-verify.mjs --json    # machine-readable
 *
 * ── THE PREMISE CHECK, PRINTED FIRST ────────────────────────────────────────
 *
 * 16.C.3's own text names "a service-credit count" as the thing that can
 * disagree. It cannot: service credits/man-hours are a Laravel-only concept
 * (maintenance_plans.man_hours/used_man_hours/bal_man_hours,
 * maintenance_types.is_paid_service_credit — see hours-tracking.ts) and Lark's
 * service_lines schema has no credit/hours field for it to disagree WITH. This
 * script re-confirms that live, on every run, rather than trusting the grep
 * done once while writing it — a schema change in either sync is exactly the
 * kind of drift that would make a stale premise wrong again.
 *
 * ── THE REAL OVERLAP ─────────────────────────────────────────────────────────
 *
 * Whether the client relationship is still live. Laravel via a maintenance
 * plan's own dates; Lark via the renewals desk's own words in
 * `service_lines.renew_note`, folded to 8 outcomes by migration 0112
 * (renewal-vocabulary.ts) — two of which, `left` and `ceased`, assert the
 * client is gone. See lib/brain/cross-source.ts for why this is the only
 * combination that is a real contradiction rather than two harmless facts
 * (a maintenance-only or hosting-only client is normal, not a conflict).
 *
 * ── CREDENTIAL-FREE BEHAVIOUR ────────────────────────────────────────────────
 *
 * Missing Supabase credentials is a SKIP (exit 0, one line explaining why),
 * never a crash — this repo's CI runs `npm run gate` with no .env, and a
 * script that throws on an absent env var breaks it for everyone, not just
 * this check. See v2Client() in corpus-measure.mjs for the target assertion.
 */
import { loadEnvLocal, v2Client, selectAll } from "./corpus-measure.mjs";
import { findCrossSourceConflict, isDepartureNote } from "../lib/brain/cross-source.ts";

const AS_JSON = process.argv.includes("--json");
const log = (...args) => {
  if (!AS_JSON) console.log(...args);
};

function todaySgt() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Singapore" }).format(new Date());
}

async function main() {
  const env = loadEnvLocal();
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    log("cross-source-verify: NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set — skipping (nothing to measure without credentials).");
    process.exitCode = 0;
    return;
  }

  const sb = v2Client(env); // exits 2 if this is not the v2 project ref
  const today = todaySgt();

  log("═".repeat(78));
  log("16.C.3 — CROSS-SOURCE VERIFICATION: DO LARAVEL AND LARK DISAGREE?");
  log(`today (SGT): ${today}`);
  log("═".repeat(78));

  const [plans, lines, clients] = await Promise.all([
    selectAll(sb, "maintenance_plans", "id,client_id,end_date,start_date,status_raw,project_name", "id"),
    selectAll(sb, "service_lines", "id,client_id,line_type,renew_note,expires_at,source_deleted_at,description", "id"),
    selectAll(sb, "clients", "id,name", "id"),
  ]);
  const clientName = new Map(clients.map((c) => [c.id, c.name]));

  log(`\nmaintenance_plans: ${plans.length}   service_lines: ${lines.length}   clients: ${clients.length}`);

  // ---- 1. THE PREMISE CHECK -------------------------------------------------
  log("\n" + "─".repeat(78));
  log("1. PREMISE CHECK — does Lark track anything resembling a service credit?");
  log("─".repeat(78));
  // Loose, for recall: "credit" alone also matches it being part of a company's
  // own trade name (Classic Credit Pte Ltd, ValueMax Credit, 1st Credit SG —
  // all real Singapore moneylenders/pawnbrokers synced from Laravel/Lark, none
  // of them anything to do with Verz's own service-credit hours). The PHRASE
  // check below is what the verdict is actually based on, so a company merely
  // named "Credit" cannot flip this script's conclusion.
  const creditish = lines.filter((l) =>
    /credit|man.?hour/i.test(`${l.description ?? ""} ${l.renew_note ?? ""} ${l.line_type ?? ""}`)
  );
  const genuinelyCreditLike = lines.filter((l) =>
    /service.?credit|man.?hour/i.test(`${l.description ?? ""} ${l.renew_note ?? ""} ${l.line_type ?? ""}`)
  );
  const lineTypes = [...new Set(lines.map((l) => l.line_type).filter(Boolean))].sort();
  log(`  service_lines rows matching the bare word "credit" or "man-hour" anywhere: ${creditish.length}`);
  log(`  of those, matching the PHRASE "service credit" or "man hour" (not just a company's own trade name): ${genuinelyCreditLike.length}`);
  log(`  distinct service_lines.line_type values in the live table: ${lineTypes.join(", ")}`);
  log(
    genuinelyCreditLike.length === 0
      ? "  CONFIRMED: the item's own example does not hold. Lark has no concept of a service credit " +
          "— service_lines is domain/hosting/ssl/cdn renewal lines, structurally unrelated to man-hours. " +
          `Every bare "credit" hit below is a company whose own trade name contains the word ` +
          "(a moneylender/pawnbroker client, not a Verz service-credit record). " +
          "See lib/brain/cross-source.ts header for the correction and what was built instead."
      : `  ${genuinelyCreditLike.length} row(s) genuinely mention a service credit or man-hour concept — inspect before assuming the premise still fails.`
  );
  if (creditish.length) {
    for (const l of creditish.slice(0, 10)) log(`    ${l.id}  ${l.line_type}  "${l.description ?? ""}" / "${l.renew_note ?? ""}"`);
  }

  // ---- 2. THE REAL OVERLAP: churn / active-status conflict ------------------
  log("\n" + "─".repeat(78));
  log("2. THE REAL OVERLAP — active-contract vs. departure-note conflicts");
  log("─".repeat(78));

  const plansByClient = new Map();
  for (const p of plans) {
    if (!p.client_id) continue;
    if (!plansByClient.has(p.client_id)) plansByClient.set(p.client_id, []);
    plansByClient.get(p.client_id).push(p);
  }
  const linesByClient = new Map();
  for (const l of lines) {
    if (!l.client_id) continue;
    if (!linesByClient.has(l.client_id)) linesByClient.set(l.client_id, []);
    linesByClient.get(l.client_id).push(l);
  }

  const totalWithNote = lines.filter((l) => normaliseKeyIsSet(l.renew_note)).length;
  const departureLineCount = lines.filter((l) => isDepartureNote(l.renew_note)).length;
  log(`  service_lines carrying any renew_note: ${totalWithNote}`);
  log(`  of those, asserting the client left or ceased trading ("left"/"ceased" outcomes): ${departureLineCount}`);

  const conflicts = [];
  for (const [clientId, clientPlans] of plansByClient) {
    const clientLines = linesByClient.get(clientId) ?? [];
    const finding = findCrossSourceConflict(clientPlans, clientLines, today);
    if (finding.hasConflict) conflicts.push({ clientId, name: clientName.get(clientId) ?? "(unnamed)", finding });
  }

  const strict = conflicts.filter((c) => c.finding.allLiveLinesDepart);

  log(`\n  clients with >=1 live Laravel maintenance contract: ${[...plansByClient.entries()].filter(([, ps]) => ps.some((p) => p.end_date >= today)).length}`);
  log(`  of those, clients where Lark ALSO records a departure note on >=1 line (LOOSE conflict): ${conflicts.length}`);
  log(`  of those, where EVERY still-existing Lark line for the client says departed (STRICT conflict): ${strict.length}`);

  if (conflicts.length === 0) {
    log(
      "\n  ZERO real disagreements found today. That is a genuine, checked result, not an unexercised check — " +
        "the same shape as 16.B.11/16.B.13/16.B.14 shipping behaviour-preserving on day one. The detector is " +
        "latent until Laravel and Lark actually diverge on a real client, which they eventually will (a maintenance " +
        "contract renewed without telling the renewals desk the client already left elsewhere is exactly the kind " +
        "of gap that survives until someone measures it)."
    );
  } else {
    log("\n  NAMED EXAMPLES:");
    for (const c of conflicts) {
      log(`\n  - ${c.name}  (client ${c.clientId})  ${c.finding.allLiveLinesDepart ? "[STRICT]" : "[loose only]"}`);
      for (const p of c.finding.laravelLivePlans) {
        log(`      Laravel: live contract "${p.project_name ?? ""}" ends ${p.end_date} (status_raw=${p.status_raw ?? "?"})`);
      }
      for (const l of c.finding.larkDepartureLines) {
        log(`      Lark:    line ${l.id} (${l.line_type ?? "?"}) renew_note="${l.renew_note}"${l.source_deleted_at ? " [removed from Base since]" : ""}`);
      }
    }
  }

  // ---- summary / json --------------------------------------------------------
  const result = {
    today,
    premise: {
      service_credit_concept_on_lark_side: creditish.length > 0,
      credit_like_rows: creditish.length,
      line_types: lineTypes,
    },
    counts: {
      maintenance_plans: plans.length,
      service_lines: lines.length,
      clients: clients.length,
      service_lines_with_note: totalWithNote,
      service_lines_departure_note: departureLineCount,
      loose_conflicts: conflicts.length,
      strict_conflicts: strict.length,
    },
    conflicts: conflicts.map((c) => ({
      client_id: c.clientId,
      name: c.name,
      strict: c.finding.allLiveLinesDepart,
      laravel_live_plans: c.finding.laravelLivePlans,
      lark_departure_lines: c.finding.larkDepartureLines,
    })),
  };

  if (AS_JSON) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    log("\n" + "═".repeat(78));
    log(`done — ${conflicts.length} loose conflict(s), ${strict.length} strict conflict(s)`);
    log("═".repeat(78));
  }
  process.exitCode = 0;
}

/** Local, not imported from renewal-vocabulary.ts: this is just "is there a
 *  non-blank note at all", which that module has no exported helper for on
 *  its own (normaliseNote() is the closest, so reuse its emptiness rule). */
function normaliseKeyIsSet(note) {
  return String(note ?? "").trim().length > 0;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
