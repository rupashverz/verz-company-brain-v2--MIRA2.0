#!/usr/bin/env node
/**
 * 16.B.9 — does department ownership actually refuse anything?
 *
 *   node evals/dept-scope.mjs                # pure rules + database, if applied
 *   node evals/dept-scope.mjs --require-db   # fail if 0123 has not been applied
 *
 * ── THE HONEST LIMIT OF THIS SUITE, STATED FIRST ────────────────────────────
 *
 * **VERZ HAS ONE DEPARTMENT.** Every refusal below is constructed, not
 * observed: there is no second department whose documents this could be caught
 * leaking. So the cases marked NOT EXERCISED are exactly that — the rule is
 * shown to reject a shape, in memory, and nobody has ever presented that shape
 * to the live system. Calling those a pass would be the vacuous-corroboration
 * failure this repo has already been bitten by twice (CP8, and the merge
 * detector that read "0 candidates" as success after its own signal had been
 * tidied away).
 *
 * What IS exercised for real: the six live connections each declare a class,
 * exactly one of them is a department's, and every knowledge document that was
 * readable before 0123 is readable after it.
 *
 * ── WHY THE RULE IS IMPORTED RATHER THAN RESTATED ───────────────────────────
 *
 * `classify()` lives in `scripts/dept-ownership.mjs` and both syncs call it.
 * A suite that re-implemented "what a valid declaration looks like" would prove
 * the suite agrees with itself — the failure `readFixtureDates()` is named for.
 */
import { classify, assertCompanyScope, assertDepartmentScope } from "../scripts/dept-ownership.mjs";
import { loadEnvLocal, v2Client, selectAll } from "../scripts/corpus-measure.mjs";

const REQUIRE_DB = process.argv.includes("--require-db");

let pass = 0;
let fail = 0;
const notExercised = [];

function ok(name, cond, detail = "") {
  if (cond) {
    pass++;
    console.log(`  PASS  ${name}${detail ? `  — ${detail}` : ""}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}${detail ? `  — ${detail}` : ""}`);
  }
}

/** Assert that a call throws, and that its message says WHY rather than "error". */
function refuses(name, fn, mustMention) {
  let msg = null;
  try {
    fn();
  } catch (e) {
    msg = String(e.message ?? e);
  }
  if (msg === null) {
    fail++;
    console.log(`  FAIL  ${name}  — did not refuse`);
    return;
  }
  // A refusal whose message does not name the reason is a refusal nobody can
  // act on. `isExternalDomain` gets this right; so must this.
  ok(name, msg.toLowerCase().includes(mustMention.toLowerCase()), msg.slice(0, 110));
}

console.log("\n16.B.9 — DEPARTMENT OWNERSHIP AT INGEST\n");
console.log("THE RULE, in memory");

// The two shapes that exist today.
ok(
  "a company source classifies",
  classify({ key: "lark", scope: "company", department_key: null }).scope === "company"
);
ok(
  "a department source yields its department",
  classify({ key: "lark_wiki", scope: "department", department_key: "maintenance" }).departmentKey ===
    "maintenance"
);

// UN-SCOPED MEANS PRIVATE, NEVER SHARED (16.B.9). The failure that matters is a
// leak, so absence has to refuse rather than default to the permissive class.
refuses(
  "an undeclared source is refused, not treated as company-wide",
  () => classify({ key: "some_new_base", scope: null, department_key: null }),
  "has not declared a scope"
);
refuses(
  "an unrecognised scope falls to the strict path",
  () => classify({ key: "x", scope: "everyone_please", department_key: null }),
  "unrecognised scope"
);
refuses(
  "department-scoped with no department is refused",
  () => classify({ key: "x", scope: "department", department_key: null }),
  "names no department"
);
refuses(
  "company-scoped that also names a department is refused",
  () => classify({ key: "x", scope: "company", department_key: "sales" }),
  "cannot both be true"
);

console.log("\nTHE SECOND DEPARTMENT — constructed, because none exists");

