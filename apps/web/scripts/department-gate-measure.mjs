#!/usr/bin/env node
/**
 * MEASURE LEVEL 1 (USER → DEPARTMENT "MAY ASK") BEFORE BUILDING THE GATE.
 *
 * 16.B.11's original text found `role_assistants` (level 2, role → agent)
 * gating nothing and fixed it in 0108. 16.B.9/16.B.10 then built level 0
 * (department ROW VISIBILITY — `employee_departments`, `department_row_visible()`)
 * for the knowledge corpus. What is still missing is level 1: a person may be a
 * row-visibility member of a department, or their role may reach a specific
 * agent, and NEITHER of those is currently "may this person address this
 * agent's owning department at all" — nothing computes that question today.
 *
 * READ-ONLY. It writes nothing.
 *
 *   node scripts/department-gate-measure.mjs
 *   node scripts/department-gate-measure.mjs --json
 *
 * THE TWO TRAPS THIS FILE INHERITS RATHER THAN RE-LEARNS: PostgREST returns an
 * ERROR for a column that does not exist, which reads as "no rows" if
 * unchecked; `.select()` stops at 1000 rows with no warning. `selectAll()`
 * handles both.
 */
import { loadEnvLocal, v2Client, selectAll } from "./corpus-measure.mjs";

const env = loadEnvLocal();
const sb = v2Client(env);

