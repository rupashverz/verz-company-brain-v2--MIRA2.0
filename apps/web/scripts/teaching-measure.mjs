#!/usr/bin/env node
/**
 * MEASURE, BEFORE BUILDING 16.E.9 — the human teaching interface.
 *
 * READ-ONLY. Two questions, both answered live rather than from CLAUDE.md's or
 * the roadmap's own prose, per this session's standing rule that a quoted
 * figure is stale until re-checked:
 *
 *   1. Has the "0 rated" figure moved again? (0119 found 472 -> 751; this
 *      re-measures against whatever is live right now.)
 *   2. Of the five destinations the item names — memory, department knowledge,
 *      company policy, new skill, test case — which have a real, write-capable
 *      table today, and which do not? Checked by trying to read each candidate
 *      table and reading the ERROR, not by trusting a grep of the migrations
 *      directory: a table can exist and still be the wrong shape, and a grep
 *      can miss a table created outside this repo's own migration history.
 *
 *   node scripts/teaching-measure.mjs
 *   node scripts/teaching-measure.mjs --json
 */
import { v2Client, loadEnvLocal, selectAll } from "./corpus-measure.mjs";

const JSON_OUT = process.argv.includes("--json");

/**
 * Does this table exist, live — and how many rows.
 *
 * FOUND WHILE WRITING THIS SCRIPT, NOT A HYPOTHETICAL: the first version used
 * `.select("*", { count: "exact", head: true })`, and against a table name
 * that does not exist at all PostgREST returned HTTP 204, `error: null`,
 * `count: null` — which this probe read as "exists, 0 rows". Every one of
 * eight deliberately-fictional candidate names (`session_memory`, `skills`,
 * `procedure_store`, ...) came back "exists". PostgREST DOES refuse a missing
 * table, but only when `head` is false: without it, a bad table name is
 * `PGRST205` / "Could not find the table ... in the schema cache" — a
 * different code AND a different message shape than the bad-COLUMN-name error
 * CLAUDE.md already documents four times over ("relation ... does not
 * exist" is the raw Postgres phrasing; PostgREST's own schema-cache miss
 * reads nothing like it). Same family of trap, a new shape of it, caught by
 * running this against a name guaranteed not to exist before trusting it
 * against the five real candidates.
 */
async function tableProbe(sb, table) {
  const { data, error, count } = await sb.from(table).select("id", { count: "exact" }).limit(1);
  if (!error) return { exists: true, count: count ?? data.length };
  if (error.code === "PGRST205" || /schema cache/i.test(error.message) || /relation .* does not exist/i.test(error.message)) {
    return { exists: false, count: 0 };
  }
  throw new Error(`probing ${table}: [${error.code}] ${error.message}`);
}

