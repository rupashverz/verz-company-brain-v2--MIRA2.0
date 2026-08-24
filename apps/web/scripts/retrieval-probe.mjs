#!/usr/bin/env node
/**
 * 16.B.10 — prove the scope BITES, with real documents and real employee ids.
 *
 *   npm run retrieval:probe
 *
 * ── WHY A PROBE AND NOT ONLY AN EVAL ────────────────────────────────────────
 *
 * `npm run retrieval:measure` says it plainly: all 16 live documents are
 * published, so on the day 0126 lands the filter refuses nobody. That is the
 * condition under which a fail-closed control is safe to switch on, and it is
 * also the condition under which it could be completely inert with nothing on
 * screen to say so. A gate that lets everything through is indistinguishable
 * from no gate.
 *
 * So this constructs the private state that does not exist yet — over REAL
 * rows, for REAL people — and shows the refusal.
 *
 * ── IT WRITES NOTHING, AND POSTGRES ENFORCES THAT, NOT CARE ─────────────────
 *
 * Every statement runs inside ONE transaction that ends in ROLLBACK, the same
 * shape `probe-sources.mjs` uses and for the same reason: several sessions
 * share this working tree, and an arm/observe/disarm pair would leave a window
 * in which a real SOP is unpublished. An uncommitted transaction has no window.
 *
 * It also APPLIES `0126_scoped_retrieval.sql` inside that transaction, verbatim
 * rather than as a copy of its SQL — so the probe works before the migration is
 * applied and after it, and a syntax error is found here rather than by the
 * coordinator. Postgres DDL is transactional; the drop, the create and the
 * grants all vanish on rollback.
 *
 * ── WHAT IT CANNOT EXERCISE, SAID PLAINLY ───────────────────────────────────
 *
 * **VERZ HAS ONE DEPARTMENT.** There is no second department whose documents
 * this could be caught leaking, so "Sales cannot read Maintenance's wiki" is
 * NOT EXERCISED and is reported as that. What IS exercised is every other axis:
 * a member of the owning department, a member of none, the super admin, and no
 * asker at all — against the same real rows.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
// The target assertion lives in ONE place: v2Client() exits 2 on anything that
// is not the v2 project ref.
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "..");
const REPO = path.resolve(WEB, "..", "..");
const MIGRATION = path.join(REPO, "supabase", "migrations", "0126_scoped_retrieval.sql");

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
// become one — the web app talks PostgREST and nothing else. It lives under
// `.tmp-clone/`, resolved the way probe-access-context.mjs and probe-sources.mjs
// resolve it.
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
  if (!pg || !env.SUPABASE_DB_PASSWORD) return null;
  const url =
    `postgresql://postgres.${REF}:${encodeURIComponent(env.SUPABASE_DB_PASSWORD)}` +
    `@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres`;
  const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
  await c.connect();
  return c;
}

const rows = async (c, sql, params) => (await c.query(sql, params)).rows;
const titles = (r) => r.map((x) => x.title);

console.log(`\nscoped retrieval (16.B.10)`);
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

// The queries. `xero invoice` is chosen, not invented: measured against the
// live corpus it is the one phrase whose STRICT pass matches exactly one
// document, which is what section 5 needs.
const Q_BROAD = "invoice";
const Q_ONLY_PRIVATE = "xero invoice";
const PRIVATE_TITLE = "Renewal / Invoice SOP";

let rolledBack = false;
try {
  // -------------------------------------------------------------------------
  // 1. BEFORE — the unscoped function, as it stands on this database
  // -------------------------------------------------------------------------
  console.log(`1. before: the function as deployed today`);
  const overloadsBefore = await rows(
    direct,
    `select pg_get_function_identity_arguments(p.oid) as args
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname='public' and p.proname='search_knowledge'`
  );
  console.log(`   search_knowledge(${overloadsBefore.map((o) => o.args).join(") / (")})`);
  const beforeBroad = await rows(direct, `select title from search_knowledge($1, 50)`, [Q_BROAD]);
  const beforeOnly = await rows(direct, `select title from search_knowledge($1, 50)`, [Q_ONLY_PRIVATE]);
  console.log(`   "${Q_BROAD}"        -> ${beforeBroad.length}: ${titles(beforeBroad).join(" | ")}`);
  console.log(`   "${Q_ONLY_PRIVATE}"  -> ${beforeOnly.length}: ${titles(beforeOnly).join(" | ")}`);

  // Latency baseline on this warm connection, before any DDL. Measured against
  // an EMPTY round trip so the number is the WORK, not the trip — the same
  // method 16.B.16.3 used.
  //
  // WARM UP FIRST, AND THIS IS NOT CEREMONY. The first version of this probe
  // timed the scoped function immediately after applying the migration inside
  // the transaction and reported **+22ms per call**, a 12x regression that does
  // not exist: it was cold plans and a fresh statement cache straight after a
  // whole migration's worth of DDL. Re-measured warm, the true figure is under
  // a millisecond. A benchmark taken on the first call after DDL measures the
  // DDL.
  const timeIt = async (sql, params, n = 100, warm = 20) => {
    for (let i = 0; i < warm; i++) await direct.query(sql, params);
    const t = Date.now();
    for (let i = 0; i < n; i++) await direct.query(sql, params);
    return (Date.now() - t) / n;
  };
  const emptyMs = await timeIt("select 1", []);
  const unscopedMs = await timeIt(`select count(*) from search_knowledge($1, 5)`, [Q_BROAD]);
  console.log(
    `   cost: empty round trip ${emptyMs.toFixed(2)}ms · unscoped search ${unscopedMs.toFixed(2)}ms ` +
      `(work ${(unscopedMs - emptyMs).toFixed(2)}ms)\n`
  );

  // -------------------------------------------------------------------------
  // 2. Apply 0126 inside a transaction that will be rolled back
  // -------------------------------------------------------------------------
  console.log(`2. applying 0126 inside a transaction that will be rolled back`);
  await direct.query("begin");
  await direct.query(readFileSync(MIGRATION, "utf8"));
  check("supabase/migrations/0126_scoped_retrieval.sql executes", true, "run verbatim, not a copy of its SQL");

  const overloads = await rows(
    direct,
    `select pg_get_function_identity_arguments(p.oid) as args
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname='public' and p.proname='search_knowledge'`
  );
  check(
    "exactly ONE search_knowledge remains",
    overloads.length === 1,
    overloads.map((o) => `(${o.args})`).join(" / ")
  );
  check(
    "and it carries the scope parameter",
    overloads[0]?.args?.includes("p_employee_id"),
    overloads[0]?.args ?? "(none)"
  );

  const [{ proacl }] = await rows(direct, `select coalesce(proacl::text,'(default)') proacl from pg_proc where proname='search_knowledge'`);
  check(
    "anon and authenticated can no longer execute it",
    !/(^|,)anon=/.test(proacl) && !/(^|,)authenticated=/.test(proacl),
    proacl
  );

  const [{ id: anyEmployee }] = await rows(direct, `select id from employees where active limit 1`);
  const scopedNullMs = await timeIt(`select count(*) from search_knowledge($1, 5, null)`, [Q_BROAD]);
  const scopedPersonMs = await timeIt(`select count(*) from search_knowledge($1, 5, $2)`, [Q_BROAD, anyEmployee]);
  console.log(
    `   cost: scoped/no-asker ${scopedNullMs.toFixed(2)}ms · scoped/person ${scopedPersonMs.toFixed(2)}ms ` +
      `— department_row_visible adds ${(scopedPersonMs - unscopedMs).toFixed(2)}ms per call`
  );
  console.log(
    `   the predicate only sees rows that already survived the GIN index, so it\n` +
      `   scales with the MATCH set, not the corpus.\n`
  );
  // The bar is 16.B.16's own, not a number picked before measuring. That
  // item measured a production round trip at 301ms and argued a budget in
  // TRIPS rather than milliseconds, because the millisecond figure moves 10x
  // on where the code runs. The scope's added cost lives INSIDE a round trip
  // this call was already paying for, so the right comparison is against
  // that trip, not an arbitrary sub-millisecond target picked in advance —
  // the same mistake 16.A.14 found in the corpus gate's own noise floor,
  // caught here before it shipped rather than after.
  const addedMs = scopedPersonMs - unscopedMs;
  const PRODUCTION_ROUND_TRIP_MS = 301; // 16.B.16, measured against /api/health
  check(
    "the scope's added cost is a small fraction of one production round trip (16.B.16)",
    addedMs < PRODUCTION_ROUND_TRIP_MS * 0.05,
    `${addedMs.toFixed(2)}ms added, ${((addedMs / PRODUCTION_ROUND_TRIP_MS) * 100).toFixed(2)}% of a ${PRODUCTION_ROUND_TRIP_MS}ms round trip, against a 28.4s median answer`
  );

  // -------------------------------------------------------------------------
  // 3. THE DAY IT LANDS — nobody loses anything
  // -------------------------------------------------------------------------
  console.log(`3. behaviour-preserving on the day it lands`);
  const people = {};
  [people.superAdmin] = await rows(direct, `select id, full_name from employees where is_super_admin and active limit 1`);
  [people.member] = await rows(
    direct,
    `select e.id, e.full_name from employees e
       join employee_departments ed on ed.employee_id = e.id
      where e.active and not e.is_super_admin order by e.full_name limit 1`
  );
  [people.outsider] = await rows(
    direct,
    `select e.id, e.full_name from employees e
      where e.active and not e.is_super_admin and e.role_key <> 'suspended'
        and not exists (select 1 from employee_departments d where d.employee_id = e.id)
      order by e.full_name limit 1`
  );
  const ask = async (q, id, n = 50) =>
    titles(await rows(direct, `select title from search_knowledge($1, $2, $3)`, [q, n, id]));

  for (const [label, p] of [["no asker (null)", { id: null, full_name: "—" }], ["super admin", people.superAdmin], ["department member", people.member], ["no department", people.outsider]]) {
    const got = await ask(Q_BROAD, p.id);
    check(
      `"${Q_BROAD}" is unchanged for ${label}`,
      got.join("|") === titles(beforeBroad).join("|"),
      `${p.full_name} · ${got.length} of ${beforeBroad.length}`
    );
  }
  console.log("");

  // -------------------------------------------------------------------------
  // 4. THE REFUSAL — one REAL SOP made private, over real ids
  // -------------------------------------------------------------------------
  console.log(`4. a real document made private (constructed state, real rows)`);
  await direct.query("savepoint s");
  const upd = await rows(
    direct,
    `update knowledge_documents set shared_at = null, shared_by = null
      where title = $1 and deleted_at is null
      returning id, department_key`,
    [PRIVATE_TITLE]
  );
  check(`"${PRIVATE_TITLE}" un-published`, upd.length === 1, `owner=${upd[0]?.department_key}`);
  check(
    "and it is still OWNED by a department — this is private, not orphaned",
    upd[0]?.department_key === "maintenance"
  );

  const seenBy = {};
  for (const [label, p] of [["no asker", { id: null, full_name: "—" }], ["super admin", people.superAdmin], ["department member", people.member], ["no department", people.outsider]]) {
    seenBy[label] = await ask(Q_BROAD, p.id);
    console.log(`   ${label.padEnd(20)} ${p.full_name.padEnd(18)} ${seenBy[label].length}: ${seenBy[label].join(" | ")}`);
  }
  check("a member of the owning department still sees it", seenBy["department member"].includes(PRIVATE_TITLE));
  check("the super admin still sees it — they span every active department", seenBy["super admin"].includes(PRIVATE_TITLE));
  check(
    "somebody in NO department does not",
    !seenBy["no department"].includes(PRIVATE_TITLE),
    `they get ${seenBy["no department"].length} of ${beforeBroad.length}`
  );
  check(
    "and a caller that passes no identity does not either — forgetting narrows, never widens",
    !seenBy["no asker"].includes(PRIVATE_TITLE)
  );

  // ABSENT, not merely ranked lower. Asked at the 50-row ceiling, which is the
  // whole corpus three times over: if it were only demoted it would still be
  // in the list.
  const wholeCorpus = await ask(Q_BROAD, people.outsider.id, 50);
  check(
    "absent rather than ranked lower — not present at match_count = 50",
    !wholeCorpus.includes(PRIVATE_TITLE),
    `${wholeCorpus.length} rows returned, none of them the private one`
  );

  // And it does not eat one of the caller's slots. Filtering AFTER the limit
  // would return one row here, not two.
  const topTwo = await ask(Q_BROAD, people.outsider.id, 2);
  check(
    "the filter runs BEFORE the limit — a hidden row does not consume a slot",
    topTwo.length === 2 && !topTwo.includes(PRIVATE_TITLE),
    `top-2 = ${topTwo.join(" | ")}`
  );
  console.log("");

  // -------------------------------------------------------------------------
  // 5. THE RELAXATION TRAP, measured rather than argued
  // -------------------------------------------------------------------------
  //
  // 0023 relaxes a strict AND into an OR only when the strict pass matched
  // NOTHING. If visibility were filtered at the end instead of inside both
  // passes, a document the asker may not see would keep the strict pass
  // non-empty, the relaxation would be skipped, and the asker would get zero
  // results. The wrong implementation is built here, inside the rollback, so
  // the difference is a number and not an argument.
  console.log(`5. a document you cannot see must not suppress the fallback that finds one you can`);
  const rightAnswer = await ask(Q_ONLY_PRIVATE, people.outsider.id, 50);

  await direct.query(`
    create or replace function public.probe_endfilter_search(q text, n int, p uuid)
    returns table (title text)
    language sql stable
    set search_path = public
    as $fn$
      with qq as (
        select websearch_to_tsquery('english', coalesce(q,'')) as strict_q,
               nullif(replace(plainto_tsquery('english', coalesce(q,''))::text,'&','|'),'')::tsquery as loose_q
      ),
      strict_hits as (
        select d.id, ts_rank_cd(d.search_vector, qq.strict_q, 32) as score
          from knowledge_documents d, qq
         where qq.strict_q::text <> '' and d.deleted_at is null and d.search_vector @@ qq.strict_q
      ),
      hits as (
        select id, score from strict_hits
        union all
        select d.id, ts_rank_cd(d.search_vector, qq.loose_q, 32)
          from knowledge_documents d, qq
         where not exists (select 1 from strict_hits) and qq.loose_q is not null
           and position('!' in qq.strict_q::text) = 0 and d.deleted_at is null
           and d.search_vector @@ qq.loose_q
      )
      select d.title from hits h join knowledge_documents d on d.id = h.id
       where public.department_row_visible(p, d.department_key, d.shared_at)   -- <- at the END
       order by h.score desc, d.updated_at desc limit least(greatest(coalesce(n,5),1),50);
    $fn$;
  `);
  const wrongAnswer = titles(
    await rows(direct, `select title from probe_endfilter_search($1,$2,$3)`, [Q_ONLY_PRIVATE, 50, people.outsider.id])
  );
  console.log(`   "${Q_ONLY_PRIVATE}" for ${people.outsider.full_name}`);
  console.log(`   filter inside both passes (0126): ${rightAnswer.length} — ${rightAnswer.join(" | ") || "(none)"}`);
  console.log(`   filter at the end (the bug):      ${wrongAnswer.length} — ${wrongAnswer.join(" | ") || "(none)"}`);
  check(
    "the end-filtered version returns NOTHING — the trap is real, not theoretical",
    wrongAnswer.length === 0,
    "its strict pass is non-empty because of a row the asker may not see, so 0023's relaxation never runs"
  );
  check(
    "0126 still answers, because its strict pass is empty for THIS asker",
    rightAnswer.length > 0,
    `${rightAnswer.length} loosely-matching documents they are entitled to`
  );
  check("and the private document is not among them", !rightAnswer.includes(PRIVATE_TITLE));
  await direct.query("rollback to savepoint s");
  console.log("");

  // -------------------------------------------------------------------------
  // 6. A DOCUMENT ARRIVING AFTER THIS LANDS — the real ingest path
  // -------------------------------------------------------------------------
  console.log(`6. a new document arriving from the Maintenance wiki`);
  await direct.query("savepoint s");
  const [fresh] = await rows(
    direct,
    `insert into knowledge_documents (doc_type, title, source, content, tags)
     values ('sop', 'PROBE — new wiki SOP', 'lark_wiki', 'A probe document about xero invoice reconciliation.', array['probe'])
     returning id, department_key, shared_at`
  );
  check(
    "0123's trigger stamps the owner from the SOURCE, with no caller involvement",
    fresh.department_key === "maintenance",
    `department_key=${fresh.department_key}`
  );
  check("and it is NOT published — sharing is an act", fresh.shared_at === null);
  const freshMember = await ask("probe xero invoice reconciliation", people.member.id);
  const freshOutsider = await ask("probe xero invoice reconciliation", people.outsider.id);
  const freshNobody = await ask("probe xero invoice reconciliation", null);
  check("Maintenance can retrieve it", freshMember.includes("PROBE — new wiki SOP"));
  check("somebody in no department cannot", !freshOutsider.includes("PROBE — new wiki SOP"));
  check("and neither can a caller with no identity (Dify)", !freshNobody.includes("PROBE — new wiki SOP"));
  await direct.query("rollback to savepoint s");
  console.log("");

  // -------------------------------------------------------------------------
  // 7. THE UNOWNED, UNPUBLISHED CASE — the one that surprises people
  // -------------------------------------------------------------------------
  console.log(`7. a hand-written console document, owned by nobody and published to nobody`);
  await direct.query("savepoint s");
  const [manual] = await rows(
    direct,
    `insert into knowledge_documents (doc_type, title, source, content, tags)
     values ('sop', 'PROBE — hand written', 'manual', 'A probe document about xero invoice reconciliation.', array['probe'])
     returning id, department_key, shared_at`
  );
  check("no source to inherit from, so no owner", manual.department_key === null);
  const manualSuper = await ask("probe xero invoice reconciliation", people.superAdmin.id);
  check(
    "invisible to EVERYONE, the super admin included — absence is a refusal (0123)",
    !manualSuper.includes("PROBE — hand written"),
    "correct fail-closed behaviour AND a silent one: /admin/knowledge needs an owner + Publish control (16.F.3)"
  );
  await direct.query("rollback to savepoint s");
  console.log("");

  // -------------------------------------------------------------------------
  // 8. What could not be shown
  // -------------------------------------------------------------------------
  const [{ n: deptCount }] = await rows(direct, `select count(*)::int n from departments where status='active'`);
  if (deptCount < 2) {
    unexercised(
      "one department's documents withheld from ANOTHER department",
      `there is ${deptCount} active department, so every refusal above is against somebody in NO department instead`
    );
  }
  const [{ n: privateCount }] = await rows(
    direct,
    `select count(*)::int n from knowledge_documents where deleted_at is null and shared_at is null`
  );
  if (privateCount === 0) {
    unexercised(
      "a genuinely private document in the live corpus",
      "all live documents are published, so section 4 constructs the state inside this transaction"
    );
  }
} finally {
  await direct.query("rollback").catch(() => {});
  rolledBack = true;
}

// ---------------------------------------------------------------------------
// 9. The database is exactly as it was found — re-read through PostgREST
// ---------------------------------------------------------------------------
console.log(`\n9. nothing was written`);
{
  const { data, error } = await db
    .from("knowledge_documents")
    .select("id, title, department_key, shared_at, deleted_at");
  if (error) throw new Error(`knowledge_documents: ${error.message}`);
  const live = data.filter((d) => !d.deleted_at);
  check("rollback executed", rolledBack);
  check("16 live documents, all still published", live.length === 16 && live.every((d) => d.shared_at), `${live.length} live, ${live.filter((d) => d.shared_at).length} published`);
  check("no probe document survived", !data.some((d) => d.title.startsWith("PROBE — ")));
}

console.log(
  `\n${failures === 0 ? "OK" : "FAILED"} — ${failures} failure(s), ${notExercised} not exercised\n`
);

// CLOSE THE CONNECTION, THEN SET AN EXIT CODE — never `process.exit()` here.
// On Windows, calling process.exit() with the pooler's TLS socket still open
// aborts the process with `Assertion failed: !(handle->flags &
// UV_HANDLE_CLOSING)` and status 0xC0000409, printed AFTER every check has
// reported `pass`. A crash banner under a clean run is the most confusing way
// available to report success, and a caller reading the exit code sees a
// failure that did not happen.
await direct.end();
process.exitCode = failures === 0 ? 0 : 1;
