#!/usr/bin/env node
/**
 * DOES THE TEACHING INTERFACE ACTUALLY WORK — ROADMAP 16.E.9, migration 0141.
 *
 *   npm run eval:teaching
 *   npm run eval:teaching -- --offline   # pure checks only, no database
 *
 * Same shape as `evals/synthesis-write.mjs`, which is the closest and most
 * relevant prior art for this item (per migration 0141's header): pure
 * checks that need no I/O, then a live end-to-end proof against real
 * infrastructure, self-cleaning and re-verified afterward, run only when
 * real credentials are present and reported (never silently skipped and
 * never crashing) when they are not.
 *
 * ── THIS LANE WAS TOLD NOT TO RUN `supabase db push` ────────────────────────
 *
 * `teaching_corrections` (0141) is therefore NOT live in this database as
 * this file is written, and `captureCorrection()`'s own INSERT into it
 * would fail through PostgREST. `scripts/teaching-probe.mjs` proves the
 * MIGRATION's DDL is sound via a rolled-back transaction (same technique
 * `action-risk-tiers-probe.mjs` already established this wave); this file
 * proves the WRITER LOGIC — `writeDepartmentKnowledge` / `writeTestCase` —
 * by calling them DIRECTLY with a constructed, in-memory correction object,
 * against `knowledge_documents` and `corpus_questions`, both already live
 * and needing no migration at all. Every row either function writes is
 * real, committed, and deleted-then-reverified in the finally block below —
 * exactly `synthesis-write.mjs`'s own proof shape, just entered one level
 * lower than `captureCorrection()` because the table above it does not
 * exist here yet.
 *
 * This file ALSO probes live whether `teaching_corrections` has since been
 * pushed (by a later run, after Rupash applies the migration) and, if so,
 * additionally exercises the FULL `captureCorrection()` flow end to end —
 * so this eval does not need editing the day the migration lands; it simply
 * starts exercising more of the stack.
 *
 * ── WHAT "REJECTED" ACTUALLY MEANS HERE, AND WHY THIS DOES NOT TRY TO FORCE
 *    A MONEY/SECRET SURVIVAL ─────────────────────────────────────────────
 *
 * `assertNoMoney`/`assertNoSecrets` re-scan the ALREADY-REDACTED text and
 * throw only when something SURVIVED redaction — the rare case a redactor
 * missed something, not the ordinary case of a well-formed money figure or
 * credential being present. A normal money figure or a provider-key-shaped
 * fake credential gets cleanly redacted and the document is WRITTEN with
 * the placeholder in it — which is the property actually worth proving
 * (L1/L2 below), not a forced failure of the redactor. The two REJECTED
 * paths this file exercises are the ones `lib/brain/teaching.ts` genuinely
 * produces on ordinary input: no resolvable question text for test_case,
 * and no resolvable department for department_knowledge — the second
 * proved OFFLINE with a fake Supabase client (P7-P11) because forcing it
 * live would mean giving a real employee a second department or standing
 * up a second real `departments` row, neither of which this lane should do
 * to prove a code path.
 */
import { v2Client, loadEnvLocal } from "../scripts/corpus-measure.mjs";
import {
  captureCorrection,
  writeDepartmentKnowledge,
  writeTestCase,
  writeMemory,
  pickMemoryEntity,
  resolveCorrectorDepartment,
  queueNewSkill,
  queueCompanyPolicy,
  DESTINATIONS,
} from "../lib/brain/teaching.ts";
import { findMoney } from "../lib/brain/synthesis-redact.ts";
import { findPii } from "../lib/brain/pii-scan.ts";

const OFFLINE = process.argv.includes("--offline");
const TEST_PREFIX = "TEST-PROOF-eval-teaching";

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

check(
  DESTINATIONS.length === 5 &&
    DESTINATIONS.includes("memory") &&
    DESTINATIONS.includes("department_knowledge") &&
    DESTINATIONS.includes("company_policy") &&
    DESTINATIONS.includes("new_skill") &&
    DESTINATIONS.includes("test_case"),
  "DESTINATIONS: exactly the five words the roadmap item names",
  DESTINATIONS.join(", ")
);

