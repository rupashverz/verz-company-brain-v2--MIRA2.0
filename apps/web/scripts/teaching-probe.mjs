#!/usr/bin/env node
/**
 * §16.E.9 — prove migration 0141 (teaching_corrections) is structurally
 * sound against the REAL live schema, without ever running
 * `supabase db push` — this lane was explicitly told not to.
 *
 *   npm run teaching:probe
 *
 * ── SAME SHAPE AS scripts/action-risk-tiers-probe.mjs, ON PURPOSE ───────────
 *
 * That probe exists for the identical reason: a migration not yet pushed
 * cannot be proven against `information_schema`/`pg_constraint` through
 * PostgREST, because PostgREST only ever sees committed data and this
 * process must never commit anything. So this applies
 * `0141_teaching_corrections.sql` VERBATIM — not a copy of its SQL — inside
 * one transaction that ends in ROLLBACK, the same reason: several sessions
 * share this working tree this wave, and an uncommitted transaction is the
 * only proof technique with no window in which the real schema differs from
 * what this prints.
 *
 * ── WHAT THIS DOES NOT PROVE, AND WHERE THAT PROOF ACTUALLY LIVES ───────────
 *
 * `evals/teaching.mjs` cannot insert into `teaching_corrections` through
 * PostgREST until the migration is actually pushed — the same constraint
 * this file's sibling probes document for their own subjects. So the real,
 * committed, delete-and-reverify proof of the WRITER LOGIC
 * (`writeDepartmentKnowledge` / `writeTestCase`) runs there instead, against
 * `knowledge_documents` and `corpus_questions` — both already live, needing
 * no migration at all. This file proves the new table's DDL; that file
 * proves what gets written into tables that already exist. Together they
 * cover the claim; neither alone does.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "..");
const REPO = path.resolve(WEB, "..", "..");
const MIGRATION = path.join(REPO, "supabase", "migrations", "0141_teaching_corrections.sql");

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

// Same boilerplate resolution as action-risk-tiers-probe.mjs and its
// siblings — `pg` is deliberately not a dependency of apps/web itself.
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
  if (!pg || !env.SUPABASE_DB_PASSWORD) return null;
  const url =
    `postgresql://postgres.${REF}:${encodeURIComponent(env.SUPABASE_DB_PASSWORD)}` +
    `@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres`;
  const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
  await c.connect();
  return c;
}

const rows = async (c, sql, params) => (await c.query(sql, params)).rows;
const one = async (c, sql, params) => (await rows(c, sql, params))[0];

console.log(`\nteaching_corrections schema probe (16.E.9, migration 0141)`);
console.log(`project ${REF}\n`);

const direct = await directClient();
if (!direct) {
  console.error(
    "\nNOT EXERCISED — and that is a result, not a pass.\n" +
      "No direct Postgres client is reachable (`pg` under .tmp-clone, plus\n" +
      "SUPABASE_DB_PASSWORD in .env.local), so nothing below could be run.\n"
  );
  process.exit(3);
}

const beforeExists = await one(direct, `select to_regclass('public.teaching_corrections') as reg`);
const alreadyLive = Boolean(beforeExists?.reg);
console.log(`0141 already applied to this database: ${alreadyLive}\n`);

let rolledBack = false;
try {
  // -------------------------------------------------------------------------
  console.log(`1. applying 0141 inside a transaction that will be rolled back`);
  await direct.query("begin");
  await direct.query(readFileSync(MIGRATION, "utf8"));
  check("supabase/migrations/0141_teaching_corrections.sql executes, including its own self-check do-block", true, "run verbatim, safe to re-apply (create-if-not-exists / drop-policy-if-exists)");
  console.log("");

  // -------------------------------------------------------------------------
  console.log(`2. structural checks`);

  const table = await one(direct, `select to_regclass('public.teaching_corrections') as reg`);
  check("teaching_corrections exists", Boolean(table?.reg));

  const destCheck = await one(
    direct,
    `select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'teaching_corrections_destination_check' and conrelid = 'teaching_corrections'::regclass`
  );
  for (const d of ["memory", "department_knowledge", "company_policy", "new_skill", "test_case"]) {
    check(`destination CHECK names '${d}'`, Boolean(destCheck?.def?.includes(d)), destCheck?.def);
  }

  const statusCheck = await one(
    direct,
    `select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'teaching_corrections_status_check' and conrelid = 'teaching_corrections'::regclass`
  );
  for (const s of ["queued", "written", "rejected"]) {
    check(`status CHECK names '${s}'`, Boolean(statusCheck?.def?.includes(s)), statusCheck?.def);
  }

  const rls = await one(direct, `select relrowsecurity as on from pg_class where oid = 'teaching_corrections'::regclass`);
  check("row level security is enabled", rls?.on === true);

  const policyCount = await one(direct, `select count(*)::int as n from pg_policies where tablename = 'teaching_corrections'`);
  check("exactly one RLS policy exists (read for authenticated, writes service-role only by omission)", policyCount?.n === 1, `${policyCount?.n} found`);
  console.log("");

  // -------------------------------------------------------------------------
  console.log(`3. the four CHECK constraints actually refuse, not by convention`);

  const attempt = async (label, sql) => {
    await direct.query("savepoint s_attempt");
    let refused = null;
    try {
      await direct.query(sql);
    } catch (e) {
      refused = String(e.message ?? e);
    }
    await direct.query("rollback to savepoint s_attempt");
    return { label, refused };
  };

  const r1 = await attempt(
    "blank correction_text is refused",
    `insert into teaching_corrections (correction_text, destination) values ('   ', 'test_case')`
  );
  check(r1.label, r1.refused !== null && /teaching_corrections_correction_text_not_blank/i.test(r1.refused), r1.refused ?? "(insert succeeded, which is the defect)");

  const r2 = await attempt(
    "an unknown destination is refused",
    `insert into teaching_corrections (correction_text, destination) values ('x', 'not_a_real_destination')`
  );
  check(r2.label, r2.refused !== null && /teaching_corrections_destination_check/i.test(r2.refused), r2.refused);

  const r3 = await attempt(
    "status='written' with no result_table/result_id is refused",
    `insert into teaching_corrections (correction_text, destination, status, processed_at)
     values ('x', 'test_case', 'written', now())`
  );
  check(r3.label, r3.refused !== null && /teaching_corrections_written_has_result/i.test(r3.refused), r3.refused);

  const r4 = await attempt(
    "status='rejected' with no processed_at is refused",
    `insert into teaching_corrections (correction_text, destination, status) values ('x', 'test_case', 'rejected')`
  );
  check(r4.label, r4.refused !== null && /teaching_corrections_decided_has_timestamp/i.test(r4.refused), r4.refused);

  const r5 = await attempt(
    "a fully-shaped 'written' row inserts cleanly",
    `insert into teaching_corrections (correction_text, destination, status, result_table, result_id, processed_at)
     values ('x', 'department_knowledge', 'written', 'knowledge_documents', gen_random_uuid()::text, now())`
  );
  check(r5.label, r5.refused === null, r5.refused ?? "");

  const r6 = await attempt("a default 'queued' row inserts cleanly with no result fields at all", `insert into teaching_corrections (correction_text, destination) values ('x', 'memory')`);
  check(r6.label, r6.refused === null, r6.refused ?? "");
  console.log("");
} finally {
  await direct.query("rollback").catch(() => {});
  rolledBack = true;
}

// -------------------------------------------------------------------------
console.log(`4. nothing was written`);
{
  check("rollback executed", rolledBack);

  const afterExists = await one(direct, `select to_regclass('public.teaching_corrections') as reg`);
  if (alreadyLive) {
    check("teaching_corrections still exists (it was already live before this probe ran)", Boolean(afterExists?.reg));
  } else {
    check("teaching_corrections does NOT exist after rollback — the transaction's DDL did not survive", !afterExists?.reg);

    const { error: pgrstErr } = await db.from("teaching_corrections").select("id").limit(1);
    check(
      "PostgREST agrees: teaching_corrections is still unreachable through the normal app path",
      pgrstErr?.code === "PGRST205" || /schema cache/i.test(pgrstErr?.message ?? ""),
      JSON.stringify(pgrstErr)
    );
  }
}

console.log(`\n${failures === 0 ? "OK" : "FAILED"} — ${failures} failure(s), ${notExercised} not exercised\n`);

// CLOSE THE CONNECTION, THEN SET AN EXIT CODE — never process.exit() while the
// pooler's TLS socket is open (CLAUDE.md; action-risk-tiers-probe.mjs already
// has this on record for this exact codebase, on Windows specifically).
await direct.end();
process.exitCode = failures === 0 ? 0 : 1;
