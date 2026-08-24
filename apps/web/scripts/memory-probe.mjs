#!/usr/bin/env node
/**
 * §16.E.18 — prove migration 0151 (persistent_memory) is structurally sound
 * against the REAL live schema, without ever running `supabase db push` —
 * this lane was explicitly told not to.
 *
 *   npm run memory:probe
 *
 * ── SAME SHAPE AS scripts/teaching-probe.mjs, ON PURPOSE ────────────────────
 *
 * A migration not yet pushed cannot be proven against information_schema /
 * pg_constraint through PostgREST, because PostgREST only ever sees
 * committed data and this process must never commit anything. So this
 * applies 0151_persistent_memory.sql VERBATIM — not a copy of its SQL —
 * inside one transaction that ends in ROLLBACK: several sessions share this
 * working tree this wave, and an uncommitted transaction is the only proof
 * technique with no window in which the real schema differs from what this
 * prints.
 *
 * Unlike teaching-probe.mjs (a brand-new table with nothing to join against
 * yet), this table has real FK targets already live — clients, websites,
 * employees, truth_origins, teaching_corrections — so this probe fetches one
 * REAL row from each before opening the transaction and uses those real ids
 * for every insert, proving the FKs actually resolve against live data, not
 * only that the DDL parses.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "..");
const REPO = path.resolve(WEB, "..", "..");
const MIGRATION = path.join(REPO, "supabase", "migrations", "0151_persistent_memory.sql");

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

// Same boilerplate resolution as teaching-probe.mjs and its siblings — `pg`
// is deliberately not a dependency of apps/web itself.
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

console.log(`\npersistent_memory schema probe (16.E.18, migration 0151)`);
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

// Real FK targets, fetched OUTSIDE the transaction (read-only, harmless).
const realClient = await one(direct, `select id from clients limit 1`);
const realWebsite = await one(direct, `select id from websites limit 1`);
const realEmployee = await one(direct, `select id from employees limit 1`);
const realCorrection = await one(direct, `select id from teaching_corrections limit 1`);
console.log(
  `real FK targets on hand: client=${Boolean(realClient)} website=${Boolean(realWebsite)} ` +
    `employee=${Boolean(realEmployee)} teaching_correction=${Boolean(realCorrection)}\n`
);

const beforeExists = await one(direct, `select to_regclass('public.persistent_memory') as reg`);
const alreadyLive = Boolean(beforeExists?.reg);
console.log(`0151 already applied to this database: ${alreadyLive}\n`);

let rolledBack = false;
try {
  // -------------------------------------------------------------------------
  console.log(`1. applying 0151 inside a transaction that will be rolled back`);
  await direct.query("begin");
  await direct.query(readFileSync(MIGRATION, "utf8"));
  check("supabase/migrations/0151_persistent_memory.sql executes, including its own self-check do-block", true, "run verbatim, safe to re-apply (create-if-not-exists / drop-policy-if-exists)");
  console.log("");

  // -------------------------------------------------------------------------
  console.log(`2. structural checks`);

  const table = await one(direct, `select to_regclass('public.persistent_memory') as reg`);
  check("persistent_memory exists", Boolean(table?.reg));

  const storeKindCheck = await one(
    direct,
    `select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'persistent_memory_store_kind_check' and conrelid = 'persistent_memory'::regclass`
  );
  for (const k of ["belief", "memory"]) {
    check(`store_kind CHECK names '${k}'`, Boolean(storeKindCheck?.def?.includes(k)), storeKindCheck?.def);
  }
  check("store_kind CHECK does NOT name 'fact'", !Boolean(storeKindCheck?.def?.includes("'fact'")), storeKindCheck?.def);
  check("store_kind CHECK does NOT name 'policy'", !Boolean(storeKindCheck?.def?.includes("'policy'")), storeKindCheck?.def);
  check("store_kind CHECK does NOT name 'experience'", !Boolean(storeKindCheck?.def?.includes("'experience'")), storeKindCheck?.def);

  const entityKindCheck = await one(
    direct,
    `select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'persistent_memory_entity_kind_check' and conrelid = 'persistent_memory'::regclass`
  );
  for (const k of ["client", "website", "employee"]) {
    check(`entity_kind CHECK names '${k}'`, Boolean(entityKindCheck?.def?.includes(k)), entityKindCheck?.def);
  }

  const fks = await rows(
    direct,
    `select conname, confrelid::regclass::text as target from pg_constraint
      where contype = 'f' and conrelid = 'persistent_memory'::regclass order by conname`
  );
  const fkTargets = new Set(fks.map((f) => f.target));
  for (const t of ["clients", "websites", "employees", "truth_origins", "teaching_corrections"]) {
    check(`a real foreign key targets ${t}`, fkTargets.has(t), JSON.stringify([...fkTargets]));
  }
  check("source_conversation_id carries NO foreign key (0141's own reasoning, reused)", !fks.some((f) => f.conname.includes("conversation")), JSON.stringify(fks.map((f) => f.conname)));

  const rls = await one(direct, `select relrowsecurity as on from pg_class where oid = 'persistent_memory'::regclass`);
  check("row level security is enabled", rls?.on === true);

  const policyCount = await one(direct, `select count(*)::int as n from pg_policies where tablename = 'persistent_memory'`);
  check("exactly one RLS policy exists (read for authenticated, writes service-role only by omission)", policyCount?.n === 1, `${policyCount?.n} found`);

  const trg = await one(direct, `select 1 as ok from pg_trigger where tgname = 'trg_set_updated_at' and tgrelid = 'persistent_memory'::regclass`);
  check("trg_set_updated_at is attached", Boolean(trg?.ok));
  console.log("");

  // -------------------------------------------------------------------------
  console.log(`3. the CHECK constraints actually refuse, not by convention`);

  const attempt = async (label, sql, params) => {
    await direct.query("savepoint s_attempt");
    let refused = null;
    try {
      await direct.query(sql, params);
    } catch (e) {
      refused = String(e.message ?? e);
    }
    await direct.query("rollback to savepoint s_attempt");
    return { label, refused };
  };

  const employeeHintSql = `insert into persistent_memory (store_kind, entity_kind, subject_employee_id, content, source_origin, recorded_by_hint)
     values ($1, 'employee', $2, 'PROBE row, rolled back', 'console_observation', 'probe')`;

  if (!realEmployee) {
    unexercised("all employee-anchored constraint checks", "employees holds 0 rows in this database");
  } else {
    const r1 = await attempt("blank content is refused", employeeHintSql, ["memory", realEmployee.id]);
    // First arg above intentionally valid store_kind; make content blank instead.
    const r1b = await attempt(
      "blank content is refused",
      `insert into persistent_memory (store_kind, entity_kind, subject_employee_id, content, source_origin, recorded_by_hint)
       values ('memory', 'employee', $1, '   ', 'console_observation', 'probe')`,
      [realEmployee.id]
    );
    check(r1b.label, r1b.refused !== null && /persistent_memory_content_not_blank/i.test(r1b.refused), r1b.refused ?? "(insert succeeded, which is the defect)");
    void r1;

    const r2 = await attempt(
      "store_kind='fact' is refused — the database enforces 16.E.18.1's rule, not just a comment",
      `insert into persistent_memory (store_kind, entity_kind, subject_employee_id, content, source_origin, recorded_by_hint)
       values ('fact', 'employee', $1, 'x', 'console_observation', 'probe')`,
      [realEmployee.id]
    );
    check(r2.label, r2.refused !== null && /persistent_memory_store_kind_check/i.test(r2.refused), r2.refused);

    const r3 = await attempt(
      "an unknown source_origin (not in truth_origins) is refused by the real FK",
      `insert into persistent_memory (store_kind, entity_kind, subject_employee_id, content, source_origin, recorded_by_hint)
       values ('memory', 'employee', $1, 'x', 'not_a_real_origin', 'probe')`,
      [realEmployee.id]
    );
    check(r3.label, r3.refused !== null && /foreign key/i.test(r3.refused), r3.refused);

    const r4 = await attempt(
      "entity_kind='employee' with NO subject_employee_id is refused (entity_matches_kind)",
      `insert into persistent_memory (store_kind, entity_kind, content, source_origin, recorded_by_hint)
       values ('memory', 'employee', 'x', 'console_observation', 'probe')`
    );
    check(r4.label, r4.refused !== null && /persistent_memory_entity_matches_kind/i.test(r4.refused), r4.refused);

    const r5 = await attempt(
      "entity_kind='employee' with BOTH subject_employee_id and client_id set is refused (exactly one, not 'at least one')",
      `insert into persistent_memory (store_kind, entity_kind, subject_employee_id, client_id, content, source_origin, recorded_by_hint)
       values ('memory', 'employee', $1, $2, 'x', 'console_observation', 'probe')`,
      [realEmployee.id, realClient?.id ?? "00000000-0000-0000-0000-000000000000"]
    );
    check(r5.label, r5.refused !== null && /persistent_memory_entity_matches_kind/i.test(r5.refused), r5.refused);

    const r6 = await attempt(
      "no provenance at all (no recorded_by_employee_id, no recorded_by_hint, no source_teaching_correction_id) is refused",
      `insert into persistent_memory (store_kind, entity_kind, subject_employee_id, content, source_origin)
       values ('memory', 'employee', $1, 'x', 'console_observation')`,
      [realEmployee.id]
    );
    check(r6.label, r6.refused !== null && /persistent_memory_has_provenance/i.test(r6.refused), r6.refused);

    const r7 = await attempt(
      "active=false with no deactivated_at is refused",
      `insert into persistent_memory (store_kind, entity_kind, subject_employee_id, content, source_origin, recorded_by_hint, active)
       values ('memory', 'employee', $1, 'x', 'console_observation', 'probe', false)`,
      [realEmployee.id]
    );
    check(r7.label, r7.refused !== null && /persistent_memory_deactivation_consistent/i.test(r7.refused), r7.refused);

    const r8 = await attempt(
      "a fully-shaped employee-kind belief row, self-provenanced by hint, inserts cleanly",
      `insert into persistent_memory (store_kind, entity_kind, subject_employee_id, content, source_origin, recorded_by_hint)
       values ('belief', 'employee', $1, 'PROBE: this employee tends to ask about their own clients', 'agent_synthesis', 'probe')`,
      [realEmployee.id]
    );
    check(r8.label, r8.refused === null, r8.refused ?? "");
  }

  if (!realClient) {
    unexercised("client-anchored FK + cascade checks", "clients holds 0 rows in this database");
  } else {
    // Provenanced by hint, not by a teaching_correction FK — exercisable
    // regardless of whether teaching_corrections holds any rows today.
    const r9 = await attempt(
      "a fully-shaped client-kind memory row, provenanced by hint, inserts cleanly",
      `insert into persistent_memory (store_kind, entity_kind, client_id, content, source_origin, recorded_by_hint)
       values ('memory', 'client', $1, 'PROBE: this client prefers email', 'console_observation', 'probe')`,
      [realClient.id]
    );
    check(r9.label, r9.refused === null, r9.refused ?? "");

    // Cascade proof: insert a memory against a THROWAWAY client created and
    // deleted inside this same rolled-back transaction — never a real one.
    const throwawayClient = await one(direct, `insert into clients (name) values ('PROBE throwaway client, rolled back') returning id`);
    const memAgainstThrowaway = await one(
      direct,
      `insert into persistent_memory (store_kind, entity_kind, client_id, content, source_origin, recorded_by_hint)
       values ('memory', 'client', $1, 'PROBE: will be cascaded away', 'console_observation', 'probe') returning id`,
      [throwawayClient.id]
    );
    await direct.query(`delete from clients where id = $1`, [throwawayClient.id]);
    const survived = await one(direct, `select id from persistent_memory where id = $1`, [memAgainstThrowaway.id]);
    check("deleting the client CASCADES to its persistent_memory row (never orphans it)", !survived, JSON.stringify(survived));

    if (!realCorrection) {
      unexercised("client-anchored insert provenanced via a REAL teaching_corrections id", "teaching_corrections holds 0 rows in this database");
    } else {
      const r9b = await attempt(
        "a client-kind memory row provenanced via a REAL teaching_corrections id (source_teaching_correction_id) inserts cleanly",
        `insert into persistent_memory (store_kind, entity_kind, client_id, content, source_origin, source_teaching_correction_id)
         values ('belief', 'client', $1, 'PROBE: renewals for this client are handled by a specific person', 'console_observation', $2)`,
        [realClient.id, realCorrection.id]
      );
      check(r9b.label, r9b.refused === null, r9b.refused ?? "");
    }
  }

  if (!realWebsite) {
    unexercised("website-anchored insert", "websites holds 0 rows in this database");
  } else {
    const r10 = await attempt(
      "a fully-shaped website-kind memory row inserts cleanly",
      `insert into persistent_memory (store_kind, entity_kind, website_id, content, source_origin, recorded_by_hint, observed_at)
       values ('memory', 'website', $1, 'PROBE: this domain was escalated last week', 'console_observation', 'probe', now())`,
      [realWebsite.id]
    );
    check(r10.label, r10.refused === null, r10.refused ?? "");
  }

  console.log("");
} finally {
  await direct.query("rollback").catch(() => {});
  rolledBack = true;
}

// -------------------------------------------------------------------------
console.log(`4. nothing was written`);
{
  check("rollback executed", rolledBack);

  const afterExists = await one(direct, `select to_regclass('public.persistent_memory') as reg`);
  if (alreadyLive) {
    check("persistent_memory still exists (it was already live before this probe ran)", Boolean(afterExists?.reg));
  } else {
    check("persistent_memory does NOT exist after rollback — the transaction's DDL did not survive", !afterExists?.reg);

    const { error: pgrstErr } = await db.from("persistent_memory").select("id").limit(1);
    check(
      "PostgREST agrees: persistent_memory is still unreachable through the normal app path",
      pgrstErr?.code === "PGRST205" || /schema cache/i.test(pgrstErr?.message ?? ""),
      JSON.stringify(pgrstErr)
    );
  }

  const { data: realClientStillThere } = realClient ? await db.from("clients").select("id").eq("id", realClient.id).maybeSingle() : { data: null };
  if (realClient) check("the real client used for FK proofs still exists (rollback protected it)", Boolean(realClientStillThere), JSON.stringify(realClientStillThere));
}

console.log(`\n${failures === 0 ? "OK" : "FAILED"} — ${failures} failure(s), ${notExercised} not exercised\n`);

// CLOSE THE CONNECTION, THEN SET AN EXIT CODE — never process.exit() while the
// pooler's TLS socket is open (CLAUDE.md; several sibling probes already have
// this on record for this exact codebase, on Windows specifically).
await direct.end();
process.exitCode = failures === 0 ? 0 : 1;
