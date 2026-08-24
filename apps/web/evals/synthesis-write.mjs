#!/usr/bin/env node
/**
 * DOES THE WRITER ACTUALLY WORK, END TO END, WITHOUT LEAVING ANYTHING BEHIND?
 * — ROADMAP 16.E.6 (the writer) / 16.E.7 (audience scoping).
 *
 *   npm run eval:synthesis-write
 *   npm run eval:synthesis-write -- --offline   # pure checks + the gate only
 *
 * ── WHY THIS IS A CONSTRUCTED CASE, NOT A REAL CANDIDATE ─────────────────────
 *
 * `synthesis_runs` holds zero rows in the live database as of this writing —
 * nothing has been approved by a human yet, and this file must not be the
 * thing that makes that happen. So it builds its OWN run and candidate,
 * labelled `TEST-PROOF-…` throughout, referencing REAL Freshdesk ticket ids
 * (28957 — the same money-bearing ticket `evals/synthesis-redaction.mjs`
 * already uses — plus two more pulled live from `v_ticket_corpus`) so the
 * proof exercises real fetches and real redaction rather than fixtures written
 * to pass. Approving this candidate approves a TEST FIXTURE this file made
 * seconds earlier, not a real cluster standing in for Rupash's review.
 *
 * ── SELF-CLEANING, ALWAYS, EVEN ON FAILURE ───────────────────────────────────
 *
 * Everything written — the run, the candidate, the knowledge_documents row —
 * is deleted in a `finally` block, and the cleanup is then PROVEN by re-
 * querying for it rather than trusted because the delete call returned no
 * error (CP8's lesson: an empty result proves nothing you didn't check for).
 * `retrieval-probe.mjs` uses a rolled-back transaction for the equivalent
 * proof in 0126; that mechanism is not available to a plain supabase-js
 * client here, so this is delete-then-verify instead — slower to trust on
 * paper, which is exactly why D21-D23 exist rather than assuming it worked.
 *
 * ── WHAT "END TO END" MEANS HERE ─────────────────────────────────────────────
 *
 * Every assertion about the written document is made TWICE where it matters:
 * once against the in-memory row `synthesizeCandidate()` built, and once
 * again after reading it back from `knowledge_documents` (D15-D17) — the same
 * discipline `assertNoMoney`/`assertNoSecrets` already apply by re-scanning
 * the FINAL text rather than trusting the redactor's own account of itself.
 * And 16.E.7's actual claim — a non-Maintenance employee cannot see this
 * document — is checked against the real `department_row_visible()` RPC
 * (0123), not asserted from reading the SQL.
 */
import { v2Client, loadEnvLocal } from "../scripts/corpus-measure.mjs";
import {
  synthesizeCandidate,
  writeDocument,
  markCandidateSynthesized,
  buildSynthesisDraft,
  excerpt,
  matchCandidate,
} from "../scripts/synthesis-write.mjs";
import { findMoney } from "../lib/brain/synthesis-redact.ts";
import { findPii } from "../lib/brain/pii-scan.ts";

const OFFLINE = process.argv.includes("--offline");
/** Same anchor evals/synthesis-redaction.mjs uses: real, resolved, quotes SGD 1,308.00. */
const MONEY_TICKET = "28957";
const TEST_PREFIX = "TEST-PROOF-eval-synthesis-write";

let failures = 0;
let checks = 0;
function check(ok, label, detail) {
  checks++;
  if (ok) console.log(`  ok    ${label}`);
  else {
    failures++;
    console.log(`  FAIL  ${label}${detail ? `\n        ${String(detail).slice(0, 300)}` : ""}`);
  }
}

// ---------------------------------------------------------------------------
console.log("\nPURE CHECKS — no I/O, always run");

