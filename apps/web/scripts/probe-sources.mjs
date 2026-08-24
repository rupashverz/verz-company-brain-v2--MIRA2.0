#!/usr/bin/env node
/**
 * 16.B.12 — prove that `assistant_sources` now REFUSES, with real ids.
 *
 *   npm run probe:sources
 *
 * ── WHY A PROBE AND NOT ONLY AN EVAL ────────────────────────────────────────
 *
 * A gate that lets everything through is indistinguishable from no gate. The
 * seeds in 0117 are written so that nobody loses a tool on the day it lands —
 * which is the condition under which a fail-closed control is safe to switch
 * on, and is also the condition under which the whole thing could be inert and
 * nobody would notice. `npm run eval:sources` proves the DECLARATIONS are
 * consistent; this proves the RULE bites, against the live rows.
 *
 * ── IT WRITES NOTHING, AND THAT IS ENFORCED BY POSTGRES, NOT BY CARE ────────
 *
 * Every mutation happens inside ONE transaction that ends in ROLLBACK. That is
 * stronger than the arm/observe/disarm shape `probe-provider-guard.mjs` and
 * `probe-channel-resolver.mjs` use, and it was chosen because this repo now has
 * several sessions sharing one working tree: an arm/disarm pair leaves a real
 * window in which `mira` is missing a data source, and from another session a
 * missing source is indistinguishable from a broken agent. An uncommitted
 * transaction has no such window — no other session ever sees it.
 *
 * It also lets the probe APPLY 0117 inside that transaction, so it runs the
 * migration file verbatim rather than a copy of its SQL. Postgres DDL is
 * transactional, so `create table`, the seeds and both functions all vanish on
 * rollback. Two things fall out of that for free: the probe works before the
 * migration is applied AND after it, and a syntax error in 0117 is found here
 * rather than by the coordinator.
 *
 * The PostgREST client is read-only and asserts the v2 project ref through
 * `v2Client()`; the last section re-reads through it after the rollback to
 * confirm the database is exactly as it was found.
 *
 * ── WHAT IT CANNOT EXERCISE, SAID PLAINLY ───────────────────────────────────
 *
 * There is ONE agent (`mira`) and there was no second one to give a different
 * source set to. Every refusal below is therefore demonstrated by REMOVING a
 * source from the only agent there is, inside the transaction. "A second agent
 * bounded differently from the first" is NOT EXERCISED, and is reported as
 * that rather than as a pass.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
// The target assertion lives in ONE place: v2Client() exits 2 on anything that
// is not the v2 project ref, which is what CLAUDE.md requires of every script
// that can reach a database.
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "..");
const REPO = path.resolve(WEB, "..", "..");
const MIGRATION = path.join(REPO, "supabase", "migrations", "0117_agent_sources.sql");

const AGENT = "mira";
const CHANNEL = "mira-lark";

const env = loadEnvLocal();
const db = v2Client(env); // exits 2 if this is not v2
const REF = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split(".")[0];

let failures = 0;
let notExercised = 0;
const check = (what, ok, detail = "") => {
  console.log(`  ${ok ? "pass" : "FAIL"}  ${what}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};
const unexercised = (what, why) => {
  console.log(`  NOT EXERCISED  ${what} — ${why}`);
  notExercised++;
};

// ---------------------------------------------------------------------------
// A direct Postgres client. `pg` is not a dependency of apps/web and must not
// become one — the web app talks PostgREST and nothing else. It is installed
// under `.tmp-clone/`, where this repo already keeps its direct-SQL
// diagnostics, and `probe-access-context.mjs` resolves it exactly this way.
// ---------------------------------------------------------------------------
function loadPg() {
  for (const anchor of [path.join(REPO, ".tmp-clone", "package.json"), path.join(WEB, "package.json")]) {
    try {
      return createRequire(anchor)("pg");
    } catch {
      /* next anchor */
    }
  }
  return null;
}

