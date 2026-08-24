#!/usr/bin/env node
/**
 * 16.B.10 — WHAT IS ACTUALLY IN THE CORPUS, BEFORE ANY SCOPE IS PUT ON IT.
 *
 *   npm run retrieval:measure
 *   npm run retrieval:measure -- --json
 *
 * READ-ONLY. It writes nothing, and `v2Client()` exits 2 on any project ref
 * that is not v2.
 *
 * ── WHY MEASURE BEFORE FILTERING ────────────────────────────────────────────
 *
 * A department filter over a corpus that is entirely one department refuses
 * nobody, and looks exactly like a filter that works. That is the vacuous
 * corroboration this repo has been bitten by twice — CP8's empty row that
 * "corroborated" a merge, and the merge detector reading "0 candidates" as
 * success after its own signal had been tidied away. So the first thing this
 * prints is the distribution, and the honest reading of it.
 *
 * ── IT ASKS THE DATABASE THE POLICY QUESTION, IT DOES NOT ANSWER IT ─────────
 *
 * Visibility is computed by calling `department_row_visible()` — 0123's
 * function, the one `search_knowledge()` now calls — once per (person, row).
 * Re-implementing "who may see this" in JavaScript would produce a report that
 * agrees with itself, which is the `readFixtureDates()` failure with a
 * clipboard.
 *
 * ── THE NUMBER THIS EXISTS TO SURFACE ───────────────────────────────────────
 *
 * UNREACHABLE: a live document that is owned by nobody and published to nobody.
 * Under 0123 that is FALSE for everybody, the super admin included. It is the
 * correct fail-closed answer and it is also completely silent — a hand-written
 * console document lands in exactly that state, and the only symptom is MIRA
 * never citing it. Printed as a first-class line so the state is loud.
 */
import { loadEnvLocal, v2Client, selectAll } from "./corpus-measure.mjs";
import { createClient } from "@supabase/supabase-js";

const JSON_OUT = process.argv.includes("--json");
const env = loadEnvLocal();
const db = v2Client(env); // exits 2 if this is not v2

/** PostgREST returns an error and a null `data` for a bad column name. Never swallow it. */
async function q(table, select) {
  const { data, error } = await db.from(table).select(select);
  if (error) throw new Error(`${table}: ${error.message}`);
  return data;
}

async function rpc(fn, args) {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data;
}

const say = (...a) => {
  if (!JSON_OUT) console.log(...a);
};

// ---------------------------------------------------------------------------
// 1. The corpus
// ---------------------------------------------------------------------------
const docs = await selectAll(
  db,
  "knowledge_documents",
  "id, title, doc_type, source, department_key, shared_at, shared_by, deleted_at",
  "created_at"
);
const live = docs.filter((d) => !d.deleted_at);

const bySource = {};
const byOwner = {};
let published = 0;
for (const d of live) {
  bySource[d.source ?? "(null)"] = (bySource[d.source ?? "(null)"] ?? 0) + 1;
  byOwner[d.department_key ?? "(unowned)"] = (byOwner[d.department_key ?? "(unowned)"] ?? 0) + 1;
  if (d.shared_at) published++;
}
const unreachable = live.filter((d) => !d.shared_at && !d.department_key);
const privateOwned = live.filter((d) => !d.shared_at && d.department_key);

say(`\n16.B.10 — SCOPED RETRIEVAL, MEASURED`);
say(`project ${new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split(".")[0]}\n`);
say(`1. the corpus`);
say(`   knowledge_documents   ${docs.length} rows, ${live.length} live, ${docs.length - live.length} soft-deleted`);
say(`   by source             ${Object.entries(bySource).map(([k, v]) => `${k}=${v}`).join(" · ")}`);
say(`   by owning department  ${Object.entries(byOwner).map(([k, v]) => `${k}=${v}`).join(" · ")}`);
say(`   published company-wide ${published} of ${live.length}`);
say(`   PRIVATE to a department ${privateOwned.length}`);
say(`   UNREACHABLE (owned by nobody, published to nobody) ${unreachable.length}`);
for (const d of unreachable) say(`      · "${d.title}" (source=${d.source}) — invisible to EVERYONE, super admin included`);

if (published === live.length) {
  say(
    `\n   READ THIS BEFORE CALLING A SCOPE TEST A PASS: every live document is\n` +
      `   published, so a department filter refuses nobody today. Any refusal\n` +
      `   demonstrated against this database is CONSTRUCTED — see retrieval-probe.mjs,\n` +
      `   which builds the private state over real rows inside a rolled-back\n` +
      `   transaction and says so.`
  );
}

// ---------------------------------------------------------------------------
// 2. Ownership, from the source (0123)
// ---------------------------------------------------------------------------
const conns = await q("connections", "key, scope, department_key, status");
const depts = await q("departments", "key, name, status");
const edges = await q("employee_departments", "employee_id, department_key, source");
const employees = await selectAll(db, "employees", "id, full_name, role_key, active, is_super_admin", "created_at");
const activeEmployees = employees.filter((e) => e.active);

