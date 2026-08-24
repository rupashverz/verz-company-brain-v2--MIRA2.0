#!/usr/bin/env node
/**
 * MEASURE THE PROJECT_MANAGER CASE BEFORE BUILDING ABAC AROUND IT (16.B.14).
 *
 * 16.B.14 names one concrete test: "can a Project Manager see only their own
 * projects". Before designing a row-level rule around that, this answers what
 * the item itself asks to be answered first — is `project_manager` a name, an
 * id, or an email; how populated is it; does anyone hold the role today; and
 * would switching a rule on change what any real person currently sees.
 *
 * READ-ONLY. It writes nothing.
 *
 *   node scripts/pm-scope-measure.mjs
 *   node scripts/pm-scope-measure.mjs --json
 */
import { loadEnvLocal, v2Client, selectAll } from "./corpus-measure.mjs";

const env = loadEnvLocal();
const sb = v2Client(env);

async function hasColumn(table, column) {
  const { error } = await sb.from(table).select(column).limit(1);
  return !error;
}

const out = { measuredAt: new Date().toISOString() };

// ---------------------------------------------------------------------------
// 1. The column itself — three candidates, only one of them documented as
//    ever actually read (0086: "Staff assignment lives on
//    maintenance_plans.pm_name, which is populated and actually read").
// ---------------------------------------------------------------------------
out.columnsExist = {
  project_manager_bare: await hasColumn("maintenance_plans", "project_manager"),
  project_manager_raw: await hasColumn("maintenance_plans", "project_manager_raw"),
  pm_id: await hasColumn("maintenance_plans", "pm_id"),
  pm_name: await hasColumn("maintenance_plans", "pm_name"),
};

const { count: totalPlans } = await sb.from("maintenance_plans").select("id", { count: "exact", head: true });
out.totalPlans = totalPlans;

async function populatedCount(column) {
  if (!out.columnsExist[column === "project_manager_raw" ? "project_manager_raw" : column]) return null;
  const { count } = await sb
    .from("maintenance_plans")
    .select("id", { count: "exact", head: true })
    .not(column, "is", null);
  return count;
}

out.populated = {
  project_manager_raw: await populatedCount("project_manager_raw"),
  pm_id: await populatedCount("pm_id"),
  pm_name: await populatedCount("pm_name"),
};

// distinct pm_name values, sampled across every populated row (paginated —
// .select() caps at 1000, and this table has 4,500+ rows).
const pmNameRows = await selectAll(sb, "maintenance_plans", "pm_name", "id");
const pmNameNonNull = pmNameRows.filter((r) => r.pm_name);
const distinctPmNames = new Set(pmNameNonNull.map((r) => r.pm_name.trim()));
out.pmName = {
  rowsWithValue: pmNameNonNull.length,
  distinctValues: distinctPmNames.size,
  sample: [...distinctPmNames].sort().slice(0, 40),
};

const pmRawRows = await selectAll(sb, "maintenance_plans", "project_manager_raw", "id");
const distinctPmRaw = new Set(pmRawRows.filter((r) => r.project_manager_raw != null).map((r) => r.project_manager_raw));
out.projectManagerRaw = { distinctValues: distinctPmRaw.size };

// ---------------------------------------------------------------------------
// 2. Who holds the project_manager ROLE today, and what it grants
// ---------------------------------------------------------------------------
const roles = await selectAll(sb, "roles", "key, name, is_default", "key");
out.roleExists = roles.some((r) => r.key === "project_manager");

const roleCaps = await selectAll(sb, "role_capabilities", "role_key, capability_key", "role_key");
out.projectManagerCapabilities = roleCaps.filter((r) => r.role_key === "project_manager").map((r) => r.capability_key);

const employees = await selectAll(sb, "employees", "id, full_name, email, role_key, active, is_super_admin", "id");
out.employees = { total: employees.length, active: employees.filter((e) => e.active).length };
const pmEmployees = employees.filter((e) => e.role_key === "project_manager");
out.projectManagerEmployees = {
  count: pmEmployees.length,
  active: pmEmployees.filter((e) => e.active).length,
  names: pmEmployees.map((e) => e.full_name),
};