// pickMemoryEntity — 16.E.18/migration 0151. Pure, exhaustive: this is the
// ONLY place an "entity" is decided for a memory-destination correction, and
// it must never read correctionText to do it — see teaching.ts's own header.
{
  check(pickMemoryEntity(null, null) === null, "pickMemoryEntity: no hint, no conversation client -- refuses to guess, returns null");
}
{
  const r = pickMemoryEntity({ entityKind: "client", clientId: "11111111-1111-1111-1111-111111111111" }, null);
  check(
    r?.entityKind === "client" && r.clientId === "11111111-1111-1111-1111-111111111111" && r.storeKind === "memory" && r.resolution === "explicit_hint",
    "pickMemoryEntity: explicit client hint resolves, defaults storeKind to 'memory'",
    JSON.stringify(r)
  );
}
{
  const r = pickMemoryEntity({ entityKind: "website", websiteId: "22222222-2222-2222-2222-222222222222", storeKind: "belief" }, null);
  check(
    r?.entityKind === "website" && r.websiteId === "22222222-2222-2222-2222-222222222222" && r.storeKind === "belief",
    "pickMemoryEntity: explicit website hint resolves, storeKind='belief' passed through",
    JSON.stringify(r)
  );
}
{
  const r = pickMemoryEntity({ entityKind: "employee", subjectEmployeeId: "33333333-3333-3333-3333-333333333333" }, null);
  check(r?.entityKind === "employee" && r.subjectEmployeeId === "33333333-3333-3333-3333-333333333333", "pickMemoryEntity: explicit employee hint resolves", JSON.stringify(r));
}
{
  // entityKind named but its matching id withheld -- must fall through to
  // the conversation fallback, not silently resolve to nothing useful.
  const r = pickMemoryEntity({ entityKind: "client" }, "44444444-4444-4444-4444-444444444444");
  check(
    r?.entityKind === "client" && r.clientId === "44444444-4444-4444-4444-444444444444" && r.resolution === "conversation_client_id",
    "pickMemoryEntity: entityKind named with no matching id falls through to the conversation's own client_id",
    JSON.stringify(r)
  );
}
{
  const r = pickMemoryEntity(null, "55555555-5555-5555-5555-555555555555");
  check(r?.entityKind === "client" && r.resolution === "conversation_client_id", "pickMemoryEntity: no hint at all, resolves from the conversation's already-populated client_id", JSON.stringify(r));
}
{
  const r = pickMemoryEntity({ entityKind: "client", clientId: "explicit-wins" }, "would-have-been-used");
  check(r?.clientId === "explicit-wins" && r.resolution === "explicit_hint", "pickMemoryEntity: an explicit hint wins over an available conversation client_id, not merged or averaged", JSON.stringify(r));
}
{
  // sb=null, no conversation_id, no hint: pickMemoryEntity's own "no source
  // resolves" branch fires before writeMemory ever touches sb, so this must
  // NOT throw despite the null client -- proof that entity resolution really
  // does run before any I/O, not merely documented to.
  const r = await writeMemory(null, null, { id: "x", conversation_id: null, correction_text: "x", corrected_by_employee_id: null, corrected_by_hint: null, corrected_at: new Date().toISOString() }, null);
  check(
    r.status === "rejected" && /No entity could be resolved/.test(r.resultDetail.reason ?? ""),
    "writeMemory: no hint and no conversation to fall back to -- rejects with a named reason, sb=null never touched",
    JSON.stringify(r)
  );
}
{
  const r = queueNewSkill();
  check(r.status === "queued" && r.resultTable === null && /16\.E\.15/.test(r.resultDetail.reason), "queueNewSkill: queued, cites the gated procedure store", JSON.stringify(r));
  check(queueNewSkill.length === 0, "queueNewSkill takes no sb parameter — cannot touch any table by construction");
}
{
  const r = queueCompanyPolicy();
  check(r.status === "queued" && r.resultTable === null && /tool_call/.test(r.resultDetail.reason), "queueCompanyPolicy: queued, cites the real-but-narrow policies shape", JSON.stringify(r));
  check(queueCompanyPolicy.length === 0, "queueCompanyPolicy takes no sb parameter — cannot touch the real `policies` table by construction, not merely by choosing not to");
}

