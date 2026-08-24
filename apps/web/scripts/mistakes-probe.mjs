#!/usr/bin/env node
/**
 * §16.E.14 — prove migration 0145 (`v_mistake_register`) is structurally
 * sound AND joins correctly against the REAL live schema, without ever
 * running `supabase db push` — this lane was explicitly told not to.
 *
 *   npm run mistakes:probe
 *
 * ── SAME SHAPE AS scripts/teaching-probe.mjs, ON PURPOSE ────────────────────
 *
 * A migration not yet pushed cannot be proven against `information_schema`
 * through PostgREST, because PostgREST only ever sees committed data and this
 * process must never commit anything. So this applies
 * `0145_mistake_register.sql` VERBATIM — not a copy of its SQL — inside one
 * transaction that ends in ROLLBACK: several sessions share this working tree
 * this wave, and an uncommitted transaction is the only proof technique with
 * no window in which the real schema differs from what this prints.
 *
 * ── WHY THIS PROBE CAN DO MORE THAN teaching-probe.mjs COULD ────────────────
 *
 * `teaching_corrections` did not exist live when 0141 was proven, so that
 * probe could only check the DDL's shape. Both of `v_mistake_register`'s base
 * tables (`teaching_corrections`, `episodes`) are ALREADY live — this wave
 * lands after the one that shipped them. So this probe inserts real rows
 * (inside the same rolled-back transaction, never committed) and proves the
 * view's LEFT JOIN and `anchor` computation against them: a correction
 * anchored to a real episode, a standalone correction, and a correction
 * pointing at a conversation with no episode — the three shapes migration
 * 0145's header names. `evals/mistakes.mjs` separately proves the same
 * behaviour through the ordinary committed path (captureCorrection() and a
 * real, cleaned-up row) — together they cover the claim; neither alone does.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "..");
const REPO = path.resolve(WEB, "..", "..");
const MIGRATION = path.join(REPO, "supabase", "migrations", "0145_mistake_register.sql");

const env = loadEnvLocal();
if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
  console.log("\nSKIPPED — no Supabase credentials in this environment (expected in CI).\n");
  process.exit(0);
}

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

// Same boilerplate resolution as action-risk-tiers-probe.mjs, teaching-probe.mjs
// and siblings — `pg` is deliberately not a dependency of apps/web itself.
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
  const url = `postgresql://postgres.${REF}:${encodeURIComponent(env.SUPABASE_DB_PASSWORD)}@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres`;
  const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
  await c.connect();
  return c;
}

const rows = async (c, sql, params) => (await c.query(sql, params)).rows;
const one = async (c, sql, params) => (await rows(c, sql, params))[0];

console.log(`\nv_mistake_register schema + join probe (16.E.14, migration 0145)`);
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

const beforeExists = await one(direct, `select to_regclass('public.v_mistake_register') as reg`);
const alreadyLive = Boolean(beforeExists?.reg);
console.log(`0145 already applied to this database: ${alreadyLive}\n`);

let rolledBack = false;
try {
  // -------------------------------------------------------------------------
  console.log(`1. applying 0145 inside a transaction that will be rolled back`);
  await direct.query("begin");
  await direct.query(readFileSync(MIGRATION, "utf8"));
  check("supabase/migrations/0145_mistake_register.sql executes, including its own self-check do-block", true, "run verbatim, safe to re-apply (create-or-replace view)");
  console.log("");

  // -------------------------------------------------------------------------
  console.log(`2. structural checks`);

  const view = await one(direct, `select to_regclass('public.v_mistake_register') as reg`);
  check("v_mistake_register exists", Boolean(view?.reg));

  const cols = await rows(direct, `select column_name from information_schema.columns where table_schema='public' and table_name='v_mistake_register' order by column_name`);
  const colNames = new Set(cols.map((c) => c.column_name));
  for (const expected of ["id", "corrected_at", "destination", "status", "correction_text", "original_question", "conversation_id", "episode_outcome", "anchor"]) {
    check(`column '${expected}' present`, colNames.has(expected));
  }

  const opts = await one(direct, `select reloptions from pg_class where oid = 'v_mistake_register'::regclass`);
  check("security_invoker=true is set", (opts?.reloptions ?? []).some((o) => /security_invoker\s*=\s*true/i.test(o)), JSON.stringify(opts?.reloptions));

  const anonGrant = await one(
    direct,
    `select has_table_privilege('anon', 'public.v_mistake_register', 'SELECT') as can_select`
  );
  check("anon cannot SELECT the view (revoked)", anonGrant?.can_select === false, `has_table_privilege = ${anonGrant?.can_select}`);
  console.log("");

  // -------------------------------------------------------------------------
  console.log(`3. the join and anchor computation, against real base rows`);

  const realEpisode = await one(direct, `select conversation_id, outcome from episodes limit 1`);
  if (!realEpisode) {
    unexercised("traced anchor case", "episodes holds 0 rows in this database — nothing to anchor a correction to");
  } else {
    const traced = await one(
      direct,
      `insert into teaching_corrections (conversation_id, correction_text, destination)
       values ($1, 'PROBE: traced case, rolled back', 'test_case') returning id`,
      [realEpisode.conversation_id]
    );
    const viaView = await one(direct, `select anchor, episode_outcome from v_mistake_register where id = $1`, [traced.id]);
    check("a correction anchored to a real episode's conversation_id reads anchor='traced'", viaView?.anchor === "traced", JSON.stringify(viaView));
    check("...and carries that episode's real outcome", viaView?.episode_outcome === realEpisode.outcome, `expected ${realEpisode.outcome}, got ${viaView?.episode_outcome}`);
  }

  const standalone = await one(
    direct,
    `insert into teaching_corrections (conversation_id, correction_text, destination)
     values (null, 'PROBE: standalone case, rolled back', 'department_knowledge') returning id`
  );
  const standaloneView = await one(direct, `select anchor, episode_outcome from v_mistake_register where id = $1`, [standalone.id]);
  check("a correction with no conversation_id reads anchor='standalone'", standaloneView?.anchor === "standalone", JSON.stringify(standaloneView));
  check("...and episode_outcome is null, not a stray join result", standaloneView?.episode_outcome === null);

  const orphanConvId = await one(direct, `select gen_random_uuid() as id`);
  const orphan = await one(
    direct,
    `insert into teaching_corrections (conversation_id, correction_text, destination)
     values ($1, 'PROBE: conversation_without_episode case, rolled back', 'memory') returning id`,
    [orphanConvId.id]
  );
  const orphanView = await one(direct, `select anchor from v_mistake_register where id = $1`, [orphan.id]);
  check(
    "a correction pointing at a conversation_id with no matching episode reads anchor='conversation_without_episode'",
    orphanView?.anchor === "conversation_without_episode",
    JSON.stringify(orphanView)
  );
  console.log("");
} finally {
  await direct.query("rollback").catch(() => {});
  rolledBack = true;
}

// -------------------------------------------------------------------------
console.log(`4. nothing was written`);
{
  check("rollback executed", rolledBack);
  const afterExists = await one(direct, `select to_regclass('public.v_mistake_register') as reg`);
  if (alreadyLive) {
    check("v_mistake_register still exists (it was already live before this probe ran)", Boolean(afterExists?.reg));
  } else {
    check("v_mistake_register does NOT exist after rollback — the transaction's DDL did not survive", !afterExists?.reg);
    const { error: pgrstErr } = await db.from("v_mistake_register").select("id").limit(1);
    check(
      "PostgREST agrees: v_mistake_register is still unreachable through the normal app path",
      pgrstErr?.code === "PGRST205" || /schema cache/i.test(pgrstErr?.message ?? ""),
      JSON.stringify(pgrstErr)
    );
  }
  const leftoverProbe = await one(direct, `select count(*)::int as n from teaching_corrections where correction_text like 'PROBE:%'`);
  check("zero PROBE-prefixed teaching_corrections rows remain outside the transaction", leftoverProbe?.n === 0, `${leftoverProbe?.n} found`);
}

console.log(`\n${failures === 0 ? "OK" : "FAILED"} — ${failures} failure(s), ${notExercised} not exercised\n`);

// CLOSE THE CONNECTION, THEN SET AN EXIT CODE — never process.exit() while the
// pooler's TLS socket is open (CLAUDE.md; several sibling probes already have
// this on record for this exact codebase, on Windows specifically).
await direct.end();
process.exitCode = failures === 0 ? 0 : 1;