// A Sales Lark base registered against Sales, handed to the sync that writes
// clients/websites/contacts/service_lines. Those tables have no department
// column, so writing would file one department's records as everybody's.
refuses(
  "a department's Base may not feed the company-shared tables",
  () =>
    assertCompanyScope(classify({ key: "lark_sales", scope: "department", department_key: "sales" }), [
      "clients",
      "service_lines",
    ]),
  "company-shared tables with no department column"
);
notExercised.push("a department's Base feeding the shared tables — no second Base exists");

// And the mirror: a company source handed to the sync that must stamp an owner.
refuses(
  "a company source may not feed a table whose rows must name an owner",
  () => assertDepartmentScope(classify({ key: "freshdesk", scope: "company", department_key: null })),
  "company-scoped",
);
notExercised.push("a company source feeding knowledge_documents — no such sync exists");

console.log("\nTHE MIGRATE-BEFORE-DEPLOY WINDOW — 0123 merged, not yet applied");

// The two assertions must differ on `pending`, and getting this backwards in
// either direction is a real failure: refuse everywhere and the live 02:45 Lark
// cron breaks for the hours between merge and push; proceed everywhere and the
// wiki sync writes 15 untagged documents, which is the 2,421 service lines.
{
  const pending = { key: "lark", scope: "pending", departmentKey: null };
  ok(
    "the company sync proceeds during the window",
    assertCompanyScope(pending, ["clients"]).scope === "pending"
  );
  refuses(
    "the department sync refuses during the window",
    () => assertDepartmentScope({ key: "lark_wiki", scope: "pending", departmentKey: null }),
    "no department to stamp"
  );
}

console.log("\nTODAY'S TWO CONNECTIONS");

// The pair that DOES hold today, so the suite is not only refusals.
ok(
  "today's lark connection passes the company assertion",
  assertCompanyScope(classify({ key: "lark", scope: "company", department_key: null }), ["clients"]).scope ===
    "company"
);
ok(
  "today's lark_wiki connection yields maintenance",
  assertDepartmentScope(classify({ key: "lark_wiki", scope: "department", department_key: "maintenance" })) ===
    "maintenance"
);

// ---------------------------------------------------------------------------
// The live half
// ---------------------------------------------------------------------------
console.log("\nTHE LIVE DATABASE");

const env = loadEnvLocal();
const hasCredentials = Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);

let applied = true;
let sb = null;
if (!hasCredentials) {
  applied = false;
} else {
  sb = v2Client(env);
  const { error } = await sb.from("connections").select("key, scope, department_key").limit(1);
  if (error) applied = false;
}