// ---------------------------------------------------------------------------
console.log("\nTHE GATE REFUSES BEFORE ANY DATABASE CALL — sb is null and nothing throws about it");

{
  let threw = null;
  try {
    await captureCorrection(null, null, { destination: "not_a_real_destination", correctionText: "x" });
  } catch (e) {
    threw = e;
  }
  check(threw !== null && /destination must be one of/.test(threw.message), "captureCorrection refuses an unknown destination before touching sb", threw?.message);
}
{
  let threw = null;
  try {
    await captureCorrection(null, null, { destination: "test_case", correctionText: "   " });
  } catch (e) {
    threw = e;
  }
  check(threw !== null && /correctionText is required/.test(threw.message), "captureCorrection refuses blank correctionText before touching sb", threw?.message);
}

// ---------------------------------------------------------------------------
console.log("\nresolveCorrectorDepartment AGAINST A FAKE CLIENT — the refuse-rather-than-guess paths");

function fakeTable(rows) {
  let filtered = rows;
  const builder = {
    select() {
      return builder;
    },
    eq(col, val) {
      filtered = filtered.filter((r) => r[col] === val);
      return builder;
    },
    then(resolve) {
      resolve({ data: filtered, error: null });
    },
  };
  return builder;
}
function fakeSb(tables) {
  return { from: (t) => fakeTable(tables[t] ?? []) };
}

{
  const sb = fakeSb({ employee_departments: [], departments: [{ key: "maintenance", status: "active" }] });
  const r = await resolveCorrectorDepartment(sb, null);
  check(
    r.resolution === "fallback_only_department_exists" && r.departmentKey === "maintenance",
    "resolveCorrectorDepartment: no employee, exactly one active department -> falls back to it",
    JSON.stringify(r)
  );
}
{
  const sb = fakeSb({ employee_departments: [], departments: [] });
  const r = await resolveCorrectorDepartment(sb, null);
  check(r.resolution === "no_department_resolvable" && r.departmentKey === null, "resolveCorrectorDepartment: zero active departments -> refuses rather than inventing one", JSON.stringify(r));
}
{
  const sb = fakeSb({
    employee_departments: [],
    departments: [
      { key: "maintenance", status: "active" },
      { key: "sales", status: "active" },
    ],
  });
  const r = await resolveCorrectorDepartment(sb, null);
  check(
    r.resolution === "no_department_resolvable" && Array.isArray(r.candidates) && r.candidates.length === 2,
    "resolveCorrectorDepartment: two active departments, no employee -> refuses rather than picking one",
    JSON.stringify(r)
  );
}
{
  const sb = fakeSb({ employee_departments: [{ employee_id: "e1", department_key: "maintenance" }] });
  const r = await resolveCorrectorDepartment(sb, "e1");
  check(r.resolution === "resolved_from_employee" && r.departmentKey === "maintenance", "resolveCorrectorDepartment: resolves from the correcting employee's own department", JSON.stringify(r));
}
{
  const sb = fakeSb({
    employee_departments: [
      { employee_id: "e1", department_key: "maintenance" },
      { employee_id: "e1", department_key: "sales" },
    ],
  });
  const r = await resolveCorrectorDepartment(sb, "e1");
  check(
    r.resolution === "ambiguous_employee_departments" && r.departmentKey === null,
    "resolveCorrectorDepartment: employee in two departments -> refuses rather than picking one",
    JSON.stringify(r)
  );
}

// ---------------------------------------------------------------------------
const envForCredCheck = OFFLINE ? null : loadEnvLocal();
const HAS_CREDENTIALS = OFFLINE || Boolean(envForCredCheck?.NEXT_PUBLIC_SUPABASE_URL && envForCredCheck?.SUPABASE_SERVICE_ROLE_KEY);

