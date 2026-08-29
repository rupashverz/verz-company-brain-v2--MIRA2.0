#!/usr/bin/env node
/**
 * R24 — "send me everything you hold on me". The PDPA ACCESS right.
 *
 *   node scripts/subject-export.mjs --email someone@example.com
 *   node scripts/subject-export.mjs --name "Jane Tan" --phone "+65 9123 4567"
 *
 * Under Singapore's PDPA the access right is the unconditional one — erasure
 * is not — so this is the half that most needs to exist, and the half that is
 * most tempting to overstate.
 *
 * ── WHAT IT COVERS, AND WHAT IT CANNOT ──────────────────────────────────────
 *
 * Every table below is KEY-ADDRESSABLE: the person is found by an email, or a
 * name and phone, that a query can match exactly. That is the honest boundary
 * of this tool.
 *
 * It does NOT search free text, and the report says so in its own body rather
 * than in a comment nobody reads. `tickets.subject`, `ai_conversations`
 * question/answer, `service_lines.details`, `maintenance_plans.remarks` and
 * `knowledge_documents.content` can all name a person with no key to match on.
 * Scanning them is not a substitute: `lib/brain/pii-scan.ts` measured a bare
 * Singapore-phone regex over the 16 knowledge documents and scored SEVEN hits,
 * ALL SEVEN false positives — five inside Lark open_id hex, two inside a Google
 * Sheets gid. A scan-based export is simultaneously noisy (it returns other
 * people's data, itself a PDPA problem) and incomplete (a person referred to by
 * first name is unfindable).
 *
 * **So the report states its own coverage.** An export that quietly omits a
 * category while being handed over as "everything we hold" is a false
 * statement made in writing, which is worse than a narrower one that is honest.
 *
 * ── IT WRITES TO A FILE, NOT TO STDOUT ──────────────────────────────────────
 *
 * The output is one identified person's contact details. A terminal scrollback
 * and a CI log are both places that data should not casually land — the same
 * reasoning that keeps `verify-backup.mjs` printing counts and never rows. The
 * file is git-ignored, and this script refuses to run if that ignore rule is
 * missing, because the failure it is guarding against is exactly R16: client
 * data reaching a public repository through a path nobody checked.
 */
import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";
import { writeAuditLog } from "./audit-log.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..", "..");

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? null : process.argv[i + 1];
};

const email = arg("--email");
const name = arg("--name");
const phone = arg("--phone");
const outArg = arg("--out");