{
  const draft = buildSynthesisDraft(
    {
      shape_key: "test shape",
      label: "Test shape",
      ticket_count: 7,
      distinct_clients: 3,
      distinct_sender_domains: 4,
      first_seen: "2026-01-01",
      last_seen: "2026-02-01",
    },
    [{ freshdeskId: "1", subject: "Example", text: "Body text here." }]
  );
  check(draft.title.includes("Test shape"), "buildSynthesisDraft: title carries the candidate label");
  check(draft.content.includes("recurs 7 time"), "buildSynthesisDraft: content states the recurrence count");
  check(draft.content.includes("Ticket 1"), "buildSynthesisDraft: content includes the sampled ticket");
  check(draft.context.candidate.shape_key === "test shape", "buildSynthesisDraft: context carries the candidate metadata");
}
{
  const long = "word ".repeat(200);
  const cut = excerpt(long, 50);
  check(cut.length <= 51, "excerpt: respects the max length", `length ${cut.length}`);
  check(cut.endsWith("…"), "excerpt: marks a truncation");
  check(excerpt("short", 50) === "short", "excerpt: leaves short text untouched");
}
{
  const candidates = [
    { shape_key: "website down error", id: "a" },
    { shape_key: "website down", id: "b" },
  ];
  let threw = null;
  try {
    matchCandidate(candidates, "website down");
  } catch (e) {
    threw = e;
  }
  check(threw === null, "matchCandidate: an exact shape_key match wins outright even though it is also a substring of another");
}
{
  // Neither candidate's shape_key EQUALS "xa" — both merely contain it — so the
  // exact-match-wins rule cannot resolve this one and it must refuse.
  let threw = null;
  try {
    matchCandidate([{ shape_key: "xab" }, { shape_key: "xac" }], "xa");
  } catch (e) {
    threw = e;
  }
  check(threw !== null && /matches 2 candidates/.test(threw.message), "matchCandidate: an ambiguous substring refuses rather than guesses", threw?.message);
}

// ---------------------------------------------------------------------------
console.log("\nTHE GATE REFUSES BEFORE ANY FETCH — no live connection touched");

for (const status of ["pending", "rejected"]) {
  let threw = null;
  try {
    await synthesizeCandidate(null, null, { status, shape_key: `TEST-${status}` }, {});
  } catch (e) {
    threw = e;
  }
  check(
    threw !== null && /not approved/.test(threw.message),
    `synthesizeCandidate refuses a '${status}' candidate before touching sb or env`,
    threw?.message
  );
}
{
  let threw = null;
  try {
    await synthesizeCandidate(
      null,
      null,
      { status: "approved", shape_key: "TEST-already-done", synthesized_document_id: "11111111-1111-1111-1111-111111111111" },
      {}
    );
  } catch (e) {
    threw = e;
  }
  check(threw !== null && /already synthesized/.test(threw.message), "synthesizeCandidate refuses to re-synthesize without --force", threw?.message);
}

// `v2Client` throws synchronously on a missing URL — correct for a script
// that needs the database, wrong for a suite that must survive `npm run
// gate`'s credential-free CI environment. Checked here, before the OFFLINE
// branch's own early exit would otherwise be the only thing standing between
// this and a crash — the exact bug class found and fixed repeatedly across
// this session's other evals (department-gate.mjs, check-sources-drift.mjs,
// reasoner-conformance.mjs).
const envForCredCheck = OFFLINE ? null : loadEnvLocal();
const HAS_CREDENTIALS = OFFLINE || Boolean(envForCredCheck?.NEXT_PUBLIC_SUPABASE_URL && envForCredCheck?.SUPABASE_SERVICE_ROLE_KEY);