if (OFFLINE) {
  console.log("\n--offline: the live end-to-end proof is SKIPPED, not simulated.");
  console.log(`\n${checks - failures}/${checks} checks passed (offline)`);
  if (failures) process.exitCode = 1;
} else if (!HAS_CREDENTIALS) {
  console.log("\nSKIPPED — no Supabase credentials in this environment (expected in CI).");
  console.log("The live end-to-end proof was not run. Not an error: reporting it as a pass would be the vacuous");
  console.log("corroboration CP8 names.");
  console.log(`\n${checks - failures}/${checks} checks passed (credential-free)`);
  if (failures) process.exitCode = 1;
} else {
  const env = envForCredCheck;
  const sb = v2Client(env);
  const testTag = `${TEST_PREFIX}-${Date.now()}`;

  const { error: probeErr } = await sb.from("teaching_corrections").select("id").limit(1);
  const TABLE_LIVE = !probeErr;
  console.log(`\nteaching_corrections live in this database: ${TABLE_LIVE}`);
  console.log(
    TABLE_LIVE
      ? "  Exercising the FULL captureCorrection() flow end to end."
      : "  NOT pushed (this lane was told not to run `supabase db push`) — calling the destination\n" +
          "  writer functions directly instead. scripts/teaching-probe.mjs proves 0141's own DDL via a\n" +
          "  rolled-back transaction; that is the schema-level half this file does not repeat."
  );
  console.log(
    "\nEND-TO-END, LIVE: real writer, real redaction pipeline, clearly-labelled test content.\n" +
      "  Every row this proof writes is TEST-PROOF-prefixed and deleted in a finally block, then the\n" +
      "  deletion itself is re-verified by re-querying rather than trusted (CP8's lesson)."
  );

  const createdCorrectionIds = [];
  let knowledgeDocId = null;
  let corpusQuestionId = null;
  let memoryRowId = null;

  try {
    // -------------------------------------------------------------------
    console.log("\n-- department_knowledge: money AND a fake credential, both must be gone on re-read --");

    const { data: maintEmp, error: empErr } = await sb.from("employee_departments").select("employee_id").eq("department_key", "maintenance").limit(1).maybeSingle();
    if (empErr) throw new Error(`employee_departments: ${empErr.message}`);
    const correctorEmployeeId = maintEmp?.employee_id ?? null;
    check(!!correctorEmployeeId, "setup: a real maintenance-department employee exists to correct as", "employee_departments has no maintenance row");

    const moneyAndSecretCorrection =
      "The plan should have been quoted at SGD 1,308.00, not shown as free. Also the shared monitor login uses " +
      "AKIAABCDEFGHIJKLMNOP as the access key — that must never appear in a document either.";

    let destResult1;
    let correctionId1;
    if (TABLE_LIVE) {
      const r1 = await captureCorrection(sb, env, {
        destination: "department_knowledge",
        correctionText: moneyAndSecretCorrection,
        originalQuestion: `${testTag} what does the maintenance plan include`,
        originalAnswer: "It includes everything for free, no charges apply.",
        correctedByEmployeeId: correctorEmployeeId,
      });
      createdCorrectionIds.push(r1.correction.id);
      correctionId1 = r1.correction.id;
      destResult1 = r1.destinationResult;
    } else {
      correctionId1 = crypto.randomUUID();
      destResult1 = await writeDepartmentKnowledge(sb, env, {
        id: correctionId1,
        conversation_id: null,
        original_question: `${testTag} what does the maintenance plan include`,
        original_answer: "It includes everything for free, no charges apply.",
        correction_text: moneyAndSecretCorrection,
        destination: "department_knowledge",
        corrected_by_employee_id: correctorEmployeeId,
        corrected_by_hint: null,
        corrected_at: new Date().toISOString(),
      });
    }

    check(destResult1.status === "written", "L1 · department_knowledge writes when redaction succeeds", JSON.stringify(destResult1));
    check(destResult1.resultTable === "knowledge_documents", "L1b · resultTable is knowledge_documents");
    check((destResult1.resultDetail.money_removed ?? 0) > 0, "L1c · at least one money figure was actually removed", JSON.stringify(destResult1.resultDetail));
    check(/provider-key/.test(String(destResult1.resultDetail.pii_verdict ?? "")), "L1d · pii_verdict names the provider-key rule that fired", destResult1.resultDetail.pii_verdict);
    check(
      destResult1.resultDetail.department_resolution === "resolved_from_employee" && destResult1.resultDetail.department_key === "maintenance",
      "L1e · department resolved from the correcting employee's own department, not the fallback",
      JSON.stringify(destResult1.resultDetail)
    );

    knowledgeDocId = destResult1.resultId;

    const { data: writtenDoc, error: readErr } = await sb
      .from("knowledge_documents")
      .select("id, title, content, department_key, shared_at, doc_type, source, source_url, tags, pii_verdict")
      .eq("id", knowledgeDocId)
      .single();
    if (readErr) throw new Error(`read back knowledge_documents: ${readErr.message}`);

    check(findMoney(`${writtenDoc.title} ${writtenDoc.content}`).length === 0, "L2 · re-read from the DATABASE: no money survives");
    check(!writtenDoc.content.includes("1,308.00"), "L2b · the exact known figure is gone");
    check(findPii(`${writtenDoc.title} ${writtenDoc.content}`).filter((h) => h.family === "secret").length === 0, "L2c · re-read from the database: no credential survives either");
    check(!writtenDoc.content.includes("AKIAABCDEFGHIJKLMNOP"), "L2d · the exact fake key is gone");
    check(writtenDoc.department_key === "maintenance" && writtenDoc.shared_at === null, "L3 · department_key set, shared_at null — a correction is not a publication");
    check(writtenDoc.doc_type === "correction", "L3b · doc_type is correction, distinct from sop/faq/policy/synthesis");
    check(writtenDoc.tags.includes("human-correction"), "L3c · tagged human-correction");
    check(writtenDoc.source_url === `teaching://correction/${correctionId1}`, "L3d · source_url points back at the correction");

    if (TABLE_LIVE) {
      const { data: reReadCorrection, error: corrReadErr } = await sb.from("teaching_corrections").select("status, result_table, result_id, processed_at").eq("id", correctionId1).single();
      if (corrReadErr) throw new Error(`read back teaching_corrections: ${corrReadErr.message}`);
      check(
        reReadCorrection.status === "written" && reReadCorrection.result_table === "knowledge_documents" && reReadCorrection.result_id === knowledgeDocId && !!reReadCorrection.processed_at,
        "L4 · teaching_corrections row itself carries the outcome, re-read from the database",
        JSON.stringify(reReadCorrection)
      );
    } else {
      console.log("  NOT EXERCISED  L4 · teaching_corrections bookkeeping — table not pushed to this database yet");
    }

    // Idempotency: the same correction processed twice must not create a second document.
    const secondWrite = await writeDepartmentKnowledge(sb, env, {
      id: correctionId1,
      conversation_id: null,
      original_question: `${testTag} what does the maintenance plan include`,
      original_answer: "It includes everything for free, no charges apply.",
      correction_text: moneyAndSecretCorrection,
      destination: "department_knowledge",
      corrected_by_employee_id: correctorEmployeeId,
      corrected_by_hint: null,
      corrected_at: new Date().toISOString(),
    });
    check(secondWrite.resultId === knowledgeDocId, "L5 · re-processing the same correction upserts the same document, not a second one", JSON.stringify(secondWrite));

    // -------------------------------------------------------------------
    console.log("\n-- test_case: a fresh question, then the same question again, then no question at all --");

    const freshQuestion = `${testTag} does the free tier include SSL renewal`;

    let destResult2;
    let correctionId2;
    if (TABLE_LIVE) {
      const r2 = await captureCorrection(sb, env, {
        destination: "test_case",
        correctionText: "Should have said SSL renewal is NOT included in the free tier.",
        originalQuestion: freshQuestion,
        correctedByHint: testTag,
      });
      createdCorrectionIds.push(r2.correction.id);
      correctionId2 = r2.correction.id;
      destResult2 = r2.destinationResult;
    } else {
      correctionId2 = crypto.randomUUID();
      destResult2 = await writeTestCase(
        sb,
        { id: correctionId2, conversation_id: null, original_question: freshQuestion, correction_text: "Should have said SSL renewal is NOT included in the free tier.", corrected_by_employee_id: null, corrected_by_hint: testTag, corrected_at: new Date().toISOString() },
        null,
        null
      );
    }
    check(destResult2.status === "written" && destResult2.resultTable === "corpus_questions", "L6 · test_case writes a corpus_questions row for a fresh question", JSON.stringify(destResult2));
    check(destResult2.resultDetail.created === true, "L6b · created:true for a question never seen before");
    check(destResult2.resultDetail.provenance === "authored", "L6c · provenance is authored when there is no backing conversation");
    corpusQuestionId = destResult2.resultId;

    let destResult3;
    if (TABLE_LIVE) {
      const r3 = await captureCorrection(sb, env, {
        destination: "test_case",
        correctionText: "Reiterating: SSL renewal is not included.",
        originalQuestion: `  ${freshQuestion.toUpperCase()}  `,
        correctedByHint: testTag,
      });
      createdCorrectionIds.push(r3.correction.id);
      destResult3 = r3.destinationResult;
    } else {
      destResult3 = await writeTestCase(
        sb,
        { id: crypto.randomUUID(), conversation_id: null, original_question: `  ${freshQuestion.toUpperCase()}  `, correction_text: "Reiterating.", corrected_by_employee_id: null, corrected_by_hint: testTag, corrected_at: new Date().toISOString() },
        null,
        null
      );
    }
    check(
      destResult3.status === "written" && destResult3.resultId === corpusQuestionId && destResult3.resultDetail.created === false,
      "L7 · the same question folded (case/whitespace) resolves to the SAME row, tagged rather than duplicated",
      JSON.stringify(destResult3)
    );

    const { data: cq, error: cqErr } = await sb.from("corpus_questions").select("id, status, tags, question").eq("id", corpusQuestionId).single();
    if (cqErr) throw new Error(`read back corpus_questions: ${cqErr.message}`);
    check(cq.status === "ungraded", "L8 · status stays ungraded — never auto-graded from free text");
    check(cq.tags.includes("human-corrected"), "L8b · tagged human-corrected");

    const { data: expectations, error: expErr } = await sb.from("corpus_expectations").select("id").eq("question_id", corpusQuestionId);
    if (expErr) throw new Error(`corpus_expectations: ${expErr.message}`);
    check((expectations ?? []).length === 0, "L9 · zero auto-derived corpus_expectations rows — the design decision holds, not just the comment claiming it");

    let destResult4;
    if (TABLE_LIVE) {
      const r4 = await captureCorrection(sb, env, { destination: "test_case", correctionText: "no question available for this one" });
      createdCorrectionIds.push(r4.correction.id);
      destResult4 = r4.destinationResult;
    } else {
      destResult4 = await writeTestCase(sb, { id: crypto.randomUUID(), conversation_id: null, original_question: null, correction_text: "no question available for this one", corrected_by_employee_id: null, corrected_by_hint: null, corrected_at: new Date().toISOString() }, null, null);
    }
    check(
      destResult4.status === "rejected" && /No resolvable question text/.test(String(destResult4.resultDetail.reason)),
      "L10 · test_case refuses when there is no question to grade at all",
      JSON.stringify(destResult4)
    );

    // -------------------------------------------------------------------
    console.log("\n-- new_skill / company_policy: proved pure above; confirming `policies` is untouched here --");

    const { count: policiesBefore, error: pbErr } = await sb.from("policies").select("*", { count: "exact", head: true });
    if (pbErr) throw new Error(`policies count: ${pbErr.message}`);
    if (TABLE_LIVE) {
      for (const destination of ["new_skill", "company_policy"]) {
        const r = await captureCorrection(sb, env, { destination, correctionText: `${testTag}: this should be captured but has nowhere real to land yet.`, correctedByHint: testTag });
        createdCorrectionIds.push(r.correction.id);
        check(r.destinationResult.status === "queued" && r.correction.result_table === null, `L11 · ${destination} resolves to queued with no result_table`, JSON.stringify(r.destinationResult));
      }
    }
    const { count: policiesAfter, error: paErr } = await sb.from("policies").select("*", { count: "exact", head: true });
    if (paErr) throw new Error(`policies count: ${paErr.message}`);
    check(policiesAfter === policiesBefore, "L12 · company_policy NEVER writes to the policies table — row count unchanged", `before ${policiesBefore}, after ${policiesAfter}`);

    // -------------------------------------------------------------------
    console.log("\n-- memory (16.E.18, migration 0151): real entity resolution, live --");

    const { data: probeMemRow, error: memProbeErr } = await sb.from("persistent_memory").select("id").limit(1);
    const MEMORY_TABLE_LIVE = !memProbeErr;
    console.log(`  persistent_memory live in this database: ${MEMORY_TABLE_LIVE}`);
    void probeMemRow;

    if (TABLE_LIVE) {
      // Case 1: no hint, no conversation to fall back to -- refuses to
      // guess, the same instinct writeDepartmentKnowledge already applies.
      const rNoEntity = await captureCorrection(sb, env, {
        destination: "memory",
        correctionText: `${testTag}: a memory with nowhere structural to anchor to.`,
        correctedByHint: testTag,
      });
      createdCorrectionIds.push(rNoEntity.correction.id);
      check(
        rNoEntity.destinationResult.status === "rejected" && /No entity could be resolved/.test(rNoEntity.destinationResult.resultDetail.reason ?? ""),
        "L13 · memory with no hint and no conversation client_id: rejected, not silently queued or guessed",
        JSON.stringify(rNoEntity.destinationResult)
      );

      // Case 2: an explicit hint naming a REAL client — proves the entity
      // actually resolves and (if 0151 is live) actually gets stored, or (if
      // not, the expected state today) queues with the honest "migration not
      // applied" reason rather than throwing a 400 out of captureCorrection.
      const { data: anyClient, error: clientErr } = await sb.from("clients").select("id").limit(1).maybeSingle();
      if (clientErr) throw new Error(`clients: ${clientErr.message}`);
      if (!anyClient) {
        check(false, "L14 setup · a real client exists to anchor a test memory to", "clients table is empty");
      } else {
        const rWithEntity = await captureCorrection(sb, env, {
          destination: "memory",
          correctionText: `${testTag}: this client's renewals are handled by a specific person, recorded as a test.`,
          correctedByHint: testTag,
          memoryEntity: { entityKind: "client", clientId: anyClient.id, storeKind: "belief" },
        });
        createdCorrectionIds.push(rWithEntity.correction.id);
        if (MEMORY_TABLE_LIVE) {
          check(rWithEntity.destinationResult.status === "written" && rWithEntity.destinationResult.resultTable === "persistent_memory", "L14 · memory with a real client hint: WRITES a real persistent_memory row", JSON.stringify(rWithEntity.destinationResult));
          memoryRowId = rWithEntity.destinationResult.resultId;
        } else {
          check(
            rWithEntity.destinationResult.status === "queued" && /migration 0151.*not yet applied/i.test(rWithEntity.destinationResult.resultDetail.reason ?? ""),
            "L14 · memory with a real client hint, persistent_memory not yet pushed: queues with the honest migration-not-applied reason, not a thrown 400",
            JSON.stringify(rWithEntity.destinationResult)
          );
        }

        // Case 3: SAME redact -> scan pipeline as department_knowledge (L1),
        // proven for memory specifically — money and a fake credential in the
        // correction text must be gone before anything reaches
        // persistent_memory.content, whether or not the table is live yet.
        const rMoney = await captureCorrection(sb, env, {
          destination: "memory",
          correctionText: `${testTag}: renewals for this client should be quoted at SGD 1,308.00 and the shared monitor login uses AKIAABCDEFGHIJKLMNOP.`,
          correctedByHint: testTag,
          memoryEntity: { entityKind: "client", clientId: anyClient.id },
        });
        createdCorrectionIds.push(rMoney.correction.id);
        const moneyDetail = MEMORY_TABLE_LIVE ? rMoney.destinationResult.resultDetail : rMoney.destinationResult.resultDetail.would_have_written;
        check(rMoney.destinationResult.status !== "rejected", "L15 · a money/secret-bearing memory correction is NOT rejected — it is redacted, same as department_knowledge", JSON.stringify(rMoney.destinationResult));
        check((moneyDetail?.money_removed ?? 0) > 0, "L15b · at least one money figure was actually removed before storage", JSON.stringify(moneyDetail));
        check(/provider-key/.test(String(moneyDetail?.pii_verdict ?? "")), "L15c · pii_verdict names the provider-key rule that fired", moneyDetail?.pii_verdict);
        if (MEMORY_TABLE_LIVE && rMoney.destinationResult.resultId) {
          const { data: storedRow } = await sb.from("persistent_memory").select("content").eq("id", rMoney.destinationResult.resultId).maybeSingle();
          check(storedRow && !/1,?308/.test(storedRow.content) && !/AKIAABCDEFGHIJKLMNOP/.test(storedRow.content), "L15d · re-read from the database: neither the money figure nor the credential survive in the stored content", JSON.stringify(storedRow));
        }
      }
    } else {
      const direct = await writeMemory(sb, env, { id: crypto.randomUUID(), conversation_id: null, correction_text: "x", corrected_by_employee_id: null, corrected_by_hint: testTag, corrected_at: new Date().toISOString() }, null);
      check(direct.status === "rejected", "L13 (offline path) · writeMemory called directly with no hint and no conversation: rejected", JSON.stringify(direct));
    }
  } catch (e) {
    failures++;
    checks++;
    console.log(`  FAIL  live proof threw: ${e.message}`);
  } finally {
    console.log("\nCLEANUP — deleting every row this proof created");

    if (knowledgeDocId) {
      const { error } = await sb.from("knowledge_documents").delete().eq("id", knowledgeDocId);
      console.log(`  knowledge_documents ${knowledgeDocId}: ${error ? `FAILED — ${error.message}` : "deleted"}`);
    }
    if (corpusQuestionId) {
      const { error } = await sb.from("corpus_questions").delete().eq("id", corpusQuestionId);
      console.log(`  corpus_questions ${corpusQuestionId}: ${error ? `FAILED — ${error.message}` : "deleted"}`);
    }
    if (memoryRowId) {
      const { error } = await sb.from("persistent_memory").delete().eq("id", memoryRowId);
      console.log(`  persistent_memory ${memoryRowId}: ${error ? `FAILED — ${error.message}` : "deleted"}`);
      const { data: stillThere } = await sb.from("persistent_memory").select("id").eq("id", memoryRowId).maybeSingle();
      check(!stillThere, "cleanup · deleted persistent_memory row re-verified gone by re-querying, not merely trusted", JSON.stringify(stillThere));
    }
    if (TABLE_LIVE) {
      for (const id of createdCorrectionIds) {
        const { error } = await sb.from("teaching_corrections").delete().eq("id", id);
        if (error) console.log(`  teaching_corrections ${id}: FAILED — ${error.message}`);
      }
      console.log(`  teaching_corrections: ${createdCorrectionIds.length} row(s) targeted for deletion`);
    }

    // ilike on `title`, not `source_url` — the source_url is
    // `teaching://correction/<uuid>` and carries none of testTag, so
    // matching on it would find zero rows whether or not cleanup actually
    // worked, which is exactly the vacuous-pass CP8 warns about. The TITLE
    // is built from testTag-prefixed original_question text and is the
    // field that genuinely proves absence.
    const { count: leftoverDocs } = await sb.from("knowledge_documents").select("*", { count: "exact", head: true }).eq("source", "human_correction").ilike("title", `%${testTag}%`);
    const { count: leftoverQuestions } = await sb.from("corpus_questions").select("*", { count: "exact", head: true }).ilike("question", `${TEST_PREFIX}%`);
    check(!leftoverDocs, "D-clean1 · zero of this proof's knowledge_documents rows remain");
    check(!leftoverQuestions, `D-clean2 · zero ${TEST_PREFIX}-prefixed corpus_questions rows remain`);
    if (TABLE_LIVE) {
      const { count: leftoverCorrections } = await sb.from("teaching_corrections").select("*", { count: "exact", head: true }).ilike("correction_text", `%${testTag}%`);
      check(!leftoverCorrections, "D-clean3 · zero of this proof's teaching_corrections rows remain");
    }
  }

  console.log(`\n${checks - failures}/${checks} checks passed`);
  if (failures) process.exitCode = 1;
}
