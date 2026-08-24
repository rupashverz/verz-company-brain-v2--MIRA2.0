#!/usr/bin/env node
/**
 * MEASURE WHAT A "DEPARTMENT" WOULD ATTACH TO, BEFORE ADDING A COLUMN FOR IT.
 *
 * 16.B.9 says every ingested row must carry the department that owns it,
 * written by the sync that brought it in. Three things have to be true of the
 * schema before that is designable, and none of them was measured:
 *
 *   1. `connections` is the obvious carrier for "which department owns this
 *      source" — but only if a connection is ONE department's. Six rows today.
 *      If a single row already serves the whole company, a `department_key`
 *      column on it is a lie the first time a second department appears.
 *   2. `employees.team` has existed since 0001. **A second field meaning the
 *      same thing is the defect this repo keeps finding** (`client.money`
 *      gating nothing, two `readFixtureDates`, `role_assistants` unread), so
 *      the coverage of the column that exists decides whether it is the level-1
 *      user→department edge or dead weight.
 *   3. The knowledge corpus is what 16.B.10 filters. Its department has to come
 *      from somewhere, and the only candidates are the connection it arrived
 *      through and the wiki root that produced it.
 *
 * READ-ONLY. It writes nothing, and it asserts the v2 project ref before it
 * reads anything, via `v2Client()` — one definition of "am I pointed at v2",
 * not a second copy of the check.
 *
 *   node scripts/dept-measure.mjs
 *   node scripts/dept-measure.mjs --json
 *   node scripts/dept-measure.mjs --lark    # also read Lark's own department tree
 *
 * THE TWO TRAPS THIS FILE INHERITS RATHER THAN RE-LEARNS. PostgREST returns an
 * ERROR for a column that does not exist and an unchecked error reads as "no
 * rows"; and `.select()` stops at 1000 rows with no warning. `selectAll()`
 * handles both, and every direct call below destructures `error`.
 */
import { loadEnvLocal, v2Client, selectAll } from "./corpus-measure.mjs";

const env = loadEnvLocal();
const sb = v2Client(env);

/** Count only. `head: true` so a 30,000-row table costs one round trip. */
async function countOf(table) {
  const { count, error } = await sb.from(table).select("id", { count: "exact", head: true });
  if (error) return { count: null, error: error.message };
  return { count, error: null };
}

/** Does this column exist at all? Asking is cheaper than reading a migration. */
async function hasColumn(table, column) {
  const { error } = await sb.from(table).select(column).limit(1);
  return !error;
}