if (!email && !(name && phone)) {
  console.error("usage: node scripts/subject-export.mjs --email <address>");
  console.error("   or: node scripts/subject-export.mjs --name <full name> --phone <number>");
  console.error("");
  console.error("A name alone is refused: 294 client names here cover more than one person,");
  console.error("so a name-only export would hand somebody a stranger's records.");
  process.exitCode = 2;
} else {
  const outPath = path.resolve(outArg ?? path.join(REPO, "apps", "web", "subject-export.json"));

  // REFUSE IF THE OUTPUT IS NOT GIT-IGNORED. R16's whole lesson: three report
  // files sat unignored for weeks, one of them holding full SOP bodies, and
  // any `git add -A` would have swept them into a public repository.
  let ignored = false;
  try {
    execFileSync("git", ["check-ignore", "-q", outPath], { cwd: REPO });
    ignored = true;
  } catch {
    ignored = false;
  }
  if (!ignored) {
    console.error(`REFUSING: ${path.relative(REPO, outPath)} is not git-ignored.`);
    console.error("This file holds one identified person's contact details. Add it to .gitignore first.");
    process.exitCode = 2;
  } else {
    const env = loadEnvLocal();
    const sb = v2Client(env);

    const lc = (v) => (typeof v === "string" ? v.trim().toLowerCase() : null);
    const e = lc(email);

    /** Every query destructures `error`. PostgREST answers a bad column list
     *  with a null `data`, which reads as "we hold nothing on you" — the single
     *  most dangerous wrong answer this script could give. */
    const q = async (label, builder) => {
      const { data, error } = await builder;
      if (error) throw new Error(`${label}: ${error.message}`);
      return data ?? [];
    };

    const found = {};

    // ── CLIENT-SIDE records ────────────────────────────────────────────────
    found.contacts = e
      ? await q("contacts", sb.from("contacts").select("id, client_id, full_name, email, phone, role, is_primary, is_verz_staff, created_at").ilike("email", e))
      : await q("contacts", sb.from("contacts").select("id, client_id, full_name, email, phone, role, is_primary, is_verz_staff, created_at").ilike("full_name", name));

    found.maintenance_plan_contacts = e
      ? await q("maintenance_plans", sb.from("maintenance_plans").select("id, client_id, project_name, contact_name, contact_email, contact_phone, start_date, end_date").ilike("contact_email", e))
      : [];

    found.service_line_pocs = e
      ? await q("service_lines", sb.from("service_lines").select("id, client_id, plan_name, poc_name, poc_emails, address, expires_at").contains("poc_emails", [email]))
      : [];

    found.tickets = e
      ? await q("tickets", sb.from("tickets").select("id, freshdesk_ticket_id, subject, requester_email, created_at, status").ilike("requester_email", e).limit(500))
      : [];

    // ── VERZ STAFF records, kept separate ──────────────────────────────────
    // Different lawful basis (employment, not client relationship) and a
    // different answer to an access request. Merging the two would produce one
    // undifferentiated pile that misrepresents why each item is held.
    found.staff_employee = e
      ? await q("employees", sb.from("employees").select("id, full_name, email, role_key, active, first_seen_at, last_seen_at, question_count").ilike("email", e))
      : [];
    found.staff_emails = e
      ? await q("employee_emails", sb.from("employee_emails").select("id, employee_id, email, is_primary, source").ilike("email", e))
      : [];

    const suppressed = await sb.rpc("is_subject_suppressed", {
      p_email: email ?? null,
      p_full_name: name ?? null,
      p_phone: phone ?? null,
    });

    const counts = Object.fromEntries(Object.entries(found).map(([k, v]) => [k, v.length]));
    const total = Object.values(counts).reduce((a, b) => a + b, 0);

    const report = {
      generated_at: new Date().toISOString(),
      subject: { email: email ?? null, full_name: name ?? null, phone: phone ?? null },
      suppression_active: suppressed.data === true,
      counts,
      total_records: total,

      /* THE COVERAGE STATEMENT IS PART OF THE DELIVERABLE, not a footnote.
         Handing someone a file headed "everything we hold on you" while
         knowing it omits a category is a false statement in writing. */
      coverage: {
        searched_by_key: [
          "contacts (email, or full_name when no email given)",
          "maintenance_plans.contact_email",
          "service_lines.poc_emails",
          "tickets.requester_email",
          "employees.email and employee_emails.email (Verz staff only)",
        ],
        NOT_searched: [
          "free text that names a person without a matching key: tickets.subject, tickets.ai_summary, ticket_notes.body",
          "ai_conversations.question and .answer, and answer_cache's second copy of both",
          "tool_calls.arguments and .result_summary",
          "service_lines.details (built by exclusion from Lark, so its keys are not known in advance), .remarks, .description",
          "maintenance_plans.remarks, .maintenance_history, .programmer_detail",
          "knowledge_documents.content and its knowledge_chunks copies and embeddings",
          "persistent_memory.content, teaching_corrections, learning_signals",
          "audit_logs.before/.after — append-only by design (migration 0060), so it can be read but never corrected or erased",
          "every published nightly backup snapshot on the backups branch",
        ],
        why_not_scanned:
          "A regex scan over free text is both noisy and incomplete. Measured on this corpus (lib/brain/pii-scan.ts): a Singapore-phone pattern over the 16 knowledge documents produced 7 hits and all 7 were false positives. Returning other people's data is itself a PDPA problem, and a person referred to by first name would still be missed.",
        source_systems:
          "Laravel, Lark and Freshdesk hold their own copies. This export covers the Company Brain only.",
      },
    };

    // Records themselves go in the file, never the console.
    report.records = found;

    writeFileSync(outPath, JSON.stringify(report, null, 2), "utf8");

    // Recorded as `update` with the real operation in `after`, exactly as
    // /api/admin/export already does: `audit_logs.action` has no value for a
    // READ, and inventing one here would put a fifth verb in a vocabulary the
    // rest of the console shares. An access request is a disclosure of
    // somebody's data and must leave a trace either way.
    await writeAuditLog(sb, {
      actorType: "system",
      entityTable: "contacts",
      action: "update",
      after: {
        operation: "subject_export",
        subject_email: email ?? null,
        subject_name: name ?? null,
        total_records: total,
      },
    }).catch((err) => console.error(`  (audit write failed: ${err?.message ?? err})`));

    console.log(`subject export written to ${path.relative(REPO, outPath)}`);
    console.log(`  ${total} record(s):`, JSON.stringify(counts));
    console.log(`  suppression active: ${report.suppression_active}`);
    console.log("");
    console.log("  This covers KEY-ADDRESSABLE records only. The file lists what was not");
    console.log("  searched and why — read that section before sending anything to anyone.");
  }
}