async function directClient() {
  const pg = loadPg();
  if (!pg) return null;
  if (!env.SUPABASE_DB_PASSWORD) return null;
  const url =
    `postgresql://postgres.${REF}:${encodeURIComponent(env.SUPABASE_DB_PASSWORD)}` +
    `@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres`;
  const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
  await c.connect();
  return c;
}

const rows = async (c, sql, params) => (await c.query(sql, params)).rows;
const toolsFor = async (c, agent) =>
  (await rows(c, "select tool_name from public.assistant_permitted_tools($1) order by 1", [agent])).map(
    (r) => r.tool_name
  );
const sourcesFor = async (c, agent) =>
  (
    await rows(c, "select connection_key from public.assistant_sources where assistant_key=$1 order by 1", [
      agent,
    ])
  ).map((r) => r.connection_key);
const missing = (before, after) => before.filter((t) => !after.includes(t));

console.log(`\nagent → data (16.B.12)`);
console.log(`project ${REF} · agent "${AGENT}" · channel "${CHANNEL}"\n`);

// ---------------------------------------------------------------------------
// 1. WHAT IS ACTUALLY THERE — the denominator for everything below
// ---------------------------------------------------------------------------
console.log(`1. the shape of the thing, read live`);
{
  const q = async (table, select) => {
    const { data, error } = await db.from(table).select(select);
    // Not optional. A bad column name returns an error and a null `data`,
    // which reads exactly like an empty table.
    if (error) throw new Error(`${table}: ${error.message}`);
    return data;
  };
  const conns = await q("connections", "key, name, kind, status");
  const srcs = await q("assistant_sources", "assistant_key, connection_key");
  const agents = await q("assistants", "key, name, status");
  const atools = await q("assistant_tools", "assistant_key, tool_name, enabled");
  const docs = await q("knowledge_documents", "source");

  const bySource = {};
  for (const d of docs) bySource[d.source ?? "(null)"] = (bySource[d.source ?? "(null)"] ?? 0) + 1;

  console.log(`   connections        ${conns.length}: ${conns.map((c) => c.key).sort().join(", ")}`);
  console.log(
    `   assistant_sources  ${srcs.length}: ${srcs
      .map((s) => `${s.assistant_key}→${s.connection_key}`)
      .sort()
      .join(", ")}`
  );
  console.log(`   assistants         ${agents.length}: ${agents.map((a) => `${a.key} (${a.status})`).join(", ")}`);
  console.log(
    `   assistant_tools    ${atools.length}, ${atools.filter((t) => t.enabled).length} enabled`
  );
  console.log(
    `   knowledge_documents ${docs.length} by source: ${Object.entries(bySource)
      .map(([k, v]) => `${k}=${v}`)
      .join(", ")}  <- 'lark_wiki' is a knowledge_documents value, not a connections key, until 0117`
  );
  console.log(
    `   A SOURCE IS A connections ROW — an external system, not a document and not a table.\n`
  );

  if (agents.length === 1) {
    unexercised(
      "a second agent bounded differently from the first",
      `there is one agent (${agents[0].key}); every refusal below removes a source from it instead`
    );
  }
  console.log("");
}

// ---------------------------------------------------------------------------
// 2. THE RULE, EXERCISED — inside a transaction that is rolled back
// ---------------------------------------------------------------------------
const direct = await directClient();
if (!direct) {
  console.error(
    "\nNOT EXERCISED — and that is a result, not a pass.\n" +
      "No direct Postgres client is reachable (`pg` under .tmp-clone, plus\n" +
      "SUPABASE_DB_PASSWORD in .env.local), so the rule could not be run at all.\n"
  );
  process.exit(3);
}