// ---------------------------------------------------------------------------
// 3. Would a pm_name <-> employees.full_name rule match anybody real?
//    Case/space-normalised comparison, the same normalisation this codebase
//    already applies to searchable name columns (0057).
// ---------------------------------------------------------------------------
function normalise(s) {
  return String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}
const employeeNamesNorm = new Map(employees.map((e) => [normalise(e.full_name), e]));
const pmNameMatches = [];
for (const name of distinctPmNames) {
  const hit = employeeNamesNorm.get(normalise(name));
  if (hit) pmNameMatches.push({ pm_name: name, employee: hit.full_name, employee_id: hit.id, role_key: hit.role_key });
}
out.pmNameVsEmployeeNameOverlap = {
  distinctPmNames: distinctPmNames.size,
  matchedAgainstAnEmployee: pmNameMatches.length,
  matches: pmNameMatches,
};

// ---------------------------------------------------------------------------
// 4. THE BEHAVIOUR-PRESERVING QUESTION: does anyone real lose anything today?
// ---------------------------------------------------------------------------
// There being 0 active employees on role_key='project_manager' is, on its
// own, the whole answer — a rule scoped to a role nobody holds affects nobody
// by construction, independent of what the match column turns out to be.
out.wouldChangeAnyoneToday = out.projectManagerEmployees.active > 0;

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
if (process.argv.includes("--json")) {
  console.log(JSON.stringify(out, null, 2));
} else {
  const line = (k, v) => console.log(`  ${String(k).padEnd(50)} ${v}`);
  console.log(`\nPROJECT_MANAGER ROW-SCOPE MEASUREMENT (16.B.14) — ${out.measuredAt}\n`);

  console.log("COLUMNS ON maintenance_plans");
  for (const [k, v] of Object.entries(out.columnsExist)) line(k, v ? "exists" : "does NOT exist");
  console.log("");

  console.log(`POPULATION (of ${out.totalPlans} maintenance_plans rows)`);
  for (const [k, v] of Object.entries(out.populated)) line(k, v === null ? "(column absent)" : v);
  console.log("");

  console.log("pm_name (the one 0086 says is actually read)");
  line("rows with a value", out.pmName.rowsWithValue);
  line("distinct values", out.pmName.distinctValues);
  console.log("  sample:", out.pmName.sample.slice(0, 15).join(" | "));
  console.log("");

  console.log("project_manager_raw (Laravel's raw int, no FK — 0017)");
  line("distinct values", out.projectManagerRaw.distinctValues);
  console.log("");

  console.log("ROLE project_manager");
  line("role row exists", out.roleExists);
  line("capabilities granted", out.projectManagerCapabilities.join(", ") || "(none)");
  line("active employees on this role", out.projectManagerEmployees.active);
  line("total employees on this role (incl. inactive)", out.projectManagerEmployees.count);
  console.log("");

  console.log("pm_name vs employees.full_name (case/space-normalised)");
  line("distinct pm_name values", out.pmNameVsEmployeeNameOverlap.distinctPmNames);
  line("matched an existing employee by name", out.pmNameVsEmployeeNameOverlap.matchedAgainstAnEmployee);
  for (const m of out.pmNameVsEmployeeNameOverlap.matches.slice(0, 15)) {
    console.log(`    "${m.pm_name}" == ${m.employee} (${m.role_key ?? "no role"})`);
  }
  console.log("");

  console.log("WOULD SWITCHING A project_manager ROW-SCOPE RULE ON CHANGE ANYTHING TODAY?");
  line("active employees holding role_key='project_manager'", out.projectManagerEmployees.active);
  line("=> changes real production access today", out.wouldChangeAnyoneToday ? "YES — see above" : "NO — nobody holds the role");
  console.log("");
}