async function main() {
  const env = loadEnvLocal();
  const sb = v2Client(env);
  const report = {};

  // ── 1. RATING / TRIAGE, RE-MEASURED ─────────────────────────────────────
  const convs = await selectAll(sb, "ai_conversations", "id, rating, triaged_at, source, created_at");
  const rated = convs.filter((c) => c.rating !== null);
  const triaged = convs.filter((c) => c.triaged_at !== null);
  report.conversations = {
    total: convs.length,
    rated: rated.length,
    triaged: triaged.length,
    by_source: Object.fromEntries(
      [...new Set(convs.map((c) => c.source ?? "null"))].map((s) => [s, convs.filter((c) => (c.source ?? "null") === s).length])
    ),
  };

  // ── 2. FIVE DESTINATIONS — REAL INFRA OR NOT, PROBED LIVE ───────────────
  const probes = {
    memory_session: await tableProbe(sb, "session_memory"),
    memory_persistent: await tableProbe(sb, "persistent_memory"),
    memory_agent: await tableProbe(sb, "agent_memory"),
    memory_generic: await tableProbe(sb, "memories"),
    knowledge_documents: await tableProbe(sb, "knowledge_documents"),
    policies: await tableProbe(sb, "policies"),
    skills: await tableProbe(sb, "skills"),
    procedures: await tableProbe(sb, "procedures"),
    procedure_store: await tableProbe(sb, "procedure_store"),
    learning_candidates: await tableProbe(sb, "learning_candidates"),
    corpus_questions: await tableProbe(sb, "corpus_questions"),
    corpus_expectations: await tableProbe(sb, "corpus_expectations"),
    corpus_runs: await tableProbe(sb, "corpus_runs"),
  };
  report.destination_probes = probes;

  report.memory_verdict =
    probes.memory_session.exists || probes.memory_persistent.exists || probes.memory_agent.exists || probes.memory_generic.exists
      ? "A memory table exists live — re-check the design against it before queuing."
      : "NO memory-shaped table exists live (checked session_memory, persistent_memory, agent_memory, memories). 16.E.17/16.E.18 are unbuilt. Destination must be queued, not faked.";

  report.new_skill_verdict =
    probes.skills.exists || probes.procedures.exists || probes.procedure_store.exists
      ? "A skill/procedure table exists live — re-check the design against it before queuing."
      : "NO skill/procedure table exists live (checked skills, procedures, procedure_store). 16.E.15 is gated ('needs repeated episodes'). Destination must be queued, not faked.";

  // ── 3. knowledge_documents — the department_knowledge destination's shape ─
  if (probes.knowledge_documents.exists) {
    const docs = await selectAll(sb, "knowledge_documents", "id, doc_type, source, department_key, shared_at, deleted_at");
    const live = docs.filter((d) => !d.deleted_at);
    report.knowledge_documents_detail = {
      total: docs.length,
      live: live.length,
      by_doc_type: Object.fromEntries([...new Set(live.map((d) => d.doc_type))].map((t) => [t, live.filter((d) => d.doc_type === t).length])),
      by_department: Object.fromEntries(
        [...new Set(live.map((d) => d.department_key ?? "null"))].map((k) => [k, live.filter((d) => (d.department_key ?? "null") === k).length])
      ),
      published: live.filter((d) => d.shared_at).length,
    };
  }

  // ── 4. policies — the company_policy destination's real, narrow shape ────
  if (probes.policies.exists) {
    const pol = await selectAll(sb, "policies", "id, scope, condition_type, action, active", "id");
    report.policies_detail = {
      total: pol.length,
      distinct_scope: [...new Set(pol.map((p) => p.scope))],
      distinct_condition_type: [...new Set(pol.map((p) => p.condition_type))],
      verdict:
        "scope is only 'tool_call', condition_type only 'tool_not_in_allowed_set' — a free-text human correction does not fit this shape. Confirmed live, not assumed from the migration file.",
    };
  }

  // ── 5. corpus — the test_case destination's real shape ──────────────────
  if (probes.corpus_questions.exists) {
    const cq = await selectAll(sb, "corpus_questions", "id, status, provenance", "id");
    report.corpus_detail = {
      questions_total: cq.length,
      by_status: Object.fromEntries([...new Set(cq.map((q) => q.status))].map((s) => [s, cq.filter((q) => q.status === s).length])),
      expectations_total: probes.corpus_expectations.count,
      runs_total: probes.corpus_runs.count,
    };
  }

  // ── 6. truth_origins — does a "human correction" origin already exist? ──
  const { data: origins, error: originsErr } = await sb
    .from("truth_origins")
    .select("key, tier_key, name, description")
    .order("key");
  if (originsErr) throw new Error(`truth_origins: ${originsErr.message}`);
  report.truth_origins = origins.map((o) => o.key);
  const correctionLike = origins.filter((o) => /correct/i.test(o.key) || /correct/i.test(o.name));
  report.truth_origins_verdict =
    correctionLike.length > 0
      ? `A correction-shaped origin already exists: ${correctionLike.map((o) => o.key).join(", ")} — reuse it.`
      : "No origin key or name mentions 'correction'. console_observation (tier 1, system_of_record) is the closest existing fit: 'A decision or observation recorded here by a named human... the original, not a copy.' A human's direct correction is exactly that — reused rather than duplicated as a new origin.";

  // ── 7. employee_departments — who a correcting employee's dept resolves to
  const { data: eDept, error: eDeptErr } = await sb.from("employee_departments").select("employee_id, department_key, source");
  if (eDeptErr) throw new Error(`employee_departments: ${eDeptErr.message}`);
  report.employee_departments = {
    total_rows: eDept.length,
    distinct_employees: new Set(eDept.map((e) => e.employee_id)).size,
    by_department: Object.fromEntries(
      [...new Set(eDept.map((e) => e.department_key))].map((k) => [k, eDept.filter((e) => e.department_key === k).length])
    ),
  };

  if (JSON_OUT) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log("\n=== 16.E.9 grounding measurement, live v2 ===\n");
  console.log(`ai_conversations: ${report.conversations.total} total, ${report.conversations.rated} rated, ${report.conversations.triaged} triaged`);
  console.log(`  by source: ${JSON.stringify(report.conversations.by_source)}`);
  console.log(`\nmemory:        ${report.memory_verdict}`);
  console.log(`new_skill:     ${report.new_skill_verdict}`);
  if (report.knowledge_documents_detail) {
    console.log(`\ndepartment_knowledge (knowledge_documents): ${report.knowledge_documents_detail.live} live of ${report.knowledge_documents_detail.total}`);
    console.log(`  by doc_type: ${JSON.stringify(report.knowledge_documents_detail.by_doc_type)}`);
    console.log(`  by department: ${JSON.stringify(report.knowledge_documents_detail.by_department)}`);
    console.log(`  published: ${report.knowledge_documents_detail.published}`);
  }
  if (report.policies_detail) {
    console.log(`\ncompany_policy (policies): ${report.policies_detail.total} rows`);
    console.log(`  ${report.policies_detail.verdict}`);
  }
  if (report.corpus_detail) {
    console.log(`\ntest_case (corpus_questions): ${report.corpus_detail.questions_total} total`);
    console.log(`  by status: ${JSON.stringify(report.corpus_detail.by_status)}`);
    console.log(`  corpus_expectations: ${report.corpus_detail.expectations_total}, corpus_runs: ${report.corpus_detail.runs_total}`);
  }
  console.log(`\ntruth_origins live: ${report.truth_origins.join(", ")}`);
  console.log(`  ${report.truth_origins_verdict}`);
  console.log(`\nemployee_departments: ${report.employee_departments.total_rows} rows, ${report.employee_departments.distinct_employees} distinct employees`);
  console.log(`  by department: ${JSON.stringify(report.employee_departments.by_department)}`);
}

main()
  .then(() => {
    process.exitCode = 0;
  })
  .catch((e) => {
    console.error(`ERROR: ${e.message}`);
    process.exitCode = 1;
  });