let rolledBack = false;
try {
  console.log(`2. applying 0117 inside a transaction that will be rolled back`);
  await direct.query("begin");
  await direct.query(readFileSync(MIGRATION, "utf8"));
  check("supabase/migrations/0117_agent_sources.sql executes", true, "run verbatim, not a copy of its SQL");

  // RLS on a new table is not automatic and this project has shipped a table
  // live-exposed through the anon key before. Asserted, not assumed.
  const [{ relrowsecurity }] = await rows(
    direct,
    "select relrowsecurity from pg_class where oid = 'public.tool_sources'::regclass"
  );
  check("tool_sources has RLS enabled", relrowsecurity === true);

  const baselineSources = await sourcesFor(direct, AGENT);
  const baselineTools = await toolsFor(direct, AGENT);
  console.log(`   after 0117: ${baselineSources.length} sources — ${baselineSources.join(", ")}`);
  console.log(`   offered:    ${baselineTools.length} tools — ${baselineTools.join(", ")}\n`);

  // ── 3. does it change behaviour for anybody today? ──────────────────────────
  console.log(`3. would switching this on take a tool away from anyone today?`);
  const codeTools = (
    await rows(direct, "select tool_name from public.assistant_tools where assistant_key=$1 and enabled order by 1", [
      AGENT,
    ])
  ).map((r) => r.tool_name);
  check(
    "every enabled tool is still offered after 0117",
    missing(codeTools, baselineTools).length === 0,
    missing(codeTools, baselineTools).length
      ? `lost ${missing(codeTools, baselineTools).join(", ")}`
      : `${baselineTools.length}/${codeTools.length}`
  );

  // The counterfactual the migration header claims, PROVEN rather than stated:
  // enforce the three rows that existed before 0117 and see what goes.
  await direct.query("savepoint s");
  await direct.query(
    "delete from public.assistant_sources where assistant_key=$1 and connection_key = any($2::text[])",
    [AGENT, ["lark_wiki", "live_checks"]]
  );
  const withOldThree = await toolsFor(direct, AGENT);
  const lostToOldThree = missing(baselineTools, withOldThree);
  console.log(
    `   with only the 3 rows that existed before 0117 (${(await sourcesFor(direct, AGENT)).join(", ")}):`
  );
  console.log(`   ${withOldThree.length} tools offered — LOST: ${lostToOldThree.join(", ") || "(none)"}`);
  check(
    "the seeds in 0117 are load-bearing, not decoration",
    lostToOldThree.length > 0,
    `${lostToOldThree.length} tools would have been withdrawn from all staff without them`
  );
  await direct.query("rollback to savepoint s");
  console.log("");

  // ── 4. THE REFUSAL, with real ids ──────────────────────────────────────────
  console.log(`4. a source excluded — the same rule, pointed at real rows`);

  // 4a. remove one connection from the agent
  await direct.query("savepoint s");
  await direct.query("delete from public.assistant_sources where assistant_key=$1 and connection_key='lark'", [
    AGENT,
  ]);
  const withoutLark = await toolsFor(direct, AGENT);
  const lostWithoutLark = missing(baselineTools, withoutLark);
  check(
    `removing mira→lark withdraws the tools that return Lark rows`,
    lostWithoutLark.length > 0,
    `lost ${lostWithoutLark.join(", ")} · kept ${withoutLark.join(", ") || "(none)"}`
  );
  check(
    "expiring_maintenance survives — it reads Laravel, not Lark",
    withoutLark.includes("expiring_maintenance")
  );
  check(
    "knowledge_search survives — it reads the wiki, not Lark",
    withoutLark.includes("knowledge_search")
  );

  // 4b. THE SAME REFUSAL THROUGH THE REAL RESOLVER, for a real person.
  //
  // The tool list is what /api/brain/ask hands the model, and it comes out of
  // resolve_access_context — so the proof that matters is that THAT function's
  // `tool_names` shrinks for a named member of staff, not that a helper does.
  const [person] = await rows(
    direct,
    `select id, full_name, lark_open_id, role_key from public.employees
      where active and lark_open_id is not null and role_key is not null
        and role_key <> 'suspended'
      order by full_name limit 1`
  );
  if (!person) {
    unexercised("the refusal through resolve_access_context", "no active employee carries a lark_open_id");
  } else {
    const ctx = async () =>
      (
        await rows(direct, "select public.resolve_access_context($1,null,$2,$3) as c", [
          person.lark_open_id,
          AGENT,
          CHANNEL,
        ])
      )[0].c;
    const bounded = await ctx();
    await direct.query("rollback to savepoint s");
    await direct.query("savepoint s");
    const unbounded = await ctx();
    console.log(
      `   ${person.full_name} · employee ${person.id} · open_id ${person.lark_open_id} · role ${person.role_key}`
    );
    console.log(`   with mira→lark:    ${unbounded.tool_names.join(", ")}`);
    console.log(`   without mira→lark: ${bounded.tool_names.join(", ") || "(none)"}`);
    const lost = missing(unbounded.tool_names, bounded.tool_names);
    check(
      "resolve_access_context returns FEWER tools for that person once the source is gone",
      lost.length > 0,
      `lost ${lost.join(", ")}`
    );
    check(
      "and it is only the tool list that moved — capabilities and reach are untouched",
      bounded.capabilities.join(",") === unbounded.capabilities.join(",") &&
        bounded.reaches_assistant === unbounded.reaches_assistant &&
        bounded.employee?.id === person.id,
      `${bounded.capabilities.length} capabilities, reaches_assistant ${bounded.reaches_assistant}`
    );
  }
  await direct.query("rollback to savepoint s");

  // 4c. an UNDECLARED tool is refused, not unbounded — the empty-set trap
  await direct.query("savepoint s");
  await direct.query("delete from public.tool_sources where tool_name='knowledge_search'");
  const undeclared = await toolsFor(direct, AGENT);
  check(
    "a tool with NO tool_sources row is refused, not silently unbounded",
    !undeclared.includes("knowledge_search"),
    "the empty set is a subset of everything, so absence has to be an explicit refusal"
  );
  await direct.query("rollback to savepoint s");

  // 4d. an agent with no sources at all reaches nothing
  await direct.query("savepoint s");
  await direct.query("delete from public.assistant_sources where assistant_key=$1", [AGENT]);
  const noSources = await toolsFor(direct, AGENT);
  check("an agent with no sources is offered no tools", noSources.length === 0, `${noSources.length} tools`);
  await direct.query("rollback to savepoint s");

  // 4e. a paused connection is NOT a refusal — stated in 0117, checked here
  await direct.query("savepoint s");
  await direct.query("update public.connections set status='paused' where key='laravel'");
  const paused = await toolsFor(direct, AGENT);
  check(
    "pausing a connection does NOT withdraw a tool",
    paused.length === baselineTools.length,
    "sync health is a different question from read permission"
  );
  await direct.query("rollback to savepoint s");
  console.log("");
} finally {
  await direct.query("rollback");
  rolledBack = true;
  await direct.end();
}

// ---------------------------------------------------------------------------
// 5. AND THE DATABASE IS AS IT WAS FOUND
// ---------------------------------------------------------------------------
console.log(`5. nothing was written`);
check("the transaction was rolled back", rolledBack);
{
  const { data, error } = await db.from("assistant_sources").select("assistant_key, connection_key");
  if (error) throw new Error(`assistant_sources: ${error.message}`);
  console.log(
    `   assistant_sources now holds ${data.length}: ${data
      .map((s) => `${s.assistant_key}→${s.connection_key}`)
      .sort()
      .join(", ")}`
  );
  const { error: tsErr } = await db.from("tool_sources").select("tool_name").limit(1);
  console.log(
    `   tool_sources ${tsErr ? "does not exist yet — 0117 is not applied" : "exists — 0117 has been applied"}`
  );
}

console.log(
  `\n${failures ? `${failures} FAILED` : "all checks passed"}` +
    `${notExercised ? ` · ${notExercised} NOT EXERCISED` : ""}\n`
);
process.exit(failures ? 1 : 0);