function tally(rows, pick) {
  const m = new Map();
  for (const r of rows) {
    const k = pick(r);
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return Object.fromEntries([...m.entries()].sort((a, b) => b[1] - a[1]));
}

async function hasColumn(table, column) {
  const { error } = await sb.from(table).select(column).limit(1);
  return !error;
}

const out = { measuredAt: new Date().toISOString() };

// ---------------------------------------------------------------------------
// 1. What exists today: departments, assistants, the level-2 and level-0 edges
// ---------------------------------------------------------------------------
const departments = await selectAll(sb, "departments", "key, name, status", "key");
out.departments = departments;

out.assistantsHasDepartmentColumn = await hasColumn("assistants", "department_key");
const assistants = await selectAll(sb, "assistants", "key, name, status", "key");
out.assistants = assistants;

const employeeDepartments = await selectAll(
  sb,
  "employee_departments",
  "employee_id, department_key, source",
  "employee_id"
);
out.employeeDepartments = {
  rows: employeeDepartments.length,
  bySource: tally(employeeDepartments, (r) => r.source),
  byDepartment: tally(employeeDepartments, (r) => r.department_key),
};

const roleAssistants = await selectAll(sb, "role_assistants", "role_key, assistant_key", "role_key");
out.roleAssistants = {
  rows: roleAssistants.length,
  byAssistant: tally(roleAssistants, (r) => r.assistant_key),
  roles: roleAssistants.filter((r) => r.assistant_key === "mira").map((r) => r.role_key).sort(),
};

const roles = await selectAll(sb, "roles", "key, name, is_default", "key");
out.roles = roles;

const roleCapabilities = await selectAll(sb, "role_capabilities", "role_key, capability_key", "role_key");
out.roleCapabilities = roleCapabilities;

const capabilities = await selectAll(sb, "capabilities", "key, label", "key");
out.capabilityKeysExisting = capabilities.map((c) => c.key);
out.departmentCapabilityAlreadyExists = capabilities.some((c) => c.key.startsWith("department."));

const employees = await selectAll(
  sb,
  "employees",
  "id, full_name, role_key, active, is_super_admin",
  "id"
);
out.employees = { rows: employees.length, active: employees.filter((e) => e.active).length };

// ---------------------------------------------------------------------------
// 2. The population a Level 1 gate would touch, computed exactly the way
//    0108 computed it for Level 2 — "who reaches mira today".
// ---------------------------------------------------------------------------
const rolesReachingMira = new Set(out.roleAssistants.roles);
out.employeesReachingMiraViaLevel2 = employees.filter(
  (e) => e.active && (e.is_super_admin || rolesReachingMira.has(e.role_key))
).length;

// The candidate seed for the new capability: every role except suspended,
// mirroring role_assistants' own seed (`select key from roles where key <>
// 'suspended'`) and 0108's measured justification for it — the only role that
// reaches no agent today is suspended, whose holders the whitelist already
// refuses.
const nonSuspendedRoles = roles.filter((r) => r.key !== "suspended").map((r) => r.key);
out.candidateDepartmentCapabilitySeed = {
  roles: nonSuspendedRoles.sort(),
  employeesCovered: employees.filter(
    (e) => e.active && (e.is_super_admin || nonSuspendedRoles.includes(e.role_key))
  ).length,
};

// THE ACCIDENT NAMED IN THE ITEM: every real employee_departments member also
// reaches mira via level 2 today, which is what makes the two currently
// indistinguishable in practice.
const deptMemberIds = new Set(employeeDepartments.map((r) => r.employee_id));
const deptMembers = employees.filter((e) => deptMemberIds.has(e.id));
out.deptMembersAlsoReachingMira = deptMembers.filter(
  (e) => e.active && (e.is_super_admin || rolesReachingMira.has(e.role_key))
).length;

// ---------------------------------------------------------------------------
// 3. What a NEW agent registered without a department would do, if the
//    column existed and were NOT NULL — this is the property the migration's
//    constraint has to establish, reported here as a plan rather than a check.
// ---------------------------------------------------------------------------
out.assistantsWithoutDepartment = out.assistantsHasDepartmentColumn
  ? (await selectAll(sb, "assistants", "key, department_key", "key")).filter((a) => !a.department_key)
  : "(column does not exist yet)";

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
if (process.argv.includes("--json")) {
  console.log(JSON.stringify(out, null, 2));
} else {
  const line = (k, v) => console.log(`  ${String(k).padEnd(46)} ${v}`);
  console.log(`\nDEPARTMENT ASK-GATE (16.B.11 level 1) — measured ${out.measuredAt}\n`);

  console.log(`DEPARTMENTS (${departments.length})`);
  for (const d of departments) line(d.key, `${d.status}  ${d.name}`);
  console.log("");

  console.log(`ASSISTANTS (${assistants.length})`);
  line("assistants.department_key column exists", out.assistantsHasDepartmentColumn ? "YES" : "NO");
  for (const a of assistants) line(a.key, `${a.status ?? ""} ${a.name}`);
  console.log("");

  console.log(`LEVEL 0 — employee_departments (row-visibility, 0123)`);
  line("rows", out.employeeDepartments.rows);
  for (const [k, n] of Object.entries(out.employeeDepartments.bySource)) line(`  source = ${k}`, n);
  for (const [k, n] of Object.entries(out.employeeDepartments.byDepartment)) line(`  department = ${k}`, n);
  console.log("");

  console.log(`LEVEL 2 — role_assistants (role -> agent, 0108, enforced)`);
  line("rows", out.roleAssistants.rows);
  line("roles reaching mira", out.roleAssistants.roles.join(", "));
  console.log("");

  console.log(`ROLES (${roles.length})`);
  line("keys", roles.map((r) => r.key + (r.is_default ? "*" : "")).join(", "));
  console.log("");

  console.log("CAPABILITIES");
  line("existing keys", out.capabilityKeysExisting.join(", "));
  line("a department.* key already exists", out.departmentCapabilityAlreadyExists ? "YES" : "NO (this is the first)");
  console.log("");

  console.log(`EMPLOYEES (${out.employees.rows}, ${out.employees.active} active)`);
  line("reach mira today via level 2 alone", out.employeesReachingMiraViaLevel2);
  line("candidate department.maintenance seed roles", out.candidateDepartmentCapabilitySeed.roles.join(", "));
  line("  employees that seed would cover", out.candidateDepartmentCapabilitySeed.employeesCovered);
  line(
    "  gap vs level 2's reach (must be 0 to stay behaviour-preserving)",
    out.employeesReachingMiraViaLevel2 - out.candidateDepartmentCapabilitySeed.employeesCovered
  );
  console.log("");

  console.log("THE ACCIDENT THE ITEM NAMES");
  line("real employee_departments members", deptMembers.length);
  line("  of those, also reaching mira via level 2 today", out.deptMembersAlsoReachingMira);
  line(
    "  (equal counts is WHY the two currently look like one relationship)",
    deptMembers.length === out.deptMembersAlsoReachingMira ? "confirmed equal" : "already diverge"
  );
  console.log("");

  console.log("ASSISTANTS WITH NO DEPARTMENT DECLARED");
  if (Array.isArray(out.assistantsWithoutDepartment)) {
    line("count", out.assistantsWithoutDepartment.length);
    for (const a of out.assistantsWithoutDepartment) line(`  ${a.key}`, "no department_key");
  } else {
    line("column", out.assistantsWithoutDepartment);
  }
  console.log("");
}