function tally(rows, pick) {
  const m = new Map();
  for (const r of rows) {
    const k = pick(r);
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return Object.fromEntries([...m.entries()].sort((a, b) => b[1] - a[1]));
}

const out = { measuredAt: new Date().toISOString() };

// ---------------------------------------------------------------------------
// 1. connections — the candidate carrier
// ---------------------------------------------------------------------------
const connections = await selectAll(
  sb,
  "connections",
  "key, name, kind, status, schedule, last_run_at, last_run_status",
  "key"
);
out.connections = connections;

const assistantSources = await selectAll(sb, "assistant_sources", "assistant_key, connection_key", "assistant_key");
out.assistantSources = assistantSources;

const toolSources = await selectAll(sb, "tool_sources", "tool_name, connection_key", "tool_name");
out.toolSources = toolSources;

const assistants = await selectAll(sb, "assistants", "key, name, status", "key");
out.assistants = assistants;

out.connectionHasDepartmentColumn = await hasColumn("connections", "department_key");

// ---------------------------------------------------------------------------
// 2. employees.team — the field that already exists
// ---------------------------------------------------------------------------
const employees = await selectAll(
  sb,
  "employees",
  "id, full_name, email, team, role, role_key, active, is_super_admin, lark_open_id",
  "id"
);
out.employees = {
  rows: employees.length,
  active: employees.filter((e) => e.active).length,
  teamNonNull: employees.filter((e) => e.team != null && String(e.team).trim() !== "").length,
  teamValues: tally(
    employees.filter((e) => e.team != null && String(e.team).trim() !== ""),
    (e) => e.team
  ),
  roleNonNull: employees.filter((e) => e.role != null && String(e.role).trim() !== "").length,
  roleValues: tally(
    employees.filter((e) => e.role != null && String(e.role).trim() !== ""),
    (e) => e.role
  ),
  byRoleKey: tally(employees, (e) => e.role_key ?? "(null)"),
  byEmailDomain: tally(employees, (e) => (e.email ? String(e.email).split("@")[1] ?? "(malformed)" : "(no email)")),
};
out.employeeHasDepartmentColumn = await hasColumn("employees", "department_key");

const teams = await selectAll(sb, "teams", "id, name, description", "id");
out.teams = teams;

const roles = await selectAll(sb, "roles", "key, name, is_default", "key");
out.roles = roles;

// ---------------------------------------------------------------------------
// 3. The knowledge corpus — what 16.B.10 would filter
// ---------------------------------------------------------------------------
const docs = await selectAll(
  sb,
  "knowledge_documents",
  "id, doc_type, title, source, source_url, tags, source_synced_at",
  "id"
);
out.knowledgeDocuments = {
  rows: docs.length,
  bySource: tally(docs, (d) => d.source ?? "(null)"),
  byDocType: tally(docs, (d) => d.doc_type ?? "(null)"),
  topTag: tally(docs, (d) => (Array.isArray(d.tags) && d.tags.length ? d.tags[0] : "(no tags)")),
  titles: docs.map((d) => ({ title: d.title, source: d.source, tags: d.tags })),
};
out.knowledgeHasDepartmentColumn = await hasColumn("knowledge_documents", "department_key");

// ---------------------------------------------------------------------------
// 4. The business tables 16.B.9 calls SHARED, sized
// ---------------------------------------------------------------------------
const BUSINESS = [
  "clients",
  "websites",
  "contacts",
  "tickets",
  "service_lines",
  "maintenance_plans",
  "site_checks",
];
out.businessTables = {};
for (const t of BUSINESS) out.businessTables[t] = (await countOf(t)).count;

// service_lines is the one table fed by the Lark BASE, which is the source
// 16.B.9's example registers against a department. How many rows would inherit
// a department from that one registration?
{
  const { count, error } = await sb
    .from("service_lines")
    .select("id", { count: "exact", head: true })
    .not("lark_record_id", "is", null);
  out.serviceLinesFromLark = error ? `error: ${error.message}` : count;
}
{
  const { count, error } = await sb
    .from("service_lines")
    .select("id", { count: "exact", head: true })
    .is("website_id", null);
  out.serviceLinesWithoutWebsite = error ? `error: ${error.message}` : count;
}

// ---------------------------------------------------------------------------
// 5. WHO WOULD LOSE ACCESS — the 0108 / 0117 question, asked before the switch
// ---------------------------------------------------------------------------
//
// A fail-closed control is safe to switch on when it refuses nobody who is not
// already refused. The corpus a department filter would bite is
// `knowledge_documents`, reached through the `knowledge` capability, so the
// population at risk is "everyone whose role holds `knowledge` today".
const roleCaps = await selectAll(sb, "role_capabilities", "role_key, capability_key", "role_key");
const knowledgeRoles = new Set(roleCaps.filter((r) => r.capability_key === "knowledge").map((r) => r.role_key));
out.knowledgeRoles = [...knowledgeRoles].sort();
out.canReadKnowledgeToday = employees.filter(
  (e) => e.active && (e.is_super_admin || (e.role_key && knowledgeRoles.has(e.role_key)))
).length;

// The three candidate seedings for user → department, each measured rather
// than argued. Whichever is chosen, the difference between it and the number
// above is the number of people who would lose the SOPs.
out.candidateDepartmentSeeds = {
  "employees.team (0001's column)": out.employees.teamNonNull,
  "role_key = 'maintenance'": employees.filter((e) => e.active && e.role_key === "maintenance").length,
  "super_admin, who spans every department by function": employees.filter((e) => e.is_super_admin).length,
};

// ---------------------------------------------------------------------------
// 6. Lark's own department tree — asked because it is the obvious upstream
// ---------------------------------------------------------------------------
//
// `sync-lark-users.mjs` already walks `contact/v3/departments/.../children` and
// calls `find_by_department` per department, to EXPAND its user scope — and
// then keeps only `u.open_id`, discarding the department it came from. So the
// (person, department) edge is already crossing the wire on the ingest that
// owns identity, which looks exactly like the level-1 edge 16.B.11 wants.
//
// MEASURE IT BEFORE BUILDING ON IT. Two claims are being tested, and they are
// not the same claim:
//
//   (a) can this app READ the edge?          — yes, via find_by_department
//   (b) is Lark's tree the SAME PARTITION     — measured below against the
//       as a Company Brain "department"?        maintenance role, and NO
//
// `users/batch` is NOT the route: under MIRA 2.0's granted scopes the user
// object comes back with eight keys — avatar, description, email, en_name,
// mobile_visible, name, open_id, union_id — and neither `department_ids` nor
// `status`. Reading the edge off the user is therefore impossible today; only
// the per-department membership listing carries it.
//
// READ-ONLY, and off by default: it costs a tenant token and ~3 API calls per
// department, which is not something a measurement script should do every run.
if (process.argv.includes("--lark")) {
  const tokenRes = await fetch("https://open.larksuite.com/open-apis/auth/v3/tenant_access_token/internal", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ app_id: env.LARK_APP_ID, app_secret: env.LARK_APP_SECRET }),
  }).then((r) => r.json());
  if (!tokenRes.tenant_access_token) {
    out.lark = { error: `no tenant token: ${JSON.stringify(tokenRes).slice(0, 200)}` };
  } else {
    const token = tokenRes.tenant_access_token;
    // larkGet unwraps `data`; `scopes` is one of the endpoints that HAS one.
    const get = async (q) => {
      const j = await fetch(`https://open.larksuite.com${q}`, {
        headers: { Authorization: `Bearer ${token}` },
      }).then((r) => r.json());
      if (j.code !== 0) throw new Error(`${q} -> ${j.code} ${j.msg}`);
      return j.data ?? j;
    };

    const scope = await get(
      "/open-apis/contact/v3/scopes?user_id_type=open_id&department_id_type=open_department_id&page_size=100"
    );
    const queue = [...(scope.department_ids ?? [])];
    const seen = new Set();
    const members = new Map(); // open_department_id -> Set(open_id)

    while (queue.length) {
      const d = queue.shift();
      if (seen.has(d)) continue;
      seen.add(d);

      const kids = await get(
        `/open-apis/contact/v3/departments/${encodeURIComponent(d)}/children?department_id_type=open_department_id&page_size=50`
      );
      for (const c of kids.items ?? []) if (!seen.has(c.open_department_id)) queue.push(c.open_department_id);

      const ids = new Set();
      let pageToken = "";
      for (;;) {
        const data = await get(
          `/open-apis/contact/v3/users/find_by_department?department_id=${encodeURIComponent(d)}` +
            `&department_id_type=open_department_id&user_id_type=open_id&page_size=50` +
            `${pageToken ? `&page_token=${pageToken}` : ""}`
        );
        for (const u of data.items ?? []) if (u.open_id) ids.add(u.open_id);
        if (!data.has_more || !data.page_token) break;
        pageToken = data.page_token;
      }
      members.set(d, ids);
    }

    const perPerson = new Map();
    for (const [d, ids] of members) {
      for (const id of ids) {
        if (!perPerson.has(id)) perPerson.set(id, new Set());
        perPerson.get(id).add(d);
      }
    }

    // THE TEST THAT DECIDES WHETHER THIS TREE IS USABLE AS A DEPARTMENT.
    // If Lark's partition were the Company Brain's, the eight people carrying
    // role_key = 'maintenance' would sit together. Reported per department so
    // the answer is a distribution rather than a verdict.
    const byOpenId = new Map(employees.filter((e) => e.lark_open_id).map((e) => [e.lark_open_id, e]));
    const maint = employees.filter((e) => e.role_key === "maintenance");
    const dist = [...members.entries()]
      .map(([d, ids]) => ({
        department: d,
        size: ids.size,
        maintenanceRolePeople: maint.filter((e) => e.lark_open_id && ids.has(e.lark_open_id)).length,
        emailDomains: tally([...ids].map((id) => byOpenId.get(id)).filter(Boolean), (e) =>
          e.email ? String(e.email).split("@")[1] : "(no email)"
        ),
      }))
      .sort((a, b) => b.size - a.size);

    out.lark = {
      departmentsWalked: seen.size,
      peopleWithAtLeastOneDepartment: perPerson.size,
      departmentsPerPerson: tally([...perPerson.values()], (s) => s.size),
      employeesWithLarkOpenId: byOpenId.size,
      employeesThatWouldGetNoDepartment: byOpenId.size - [...perPerson.keys()].filter((id) => byOpenId.has(id)).length,
      maintenanceRoleSpreadAcross: dist.filter((d) => d.maintenanceRolePeople > 0).length,
      byDepartment: dist,
      userObjectCarriesDepartmentIds: false, // measured: users/batch returns 8 keys, none of them departments
    };
  }
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
if (process.argv.includes("--json")) {
  console.log(JSON.stringify(out, null, 2));
} else {
  const line = (k, v) => console.log(`  ${String(k).padEnd(44)} ${v}`);
  console.log(`\nDEPARTMENT OWNERSHIP — what the schema carries today (${out.measuredAt})\n`);

  console.log(`CONNECTIONS (${connections.length})`);
  for (const c of connections) line(c.key, `${c.kind.padEnd(12)} ${c.status.padEnd(7)} ${c.name}`);
  line("has a department column", out.connectionHasDepartmentColumn ? "YES" : "NO");
  console.log("");

  console.log("ASSISTANTS / SOURCES");
  for (const a of assistants) line(`assistant ${a.key}`, `${a.status ?? ""} ${a.name}`);
  for (const s of assistantSources) line(`${s.assistant_key} reads`, s.connection_key);
  line("tool_sources rows", toolSources.length);
  console.log("");

  console.log(`EMPLOYEES (${out.employees.rows}, ${out.employees.active} active)`);
  line("team is set on", `${out.employees.teamNonNull} of ${out.employees.rows}`);
  for (const [k, n] of Object.entries(out.employees.teamValues)) line(`  team = ${k}`, n);
  line("role (0001's free text) is set on", `${out.employees.roleNonNull} of ${out.employees.rows}`);
  for (const [k, n] of Object.entries(out.employees.roleValues)) line(`  role = ${k}`, n);
  line("has a department column", out.employeeHasDepartmentColumn ? "YES" : "NO");
  console.log("  role_key:");
  for (const [k, n] of Object.entries(out.employees.byRoleKey)) line(`  ${k}`, n);
  console.log("  email domain:");
  for (const [k, n] of Object.entries(out.employees.byEmailDomain)) line(`  ${k}`, n);
  console.log("");

  console.log(`TEAMS TABLE (${teams.length} rows)`);
  for (const t of teams) line(t.name, t.description ?? "");
  console.log("");

  console.log(`ROLES (${roles.length})`);
  line("keys", roles.map((r) => r.key + (r.is_default ? "*" : "")).join(", "));
  console.log("");

  console.log(`KNOWLEDGE DOCUMENTS (${out.knowledgeDocuments.rows})`);
  for (const [k, n] of Object.entries(out.knowledgeDocuments.bySource)) line(`source = ${k}`, n);
  for (const [k, n] of Object.entries(out.knowledgeDocuments.byDocType)) line(`doc_type = ${k}`, n);
  line("has a department column", out.knowledgeHasDepartmentColumn ? "YES" : "NO");
  console.log("  first tag (the wiki breadcrumb root):");
  for (const [k, n] of Object.entries(out.knowledgeDocuments.topTag)) line(`  ${k}`, n);
  console.log("");

  console.log("BUSINESS TABLES — the rows 16.B.9 calls SHARED");
  for (const [t, n] of Object.entries(out.businessTables)) line(t, n ?? "(unreadable)");
  line("service_lines with a lark_record_id", out.serviceLinesFromLark);
  line("service_lines with no website", out.serviceLinesWithoutWebsite);
  console.log("");

  console.log("WHO WOULD LOSE ACCESS IF A DEPARTMENT FILTER WERE SWITCHED ON");
  line("roles holding the `knowledge` capability", out.knowledgeRoles.join(", "));
  line("active people who can read SOPs today", out.canReadKnowledgeToday);
  console.log("  candidate user->department seedings:");
  for (const [k, n] of Object.entries(out.candidateDepartmentSeeds)) line(`  ${k}`, n);
  console.log("");

  if (out.lark) {
    console.log("LARK'S OWN DEPARTMENT TREE — is it the same partition?");
    if (out.lark.error) {
      line("unreadable", out.lark.error);
    } else {
      line("departments walked", out.lark.departmentsWalked);
      line("people with at least one department", out.lark.peopleWithAtLeastOneDepartment);
      line("departments per person", JSON.stringify(out.lark.departmentsPerPerson));
      line("employees that would get no department", out.lark.employeesThatWouldGetNoDepartment);
      line("the 8 maintenance-role staff sit in", `${out.lark.maintenanceRoleSpreadAcross} different Lark departments`);
      for (const d of out.lark.byDepartment) {
        line(
          `  ${d.department.slice(0, 16)} (${d.size})`,
          `${d.maintenanceRolePeople} maintenance-role  ${JSON.stringify(d.emailDomains)}`
        );
      }
    }
    console.log("");
  }
}