if (!applied) {
  if (!hasCredentials) {
    console.log("  SKIPPED — no Supabase credentials in this environment (expected in CI / npm run gate).");
    console.log("  Nothing below was checked. The rule sections above are unaffected — they need no network.");
  } else {
    console.log("  SKIPPED — migration 0123 has not been applied to this database.");
    console.log("  Nothing below was checked. This run says nothing about the live schema,");
    console.log("  and reporting it as a pass would be the vacuous corroboration CP8 names.");
  }
  if (REQUIRE_DB) {
    console.log("  --require-db was passed, so this counts as a failure.");
    fail++;
  }
} else {
  const connections = await selectAll(sb, "connections", "key, name, scope, department_key", "key");

  // EVERY source declares. This is the assertion that makes the column not
  // decorative: a connection added later without a class cannot pass it.
  ok(
    "every connection declares a scope",
    connections.every((c) => c.scope === "company" || c.scope === "department"),
    connections.map((c) => `${c.key}=${c.scope ?? "null"}`).join(" ")
  );

  // WAS "exactly one connection is a department's, and it is the wiki", and it
  // had been FAILING SINCE MIGRATION 0139 — which made `ticket_synthesis`
  // department-scoped too, correctly. Nobody saw it because this is a live
  // suite: it self-skips in CI and in `gate:push`, both of which run without
  // credentials, so it is red only on a machine that can actually reach the
  // database. Found 2026-08-29 while checking that Phase G's vector arm had not
  // broken retrieval scoping; it had not, and this was already broken.
  //
  // The assertion was counting instead of checking a property. A second
  // department-scoped connection is exactly what this system is supposed to
  // grow, so "exactly one" was guaranteed to go stale — and when it did it
  // failed for a reason that had nothing to do with what it protects. What
  // actually matters is that a department-scoped connection NAMES a real
  // department, since that key is what `department_row_visible()` reads.
  const deptScoped = connections.filter((c) => c.scope === "department");
  ok(
    "every department-scoped connection names a real department",
    deptScoped.length > 0 &&
      deptScoped.every((c) => typeof c.department_key === "string" && c.department_key.length > 0),
    deptScoped.map((c) => `${c.key}->${c.department_key ?? "(none)"}`).join(", ") || "(none)"
  );
  ok(
    "...and the wiki is still one of them",
    deptScoped.some((c) => c.key === "lark_wiki" && c.department_key === "maintenance"),
    "the SOP corpus is the one whose scope the retrieval tests depend on"
  );

  // The five that feed clients/websites/contacts/tickets/site_checks/employees.
  ok(
    "the five company sources own nothing",
    connections.filter((c) => c.scope === "company").every((c) => c.department_key === null),
    `${connections.filter((c) => c.scope === "company").length} company sources`
  );

  const docs = await selectAll(
    sb,
    "knowledge_documents",
    "id, title, source, department_key, shared_at, deleted_at",
    "id"
  );

  // BEHAVIOUR-PRESERVING ON THE DAY IT LANDS. Every document that was readable
  // before 0123 must still be readable after it. Since 0123 changes no read
  // path, the only way that could fail is a row left unpublished — so the
  // assertion is on `shared_at`, which is what 16.B.10's filter will consult.
  const unpublished = docs.filter((d) => d.shared_at === null);
  ok(
    "no document lost its company-wide visibility",
    unpublished.length === 0,
    unpublished.length ? unpublished.map((d) => d.title).join(", ") : `all ${docs.length} published`
  );

  // Ownership came from the source, not from a hand-tag.
  const wiki = docs.filter((d) => d.source === "lark_wiki");
  ok(
    "every wiki document is owned by maintenance",
    wiki.length > 0 && wiki.every((d) => d.department_key === "maintenance"),
    `${wiki.filter((d) => d.department_key === "maintenance").length}/${wiki.length}`
  );

  // The rows that predate ingest-time ownership, named rather than hidden.
  const unowned = docs.filter((d) => d.department_key === null);
  console.log(
    `  NOTE  ${unowned.length} document(s) carry no owner — no connection declared one: ` +
      (unowned.map((d) => `${d.title} [source=${d.source}]`).join("; ") || "none")
  );

  // The rule, as the database computes it. Called for a real employee against
  // the two shapes that matter. It is not on the answering path yet, so this
  // proves the FUNCTION and not the SYSTEM, and says so.
  const emp = (await selectAll(sb, "employees", "id, full_name, role_key, is_super_admin", "id")).find(
    (e) => e.role_key === "maintenance" && !e.is_super_admin
  );
  if (!emp) {
    console.log("  NOTE  no non-super-admin maintenance employee to test the predicate against");
  } else {
    const call = async (dept, sharedAt) => {
      const { data, error } = await sb.rpc("department_row_visible", {
        p_employee_id: emp.id,
        p_department_key: dept,
        p_shared_at: sharedAt,
      });
      if (error) throw new Error(`department_row_visible: ${error.message}`);
      return data;
    };
    ok("published row is visible", (await call(null, new Date().toISOString())) === true);
    ok("own department's private row is visible", (await call("maintenance", null)) === true);
    ok(
      "unowned AND unpublished is NOT visible",
      (await call(null, null)) === false,
      "absence is a refusal, not a default"
    );
    notExercised.push(
      "another department's private row refused — needs a second departments row to construct"
    );
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
if (notExercised.length) {
  console.log("\nNOT EXERCISED (constructed, never observed — one department exists):");
  for (const n of notExercised) console.log(`  · ${n}`);
}
console.log("");

// `process.exitCode`, NEVER `process.exit()` — evals/renewal-queue.mjs already
// records why: tearing the process down while a Supabase keep-alive socket is
// still closing trips a libuv assertion on Windows and exits 127, which reads
// as "command not found" rather than as a failed suite. Hit here on the first
// run, exactly as documented there.
process.exitCode = fail === 0 ? 0 : 1;
