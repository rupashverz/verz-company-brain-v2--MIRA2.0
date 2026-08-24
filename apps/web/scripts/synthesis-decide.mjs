#!/usr/bin/env node
/**
 * RECORD A HUMAN'S DECISION ON A SYNTHESIS CANDIDATE — ROADMAP 16.E.6.
 *
 *   npm run synthesis:decide                                    # list what is pending
 *   npm run synthesis:decide -- --shape "down website" --approve --by rupash@verzdesign.com
 *   npm run synthesis:decide -- --shape "alert found problems wordfence" --reject \
 *       --note "Wordfence alerts are machine mail classify.ts does not catch yet"
 *
 * ── WHY A SCRIPT AND NOT A BUTTON ───────────────────────────────────────────
 *
 * Every write in the admin console goes through `app/api/admin/*`, and
 * `evals/admin-authorization.mjs` finds those routes by WALKING THE DIRECTORY —
 * so a route is checked for `requireAdminApi` because it exists, not because
 * somebody added it to a list. That is the whole design of that eval: the bug
 * class is omission, so the test is about omission too.
 *
 * A write path added anywhere else — a server action, a page-local handler — is
 * a write path that check cannot see. `/admin/synthesis` is therefore read-only
 * and this script is the decision path; the console route is named in the
 * roadmap as the follow-up. Rupash's own preference points the same way: run the
 * command, do not hand the work to a browser step.
 *
 * ── IT REFUSES RATHER THAN GUESSES, IN THREE PLACES ─────────────────────────
 *
 *  - A `--shape` matching more than one candidate is refused with the matches
 *    printed. Approving the wrong shape authorises the wrong fetch.
 *  - A `--by` email that resolves to no employee is refused. Recording `null`
 *    after a typo would leave a decision with no author while reading as though
 *    it had one.
 *  - It only ever touches the LATEST run. A decision written onto an older run
 *    would not be carried forward by the seeder and would look like it had been
 *    ignored.
 */
import { pathToFileURL } from "node:url";
import { v2Client, loadEnvLocal } from "./corpus-measure.mjs";
import { writeAuditLog } from "./audit-log.mjs";

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : fallback;
}

async function main() {
  const sb = v2Client(loadEnvLocal());

  const { data: runs, error: runError } = await sb
    .from("synthesis_runs")
    .select("id, measured_at, selector_version, candidates")
    .order("measured_at", { ascending: false })
    .limit(1);
  if (runError) {
    if (/does not exist|could not find the (table|relation)/i.test(runError.message)) {
      console.error("synthesis_runs does not exist. Apply supabase/migrations/0124_ticket_synthesis.sql, then npm run synthesis:seed.");
      process.exit(2);
    }
    throw new Error(`synthesis_runs: ${runError.message}`);
  }
  const run = (runs ?? [])[0];
  if (!run) {
    console.error("No run to decide on. Run npm run synthesis:seed first.");
    process.exit(2);
  }

  const shape = arg("shape");
  const approve = process.argv.includes("--approve");
  const reject = process.argv.includes("--reject");

  const { data: all, error } = await sb
    .from("synthesis_candidates")
    .select("id, shape_key, label, ticket_count, distinct_clients, distinct_sender_domains, status, sample_freshdesk_ids")
    .eq("run_id", run.id)
    .order("ticket_count", { ascending: false });
  if (error) throw new Error(`synthesis_candidates: ${error.message}`);

  if (!shape) {
    const pending = (all ?? []).filter((c) => c.status === "pending");
    console.log(`\nrun ${run.id}, selector ${run.selector_version}, ${all.length} candidates, ${pending.length} pending\n`);
    for (const c of pending) {
      console.log(
        `  ${String(c.ticket_count).padStart(4)} tickets  ${String(c.distinct_clients).padStart(3)}cl ` +
          `${String(c.distinct_sender_domains).padStart(3)}dom  ${(c.sample_freshdesk_ids ?? []).length} bodies  "${c.shape_key}"`
      );
      console.log(`        e.g. ${String(c.label).slice(0, 100)}`);
    }
    console.log(`\nDecide with: npm run synthesis:decide -- --shape "<shape>" --approve|--reject [--note "..."] [--by <email>]\n`);
    return;
  }

  if (approve === reject) {
    console.error("Pass exactly one of --approve or --reject.");
    process.exit(2);
  }

  // An EXACT shape key wins outright. Without this, a full key that happens to
  // be a substring of a longer one ("update website" inside "update website
  // wordpress") would be refused as ambiguous even though the operator typed
  // the whole thing — a refusal that reads like a bug in the matcher.
  const exact = (all ?? []).filter((c) => c.shape_key === shape);
  const matches = exact.length === 1 ? exact : (all ?? []).filter((c) => c.shape_key.includes(shape));
  if (matches.length === 0) {
    console.error(`No candidate on run ${run.id} matches ${JSON.stringify(shape)}.`);
    process.exit(2);
  }
  if (matches.length > 1) {
    console.error(`${JSON.stringify(shape)} matches ${matches.length} candidates. Refusing to guess:`);
    for (const c of matches) console.error(`  "${c.shape_key}"  (${c.ticket_count} tickets)`);
    process.exit(2);
  }
  const candidate = matches[0];

  let decidedBy = null;
  const by = arg("by");
  if (by) {
    const { data: people, error: peopleError } = await sb.from("employees").select("id, full_name, email").ilike("email", by);
    if (peopleError) throw new Error(`employees: ${peopleError.message}`);
    if (!people || people.length !== 1) {
      console.error(`--by ${by} resolved to ${people?.length ?? 0} employees. Refusing: a decision with no author that reads as though it has one is worse than no decision.`);
      process.exit(2);
    }
    decidedBy = people[0].id;
    console.log(`decided by ${people[0].full_name} <${people[0].email}>`);
  }

  const status = approve ? "approved" : "rejected";
  const before = { status: candidate.status };
  const { error: updateError } = await sb
    .from("synthesis_candidates")
    .update({
      status,
      decided_by: decidedBy,
      decided_at: new Date().toISOString(),
      decision_note: arg("note"),
    })
    .eq("id", candidate.id);
  if (updateError) throw new Error(`update synthesis_candidates: ${updateError.message}`);

  await writeAuditLog(sb, {
    actorType: decidedBy ? "employee" : "system",
    actorId: decidedBy,
    entityTable: "synthesis_candidates",
    entityId: candidate.id,
    action: "update",
    before,
    after: { status },
    metadata: {
      roadmap: "16.E.6",
      shape_key: candidate.shape_key,
      ticket_count: candidate.ticket_count,
      // What the approval actually authorises, recorded with it.
      bodies_authorised: (candidate.sample_freshdesk_ids ?? []).length,
      note: arg("note"),
    },
  });

  console.log(
    `\n${status}: "${candidate.shape_key}" — ${candidate.ticket_count} tickets, ` +
      `${(candidate.sample_freshdesk_ids ?? []).length} Freshdesk bodies ${approve ? "authorised" : "NOT authorised"}.`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