if (OFFLINE) {
  console.log("\n--offline: the live end-to-end proof is SKIPPED, not simulated.");
  console.log(`\n${checks - failures}/${checks} checks passed (offline)`);
  if (failures) process.exitCode = 1;
} else if (!HAS_CREDENTIALS) {
  console.log("\nSKIPPED — no Supabase credentials in this environment (expected in CI).");
  console.log("The live end-to-end proof was not run. Not an error: reporting it as a pass would be");
  console.log("the vacuous corroboration CP8 names.");
  console.log(`\n${checks - failures}/${checks} checks passed (credential-free)`);
  if (failures) process.exitCode = 1;
} else {
  // -------------------------------------------------------------------------
  console.log("\nEND-TO-END, LIVE: A CONSTRUCTED CANDIDATE OVER REAL FRESHDESK DATA");
  console.log(
    "  Synthetic run+candidate, clearly labelled, referencing real ticket 28957 (money-bearing) plus real\n" +
      "  recent resolved tickets pulled live. Approved by this fixture's own setup, not by a human reviewing\n" +
      "  a real cluster. Everything written here is deleted in the cleanup step below."
  );

  const env = envForCredCheck;
  const sb = v2Client(env);
  const shapeKey = `${TEST_PREFIX}-${Date.now()}`;

  let testRunId = null;
  let testCandidateId = null;
  let testDocumentId = null;

  try {
    try {
      const { data: extra, error: extraErr } = await sb
        .from("v_ticket_corpus")
        .select("freshdesk_ticket_id")
        .neq("freshdesk_ticket_id", MONEY_TICKET)
        .order("created_at", { ascending: false })
        .limit(2);
      if (extraErr) throw new Error(`v_ticket_corpus: ${extraErr.message}`);
      const sampleIds = [MONEY_TICKET, ...(extra ?? []).map((r) => r.freshdesk_ticket_id)];
      console.log(`  sample Freshdesk ids: ${sampleIds.join(", ")}`);

      const { data: run, error: runErr } = await sb
        .from("synthesis_runs")
        .insert({
          corpus_rows: 1,
          knowledge_documents: 0,
          excluded: {},
          excluded_total: 0,
          kept_rows: 1,
          clusters: 1,
          singletons: 0,
          candidates: 1,
          candidate_tickets: sampleIds.length,
          sampled_fetches: sampleIds.length,
          params: {},
          selector_version: "TEST-PROOF",
          notes: `Constructed by evals/synthesis-write.mjs at ${new Date().toISOString()} to prove the writer end-to-end. Deleted at the end of the same run.`,
        })
        .select("id")
        .single();
      if (runErr) throw new Error(`insert synthesis_runs: ${runErr.message}`);
      testRunId = run.id;
      check(!!testRunId, "D0 · a synthetic synthesis_runs row was created for this proof");

      const { data: candidate, error: candErr } = await sb
        .from("synthesis_candidates")
        .insert({
          run_id: testRunId,
          shape_key: shapeKey,
          label: "TEST PROOF — constructed candidate, not a real cluster",
          ticket_count: sampleIds.length,
          distinct_clients: 0,
          distinct_sender_domains: sampleIds.length,
          sample_freshdesk_ids: sampleIds,
          sample_subjects: [],
          status: "approved",
          decision_note: "Approved by this eval's own fixture setup, not by a human reviewing a real cluster.",
        })
        .select("*")
        .single();
      if (candErr) throw new Error(`insert synthesis_candidates: ${candErr.message}`);
      testCandidateId = candidate.id;
      check(candidate.status === "approved", "D1 · the constructed candidate is approved (by the fixture, not a real reviewer)");

      const result = await synthesizeCandidate(sb, env, candidate, {});
      check(result.fetched.length > 0, "D2 · at least one real Freshdesk body was fetched", `fetched ${result.fetched.length}/${sampleIds.length}`);
      check(result.fetched.some((t) => t.freshdeskId === MONEY_TICKET), "D3 · the money-bearing ticket was among those fetched");

      check(findMoney(result.row.content).length === 0, "D4 · no money survives in the row about to be written", result.row.content.slice(0, 300));
      check(!result.row.content.includes("1,308.00"), "D5 · the exact known figure is gone");
      check(result.redacted.removed.length > 0, `D6 · the redaction pass actually removed something (${result.redacted.removed.length})`);
      check(result.row.department_key === "maintenance", "D7 · department_key is maintenance");
      check(result.row.shared_at === null, "D8 · shared_at is null — an agent write is not a publication");
      check(result.row.doc_type === "synthesis", "D9 · doc_type marks this as synthesized, not sop/policy/manual");
      check(result.row.tags.includes("agent-generated"), "D10 · tagged agent-generated");
      check(result.row.content.startsWith("**AGENT-GENERATED"), "D11 · the banner is the first thing a reader sees");
      check(
        /truth rank 4/i.test(result.row.content) && /agent_synthesis/.test(result.row.content),
        "D12 · the banner names the actual truth-hierarchy row (0125), not an invented convention"
      );

      testDocumentId = await writeDocument(sb, result.row);
      check(!!testDocumentId, "D13 · the document was actually written to knowledge_documents");

      const secondId = await writeDocument(sb, result.row);
      check(secondId === testDocumentId, "D14 · writing the same candidate twice upserts one row, not two — (source, source_url) idempotency (0052)");

      const bookkept = await markCandidateSynthesized(sb, testCandidateId, testDocumentId);
      console.log(`  candidate bookkeeping ${bookkept ? "recorded" : "SKIPPED — migration 0139 not applied to this database yet"}`);

      const { data: written, error: readErr } = await sb
        .from("knowledge_documents")
        .select("id, title, content, department_key, shared_at, doc_type, source, source_url, tags, pii_verdict")
        .eq("id", testDocumentId)
        .single();
      if (readErr) throw new Error(`read back knowledge_documents: ${readErr.message}`);
      check(
        findMoney(`${written.title} ${written.content}`).length === 0,
        "D15 · re-read from the DATABASE, not the in-memory object: no money survives"
      );
      check(
        findPii(`${written.title} ${written.content}`).filter((h) => h.family === "secret").length === 0,
        "D16 · re-read from the database: no secret survives either"
      );
      check(
        written.department_key === "maintenance" && written.shared_at === null,
        "D17 · the row actually stored carries the scoping this proof expects, not just the pre-write object"
      );

      // ---- 16.E.7's actual claim, against the real RPC ---------------------
      const { data: maintRows, error: mdErr } = await sb.from("employee_departments").select("employee_id").eq("department_key", "maintenance");
      if (mdErr) throw new Error(`employee_departments: ${mdErr.message}`);
      const maintSet = new Set((maintRows ?? []).map((r) => r.employee_id));
      const maintenanceEmployeeId = [...maintSet][0] ?? null;

      const { data: allEmp, error: aeErr } = await sb.from("employees").select("id").eq("active", true).limit(50);
      if (aeErr) throw new Error(`employees: ${aeErr.message}`);
      const outsiderId = (allEmp ?? []).map((e) => e.id).find((id) => !maintSet.has(id)) ?? null;

      if (maintenanceEmployeeId) {
        const { data: visibleToMaint, error: rpcErr1 } = await sb.rpc("department_row_visible", {
          p_employee_id: maintenanceEmployeeId,
          p_department_key: written.department_key,
          p_shared_at: written.shared_at,
        });
        if (rpcErr1) throw new Error(`department_row_visible (maintenance): ${rpcErr1.message}`);
        check(visibleToMaint === true, "D18 · department_row_visible(): a real Maintenance employee CAN see the unpublished document");
      } else {
        check(false, "D18 · a maintenance-department employee exists to test the positive case", "employee_departments has no maintenance row");
      }

      if (outsiderId) {
        const { data: visibleToOutsider, error: rpcErr2 } = await sb.rpc("department_row_visible", {
          p_employee_id: outsiderId,
          p_department_key: written.department_key,
          p_shared_at: written.shared_at,
        });
        if (rpcErr2) throw new Error(`department_row_visible (outsider): ${rpcErr2.message}`);
        check(visibleToOutsider === false, "D19 · a real NON-Maintenance employee CANNOT see it — 16.E.7's actual claim, not just the schema");
      } else {
        check(false, "D19 · a non-Maintenance employee exists to test the negative case", "no outsider found among the first 50 active employees");
      }

      const { data: visibleToNobody, error: rpcErr3 } = await sb.rpc("department_row_visible", {
        p_employee_id: null,
        p_department_key: written.department_key,
        p_shared_at: written.shared_at,
      });
      if (rpcErr3) throw new Error(`department_row_visible (null): ${rpcErr3.message}`);
      check(visibleToNobody === false, "D20 · an unidentified caller (MIRA today, per 0126's own gap) cannot see it either — the fail-closed default");
    } finally {
      console.log("\nCLEANUP — deleting every row this proof created");
      if (testDocumentId) {
        const { error } = await sb.from("knowledge_documents").delete().eq("id", testDocumentId);
        console.log(`  knowledge_documents ${testDocumentId}: ${error ? `FAILED — ${error.message}` : "deleted"}`);
      }
      if (testCandidateId) {
        const { error } = await sb.from("synthesis_candidates").delete().eq("id", testCandidateId);
        console.log(`  synthesis_candidates ${testCandidateId}: ${error ? `FAILED — ${error.message}` : "deleted"}`);
      }
      if (testRunId) {
        const { error } = await sb.from("synthesis_runs").delete().eq("id", testRunId);
        console.log(`  synthesis_runs ${testRunId}: ${error ? `FAILED — ${error.message}` : "deleted"}`);
      }

      const { count: leftoverRuns } = await sb.from("synthesis_runs").select("*", { count: "exact", head: true }).eq("selector_version", "TEST-PROOF");
      const { count: leftoverCandidates } = await sb
        .from("synthesis_candidates")
        .select("*", { count: "exact", head: true })
        .ilike("shape_key", `${TEST_PREFIX}%`);
      const { count: leftoverDocs } = await sb
        .from("knowledge_documents")
        .select("*", { count: "exact", head: true })
        .eq("source", "ticket_synthesis")
        .ilike("source_url", `%${testCandidateId}%`);
      check(leftoverRuns === 0, "D21 · zero TEST-PROOF synthesis_runs rows remain");
      check(leftoverCandidates === 0, "D22 · zero TEST-PROOF synthesis_candidates rows remain");
      check(leftoverDocs === 0, "D23 · zero knowledge_documents rows from this proof remain");
    }
  } catch (e) {
    failures++;
    checks++;
    console.log(`  FAIL  live proof threw: ${e.message}`);
  }

  console.log(`\n${checks - failures}/${checks} checks passed`);
  if (failures) process.exitCode = 1;
}