const deptCounts = {};
for (const e of edges) deptCounts[e.department_key] = (deptCounts[e.department_key] ?? 0) + 1;

say(`\n2. who owns what, and who belongs where`);
say(`   connections  ${conns.map((c) => `${c.key}=${c.scope}${c.department_key ? `/${c.department_key}` : ""}`).join(" · ")}`);
say(`   departments  ${depts.map((d) => `${d.key} (${d.status})`).join(" · ") || "(none)"}`);
say(`   employees    ${activeEmployees.length} active of ${employees.length}`);
say(`   employee_departments ${edges.length} edges — ${Object.entries(deptCounts).map(([k, v]) => `${k}=${v}`).join(" · ") || "(none)"}`);
const noDept = activeEmployees.filter((e) => !edges.some((x) => x.employee_id === e.id));
say(`   active staff in NO department: ${noDept.length} of ${activeEmployees.length}`);

// ---------------------------------------------------------------------------
// 3. What each kind of asker can actually see — asked of the database
// ---------------------------------------------------------------------------
//
// Four populations, because they are the four answers `department_row_visible`
// can give, not because they are tidy: a super admin (spans every department),
// a member of the one department that exists, somebody in no department, and
// NO ASKER AT ALL — which is what a caller that forgets, and what Dify, look
// like.
const superAdmin = activeEmployees.find((e) => e.is_super_admin);
const member = activeEmployees.find((e) => !e.is_super_admin && edges.some((x) => x.employee_id === e.id));
const outsider = activeEmployees.find(
  (e) => !e.is_super_admin && e.role_key !== "suspended" && !edges.some((x) => x.employee_id === e.id)
);

const populations = [
  ["no asker (Dify, or a caller that forgot)", null],
  [superAdmin ? `super admin — ${superAdmin.full_name}` : "super admin", superAdmin?.id ?? null],
  [member ? `department member — ${member.full_name}` : "department member", member?.id ?? null],
  [outsider ? `no department — ${outsider.full_name}` : "no department", outsider?.id ?? null],
];

say(`\n3. of the ${live.length} live documents, how many are visible? (department_row_visible, asked live)`);
const visibility = [];
for (const [label, id] of populations) {
  if (label !== "no asker (Dify, or a caller that forgot)" && !id) {
    say(`   ${label.padEnd(44)} NOT EXERCISED — no such person in the directory`);
    continue;
  }
  let n = 0;
  for (const d of live) {
    const ok = await rpc("department_row_visible", {
      p_employee_id: id,
      p_department_key: d.department_key,
      p_shared_at: d.shared_at,
    });
    if (ok === true) n++;
  }
  visibility.push({ label, employee_id: id, visible: n, of: live.length });
  say(`   ${label.padEnd(44)} ${n} of ${live.length}`);
}

// ---------------------------------------------------------------------------
// 4. The gate underneath the gate -- CHECKED LIVE, not asserted from memory.
//
// This used to be a hardcoded claim ("RLS grants blanket SELECT to
// authenticated") written the day the gap was found. 0128 closed that gap a
// short time later, and the static text did not know it had -- the exact
// failure this whole file argues against in its own name. Querying the anon
// key here means the day someone reopens the hole, this line reports it
// again on its own, rather than a stale claim sitting correct-looking forever.
// ---------------------------------------------------------------------------
say("\n4. the table-level gate underneath the function-level scope");
{
  const anon = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    auth: { persistSession: false },
  });
  const { data, error } = await anon.from("knowledge_documents").select("id").limit(1);
  const blocked = !error && Array.isArray(data) && data.length === 0;
  if (blocked) {
    say("   · knowledge_documents RLS: anon SELECT returns 0 rows (0128) -- a signed-in");
    say("     session can no longer read the table directly, bypassing search_knowledge()'s");
    say(`     scope. Checked live against ${live.length} real rows, not read off a comment.`);
  } else {
    say(`   · knowledge_documents RLS: *** anon SELECT returned ${data?.length ?? 0} row(s) ***`);
    say("     -- 0128's policy is missing, reverted, or never applied. This is a live gap,");
    say("     not a historical note.");
  }
}
say("   · the `knowledge` capability is the OTHER gate and it is a different");
say("     question: it decides whether the tool is offered at all, this decides");
say("     which rows come back. Both are needed; neither substitutes.");
if (JSON_OUT) {
  console.log(
    JSON.stringify(
      {
        documents: { total: docs.length, live: live.length, published, private: privateOwned.length, unreachable: unreachable.length },
        bySource,
        byOwner,
        connections: conns,
        departments: depts,
        employee_departments: deptCounts,
        employees: { total: employees.length, active: activeEmployees.length, no_department: noDept.length },
        visibility,
      },
      null,
      2
    )
  );
} else {
  console.log("");
}
