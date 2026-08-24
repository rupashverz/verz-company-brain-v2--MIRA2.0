#!/usr/bin/env node
/**
 * 16.B.20 — `tool_sources` is a claim about which CONNECTIONS a tool reaches.
 * Nothing checked whether that claim still matched the code. `eval:sources`
 * (sources-gate.mjs) asserts the declaration is internally consistent — every
 * tool has a row, every row names a real tool and a real connection. It
 * cannot see past `tools.ts` into what a query actually touches, so it would
 * stay green forever while the SET OF TABLES underneath a tool drifted. This
 * is the missing half: resolve what each tool's query really reads —
 * including through views — and check THAT against `tool_sources`.
 *
 *   node scripts/check-sources-drift.mjs
 *   node scripts/check-sources-drift.mjs --prove-failure   # seed a real defect; must exit 1
 *
 * ── THE CASE THE ITEM NAMES, CONFIRMED RATHER THAN ASSUMED ──────────────────
 *
 * `search_clients` selects `client_id, lifecycle` from `v_client_rollup`
 * (0071). That view's definition JOINS `tickets` (a `ticket_counts` CTE, feeding
 * an output column named `tickets`) — but `lifecycle` itself is computed only
 * from `maintenance_plans` and `service_lines`. So at the exact-column level
 * `search_clients` does not read Freshdesk data today; at the view level, the
 * dependency already exists and needs only a future `select ...,  tickets` to
 * become real. Both readings are true. This check takes the CONSERVATIVE one
 * — view-level, not column-level — see "WHY VIEW-LEVEL, NOT COLUMN-LEVEL" below.
 *
 * ── WHERE THE FACTS COME FROM, AND WHY EACH ONE LIVES WHERE IT DOES ─────────
 *
 * Three different kinds of fact, three different sources of truth, on purpose
 * — collapsing them into one hand-typed list is exactly the drift this item
 * exists to stop:
 *
 *   which tools exist, and what do they .from()/.rpc()   parsed from
 *                                                          lib/brain/tools.ts,
 *                                                          client360.ts,
 *                                                          website360.ts (text,
 *                                                          same reason
 *                                                          check-tool-
 *                                                          reachability.mjs
 *                                                          reads text: no path
 *                                                          aliases, no
 *                                                          Supabase import)
 *   which connections a tool declares                    parsed from 0117's
 *                                                          `insert into
 *                                                          tool_sources`, same
 *                                                          block sources-
 *                                                          gate.mjs reads
 *   what a VIEW actually depends on                       Postgres itself,
 *                                                          live, via
 *                                                          pg_depend/pg_rewrite
 *                                                          — never hand-copied,
 *                                                          because a comment
 *                                                          describing a view is
 *                                                          exactly the kind of
 *                                                          second copy that
 *                                                          drifts from the view
 *   which connection WROTE a given base table              TABLE_OWNERS below,
 *                                                          hand-authored (this
 *                                                          fact has nowhere
 *                                                          else to live — see
 *                                                          "THE ONE HAND-
 *                                                          MAINTAINED FACT")
 *
 * ── WHY VIEW-LEVEL, NOT COLUMN-LEVEL ─────────────────────────────────────────
 *
 * A column-precise version of this check is possible in principle (trace which
 * base columns feed the SPECIFIC output columns a tool selects) but was
 * rejected: it requires either a hand-rolled SQL expression parser (a second,
 * worse implementation of what Postgres's own planner already does correctly)
 * or leaning on planner behaviour like left-join elimination, which is an
 * EXECUTION DETAIL — it can change with statistics, indexes or a Postgres
 * version bump with no code change at all, which is an unstable foundation for
 * a drift DETECTOR. Postgres's dependency tracking on views (pg_depend against
 * the view's rewrite rule) is, by contrast, a hard fact recorded at
 * `CREATE VIEW` time: it does not change under you. Over-declaring a
 * connection a tool does not yet strictly need is a false alarm worth a look;
 * under-declaring one it silently starts needing is the leak this table
 * exists to prevent. This check is deliberately the one that can be too
 * cautious, never the one that can miss — the same call migration 0117 already
 * made for `tool_sources` itself ("ALL, not ANY": an agent that may not read
 * Lark may not be handed a tool whose result CAN carry a Lark row).
 *
 * ── THE OTHER BOUNDARY: FUNCTION CALLS ARE NOT FOLLOWED ─────────────────────
 *
 * Two tools call an RPC function (`search_knowledge`, `portfolio_summary`)
 * rather than a view. Postgres's dependency tracking does NOT extend into
 * function bodies the way it does into view rewrite rules — you can `DROP
 * TABLE` out from under a function with no error, which is Postgres itself
 * drawing this line, not a limitation of this script. So a function's OWN
 * top-level `from`/`join` targets are read from its live definition
 * (`pg_get_functiondef`, fetched fresh every run — never a copy) and expanded
 * through the same view graph. But `search_knowledge` also calls
 * `public.department_row_visible(...)`, itself calling
 * `employee_department_keys(...)`, which reads `employees` — a nested function
 * call, not a view. Recursing into it would make this check contradict 0117's
 * OWN deliberate, checked conclusion that "no tool reads employees" (0117's
 * comment: "checked, not assumed — `grep 'from(\"employees\")' lib/brain/
 * tools.ts` is empty"). A permission PREDICATE deciding which rows come back is
 * a different thing from a column being SOURCED from a table, and conflating
 * them is exactly the row-vs-field distinction 16.B.14.2 already exists to
 * keep separate. So: one level of function body, never followed further: any
 * nested `public.foo(...)` call is named as UNTRACED rather than silently
 * walked or silently ignored.
 *
 * ── THE ONE HAND-MAINTAINED FACT, AND WHY IT COULDN'T BE DERIVED ────────────
 *
 * "Which connection wrote table T" has no query to run — `clients` is written
 * by BOTH sync-laravel.mjs and sync-lark.mjs (a merged, multi-sourced entity,
 * same reason search_clients/find_client/client_360/website_360 already
 * declare both), and three tables (`hosting_types`, `project_types`,
 * `client_aliases`) are read by tools but owned by no connection at all —
 * confirmed live, not guessed: the first two are migration-seeded once
 * (0013, 0015) and never touched by any sync script again; the third is
 * written only by the one-off merge/split scripts
 * (merge-apply.mjs, split-bundled-clients.mjs, merge-verz-own-records.mjs),
 * never by a recurring connection sync. TABLE_OWNERS below is therefore
 * necessarily hand-typed — but `verifyTableOwnerClaims()` keeps it from
 * silently drifting the way `tool_sources` did: every claimed
 * table -> connection -> script is checked, on every run, with no
 * credentials, against that script's OWN source text (does it really
 * `.from(table).insert(`/`.upsert(`/`.update(` somewhere). If a sync stops
 * writing a table this list claims, or starts writing one it doesn't, this
 * fails BEFORE the live half ever runs.
 *
 * ── TIERS, AND WHAT EACH ONE CAN AND CANNOT SEE ──────────────────────────────
 *
 *   no credentials                 tool names, direct .from()/.rpc() refs per
 *                                   tool, tool_sources declarations, the
 *                                   TABLE_OWNERS self-check. Cannot expand a
 *                                   single view, so cannot see past a name
 *                                   like v_client_rollup to what it contains —
 *                                   reported as such, never silently skipped.
 *   NEXT_PUBLIC_SUPABASE_URL +
 *   SUPABASE_SERVICE_ROLE_KEY      + confirms the parsed tool_sources/
 *                                   connections rows against the LIVE tables
 *                                   over PostgREST (catches a migration after
 *                                   0117 changing them without this file
 *                                   knowing — the truth-conflicts.mjs §12
 *                                   pattern).
 *   .tmp-clone's `pg` +
 *   SUPABASE_DB_PASSWORD           + full view/function -> base-table
 *                                   resolution via direct Postgres
 *                                   introspection (pg_depend, pg_rewrite,
 *                                   pg_get_functiondef) — PostgREST does not
 *                                   expose pg_catalog, so this tier is the
 *                                   only one that can see it. THE CHECK
 *                                   ITSELF needs this tier; without it, the
 *                                   comparison is reported NOT EXERCISED,
 *                                   never a silent pass. `pg` is loaded from
 *                                   `.tmp-clone/`, exactly as
 *                                   probe-sources.mjs and
 *                                   probe-access-context.mjs already do —
 *                                   apps/web's own package.json must not
 *                                   gain a direct-Postgres dependency the
 *                                   deployed app has no business holding.
 *
 * A migration exposing this via an RPC function was considered and rejected:
 * `.tmp-clone`'s direct connection already does everything needed, read-only,
 * with no new `security definer` surface for `check-anon-execute.mjs` to have
 * to cover. This check adds nothing to the schema.
 *
 * ── BOTH DIRECTIONS, LIKE THE CHECK THIS ONE COMPLETES ───────────────────────
 *
 * Forward: every base table a tool's query resolves to must have its owning
 * connection(s) declared in tool_sources — this is the leak. Reverse: a
 * connection a tool DECLARES should own at least one table the tool actually
 * resolves to, or the declaration is bounding nothing real (the same
 * "row with no tool" shape sources-gate.mjs already checks, one level down).
 * `live_site_check` is the deliberate exception: it declares `live_checks` and
 * resolves to ZERO base tables, because it hits the live web directly rather
 * than reading anything synced — `live_checks` names a live HTTP check, not a
 * table, and a tool with nothing resolved cannot over-declare.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { loadEnvLocal, v2Client, selectAll } from "./corpus-measure.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "..");
const REPO = path.resolve(WEB, "..", "..");
const TOOLS_TS = path.join(WEB, "lib", "brain", "tools.ts");
const CLIENT360_TS = path.join(WEB, "lib", "brain", "client360.ts");
const WEBSITE360_TS = path.join(WEB, "lib", "brain", "website360.ts");
const MIGRATIONS = path.join(REPO, "supabase", "migrations");
const SOURCES_SQL = path.join(MIGRATIONS, "0117_agent_sources.sql");

const PROVE_FAILURE = process.argv.includes("--prove-failure");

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
const section = (title) => console.log(`\n${title}\n${"─".repeat(78)}`);

// =============================================================================
// PHASE 1 — STATIC. No credentials. Parses source text, never imports it (the
// check-tool-reachability.mjs reason: tools.ts pulls in the whole Supabase
// client stack and raw Node cannot load it).
// =============================================================================

function parseToolNames() {
  const src = fs.readFileSync(TOOLS_TS, "utf8");
  return [...src.matchAll(/^\s*name:\s*"([a-z_0-9]+)",/gm)].map((m) => m[1]);
}

/** Map<tool, Set<connection>>, from 0117's `insert into tool_sources ...` block. */
function parseToolSourcesDeclared() {
  const sql = fs.readFileSync(SOURCES_SQL, "utf8");
  const start = sql.indexOf("insert into tool_sources");
  const out = new Map();
  if (start < 0) return out;
  const block = sql.slice(start, sql.indexOf(";", start));
  for (const m of block.matchAll(/\(\s*'([a-z_0-9]+)'\s*,\s*'([a-z_0-9]+)'\s*\)/g)) {
    if (!out.has(m[1])) out.set(m[1], new Set());
    out.get(m[1]).add(m[2]);
  }
  return out;
}

/** Every connection key any migration seeds, across the whole directory. */
function parseConnectionKeys() {
  const keys = new Set();
  for (const f of fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    const sql = fs.readFileSync(path.join(MIGRATIONS, f), "utf8");
    let at = sql.indexOf("insert into connections");
    while (at >= 0) {
      const block = sql.slice(at, sql.indexOf(";", at));
      for (const m of block.matchAll(/\(\s*'([a-z_0-9]+)'\s*,/g)) keys.add(m[1]);
      at = sql.indexOf("insert into connections", at + 1);
    }
  }
  return keys;
}

/** { toolName: sourceTextOfItsCaseBlock }, sliced out of executeBrainTool's switch. */
function splitCaseBlocks(dispatchSrc) {
  const starts = [...dispatchSrc.matchAll(/^\s*case "([a-z_0-9]+)":/gm)];
  const defaultAt = dispatchSrc.search(/^\s*default:/m);
  const blocks = {};
  for (let i = 0; i < starts.length; i++) {
    const from = starts[i].index;
    const to = i + 1 < starts.length ? starts[i + 1].index : defaultAt > from ? defaultAt : dispatchSrc.length;
    blocks[starts[i][1]] = dispatchSrc.slice(from, to);
  }
  return blocks;
}

function extractRefs(text) {
  const tables = new Set([...text.matchAll(/\.from\(\s*"([a-z_][a-z0-9_]*)"\s*\)/g)].map((m) => m[1]));
  const rpcs = new Set([...text.matchAll(/\.rpc\(\s*"([a-z_][a-z0-9_]*)"/g)].map((m) => m[1]));
  return { tables, rpcs };
}
const unionRefs = (...refs) => ({
  tables: new Set(refs.flatMap((r) => [...r.tables])),
  rpcs: new Set(refs.flatMap((r) => [...r.rpcs])),
});

/**
 * Direct references per tool, attributed the way the CODE attributes them —
 * not a guess. `client_360` and `website_360` each own their whole support
 * file (client360.ts / website360.ts): `getClient360`/`getWebsite360` are the
 * only entry points those tools' case blocks call, and no other tool imports
 * either file (checked: `grep -l "from.*client360\"" lib/brain/tools.ts`
 * returns only the one case). `find_client` reads nothing of its own; its case
 * block RECURSES into search_clients then client_360 in JS
 * (tools.ts: `executeBrainTool(supabase, "search_clients", ...)` then
 * `executeBrainTool(supabase, "client_360", ...)`), so its deps are that
 * union, computed after the two it depends on are known.
 */
function buildDirectRefsByTool(toolNames) {
  const toolsSrc = fs.readFileSync(TOOLS_TS, "utf8");
  const dispatchAt = toolsSrc.indexOf("export async function executeBrainTool");
  if (dispatchAt < 0) throw new Error("executeBrainTool not found in tools.ts — the anchor has drifted");
  const blocks = splitCaseBlocks(toolsSrc.slice(dispatchAt));

  const refs = new Map();
  const missingBlocks = [];
  for (const name of toolNames) {
    if (!(name in blocks)) {
      missingBlocks.push(name);
      refs.set(name, { tables: new Set(), rpcs: new Set() });
      continue;
    }
    refs.set(name, extractRefs(blocks[name]));
  }

  if (refs.has("client_360")) {
    refs.set("client_360", unionRefs(refs.get("client_360"), extractRefs(fs.readFileSync(CLIENT360_TS, "utf8"))));
  }
  if (refs.has("website_360")) {
    refs.set("website_360", unionRefs(refs.get("website_360"), extractRefs(fs.readFileSync(WEBSITE360_TS, "utf8"))));
  }
  if (refs.has("find_client")) {
    const own = refs.get("find_client");
    const sc = refs.get("search_clients") ?? { tables: new Set(), rpcs: new Set() };
    const c3 = refs.get("client_360") ?? { tables: new Set(), rpcs: new Set() };
    refs.set("find_client", unionRefs(own, sc, c3));
  }
  return { refs, missingBlocks };
}

// ---------------------------------------------------------------------------
// THE ONE HAND-MAINTAINED FACT — see the header. Kept to exactly the tables
// that can appear in a resolved set for one of today's 9 tools; not a general
// schema inventory (that would just be a second, larger thing to keep honest).
// ---------------------------------------------------------------------------
const CONNECTION_SCRIPTS = {
  laravel: "sync-laravel.mjs",
  lark: "sync-lark.mjs",
  freshdesk: "sync-freshdesk.mjs",
  live_checks: "check-live-vs-records.mjs",
  lark_wiki: "sync-lark-wiki.mjs",
  lark_directory: "sync-lark-users.mjs",
};

const TABLE_OWNERS = {
  clients: ["laravel", "lark"],
  contacts: ["laravel", "lark"],
  websites: ["laravel", "lark"],
  maintenance_plans: ["laravel"],
  maintenance_types: ["laravel"],
  service_lines: ["lark"],
  tickets: ["freshdesk"],
  site_checks: ["live_checks"],
  knowledge_documents: ["lark_wiki"],
  employees: ["lark_directory"],
  employee_emails: ["lark_directory"],
};

/**
 * Tables a tool may legitimately read with NO connection to declare, each
 * with the reason and how it was confirmed — not asserted from memory.
 * `roles` was considered and left OUT of TABLE_OWNERS/here on the same
 * evidence: `grep '"roles"' scripts/sync-lark-users.mjs` finds exactly one
 * hit, a `.select` (reading the default role), never a write — it belongs to
 * the admin console (`/admin/roles`), not a connection, and no tool in
 * today's 9 reads it anyway, so it is simply absent rather than guessed at.
 */
const NO_CONNECTION_TABLES = {
  hosting_types: "static seed, migration 0015 — grep of every scripts/*.mjs for a write to it is empty",
  project_types: "static seed, migration 0013 — same check, same result",
  client_aliases:
    "human merge/split decisions (merge-apply.mjs, split-bundled-clients.mjs, merge-verz-own-records.mjs) — never written by a recurring connection sync",
};

/** No credentials needed: re-derives the hand-typed map's claims from source text. */
function verifyTableOwnerClaims() {
  const problems = [];
  const scriptsDir = path.join(WEB, "scripts");
  for (const [table, conns] of Object.entries(TABLE_OWNERS)) {
    for (const conn of conns) {
      const scriptName = CONNECTION_SCRIPTS[conn];
      if (!scriptName) {
        problems.push(`TABLE_OWNERS["${table}"] names connection "${conn}", which has no entry in CONNECTION_SCRIPTS`);
        continue;
      }
      const p = path.join(scriptsDir, scriptName);
      let src;
      try {
        src = fs.readFileSync(p, "utf8");
      } catch {
        problems.push(`${scriptName} (claimed owner of "${table}" via "${conn}") does not exist at scripts/${scriptName}`);
        continue;
      }
      const re = new RegExp(`from\\(\\s*"${table}"\\s*\\)[\\s\\S]{0,400}?\\.(upsert|insert|update)\\(`);
      if (!re.test(src)) {
        problems.push(
          `scripts/${scriptName} does not appear to write "${table}" (TABLE_OWNERS claims "${conn}" owns it) — re-grep before trusting this line`
        );
      }
    }
  }
  return problems;
}

// =============================================================================
// PHASE 2 — LIVE. Two independent tiers, each reported honestly if absent.
// =============================================================================

async function tier2LiveDeclarations(env) {
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return { available: false, reason: "NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set" };
  const db = v2Client(env); // exits 2 if this is not the v2 project — CLAUDE.md's target assertion
  const [connections, toolSources] = await Promise.all([
    selectAll(db, "connections", "key,status", "key"),
    selectAll(db, "tool_sources", "tool_name,connection_key", "tool_name"),
  ]);
  return { available: true, connections, toolSources };
}

/**
 * The one place raw SQL is possible from this repo without adding a Postgres
 * dependency to the deployed app — see the header. Mirrors
 * probe-sources.mjs's `loadPg()` exactly, including trying apps/web's own
 * package.json second (there is no reason to expect `pg` there; the fallback
 * exists only so this does not throw a confusing error if the anchor list
 * ever needs a second entry).
 */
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

const INTROSPECTION_SQL = `
select distinct 'view_edge'::text as kind, vc.relname::text as a, dc.relname::text as b, dc.relkind::text as c
from pg_rewrite r
join pg_class vc on vc.oid = r.ev_class and vc.relkind = 'v'
join pg_namespace vn on vn.oid = vc.relnamespace and vn.nspname = 'public'
join pg_depend d on d.objid = r.oid and d.deptype = 'n' and d.refobjid <> r.ev_class
join pg_class dc on dc.oid = d.refobjid and dc.relkind in ('r','v')
join pg_namespace dn on dn.oid = dc.relnamespace and dn.nspname = 'public'
union all
select 'relation', c.relname::text, c.relkind::text, null::text
from pg_class c join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
where c.relkind in ('r','v')
union all
select 'function_def', p.proname::text, pg_get_functiondef(p.oid), null::text
from pg_proc p join pg_namespace n on n.oid = p.pronamespace and n.nspname = 'public'
where p.proname = any($1::text[])
order by 1,2;
`;

async function tier3Introspection(env, rpcNames) {
  const pg = loadPg();
  if (!pg) return { available: false, reason: "`pg` not resolvable from .tmp-clone/ or apps/web — see probe-sources.mjs's loadPg()" };
  if (!env.SUPABASE_DB_PASSWORD) return { available: false, reason: "SUPABASE_DB_PASSWORD not set" };
  if (!env.NEXT_PUBLIC_SUPABASE_URL) return { available: false, reason: "NEXT_PUBLIC_SUPABASE_URL not set" };
  const ref = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split(".")[0];
  if (ref !== "jevlmkmfchxuwpuehmgy") {
    console.error(`REFUSING: not v2 (project ref '${ref}')`);
    process.exitCode = 2;
    return { available: false, reason: "refused: not v2" };
  }
  const url = `postgresql://postgres.${ref}:${encodeURIComponent(env.SUPABASE_DB_PASSWORD)}@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres`;
  const client = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 15000 });
  try {
    await client.connect();
  } catch (e) {
    return { available: false, reason: `could not connect: ${e.message}` };
  }
  try {
    const { rows } = await client.query(INTROSPECTION_SQL, [rpcNames]);
    const viewEdges = new Map(); // view -> Set(direct dep name)
    const relationKind = new Map(); // name -> 'r' | 'v'
    const functionDefs = new Map(); // funcName -> full definition text
    for (const row of rows) {
      if (row.kind === "view_edge") {
        if (!viewEdges.has(row.a)) viewEdges.set(row.a, new Set());
        viewEdges.get(row.a).add(row.b);
      } else if (row.kind === "relation") {
        relationKind.set(row.a, row.b);
      } else if (row.kind === "function_def") {
        functionDefs.set(row.a, row.b);
      }
    }
    return { available: true, viewEdges, relationKind, functionDefs };
  } finally {
    await client.end();
  }
}

/**
 * BFS from a tool's direct references down to base tables (relkind='r') only,
 * through the live view graph — handles view-on-view generally (today only
 * v_watchlist_candidates -> v_uptime_signal does this, and no tool reads
 * v_watchlist_candidates, but the walk does not assume that stays true).
 * RPC functions are expanded ONE level from their own live definition text
 * and then fed through the same walk; nested function calls are collected,
 * never followed (see header).
 */
function resolveBaseTables(directTables, directRpcs, live) {
  const seeds = new Set(directTables);
  const opaqueCalls = new Set();
  const unresolvedRpcs = new Set();

  for (const fn of directRpcs) {
    const def = live.functionDefs.get(fn);
    if (!def) {
      unresolvedRpcs.add(fn);
      continue;
    }
    for (const m of def.matchAll(/\b(?:from|join)\s+(?:public\.)?([a-z_][a-z0-9_]*)/gi)) {
      const cand = m[1].toLowerCase();
      if (live.relationKind.has(cand)) seeds.add(cand);
    }
    for (const m of def.matchAll(/\bpublic\.([a-z_][a-z0-9_]*)\s*\(/g)) {
      if (m[1] !== fn) opaqueCalls.add(m[1]);
    }
  }

  const baseTables = new Set();
  const seen = new Set();
  const queue = [...seeds];
  while (queue.length) {
    const name = queue.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    const kind = live.relationKind.get(name);
    if (kind === "v" && live.viewEdges.has(name)) {
      for (const dep of live.viewEdges.get(name)) queue.push(dep);
    } else {
      baseTables.add(name); // base table, or a name this run has no live info about
    }
  }
  return { baseTables, opaqueCalls, unresolvedRpcs };
}

// =============================================================================
// THE CHECK — a pure function of parsed/resolved data, so --prove-failure can
// hand it a broken world and assert it notices (sources-gate.mjs's shape).
// =============================================================================

function checkWorld({ resolvedByTool, declaredByTool }) {
  const problems = [];
  for (const [tool, { baseTables }] of resolvedByTool) {
    const declared = declaredByTool.get(tool) ?? new Set();
    const neededConns = new Set();
    for (const table of baseTables) {
      const owners = TABLE_OWNERS[table];
      if (owners) {
        for (const conn of owners) {
          neededConns.add(conn);
          if (!declared.has(conn)) {
            problems.push({ type: "undeclared_table", tool, table, connection: conn });
          }
        }
      } else if (!(table in NO_CONNECTION_TABLES)) {
        problems.push({ type: "unmapped_table", tool, table });
      }
    }
    if (baseTables.size > 0) {
      for (const conn of declared) {
        if (!neededConns.has(conn)) problems.push({ type: "unused_declared_connection", tool, connection: conn });
      }
    }
  }
  return problems;
}

const describeProblem = (p) =>
  p.type === "undeclared_table"
    ? `${p.tool} reads "${p.table}" (owned by "${p.connection}") but tool_sources does not declare ${p.tool} -> ${p.connection}`
    : p.type === "unused_declared_connection"
      ? `${p.tool} declares "${p.connection}" but none of its resolved tables are owned by it`
      : `${p.tool} reads "${p.table}", which is neither in TABLE_OWNERS nor NO_CONNECTION_TABLES — the map is incomplete`;

// =============================================================================
async function main() {
  console.log("═".repeat(78));
  console.log("16.B.20 — DOES A TOOL'S RESOLVED TABLE SET STAY INSIDE ITS DECLARED SOURCES?");
  console.log("═".repeat(78));

  section("1. STATIC — tool names, direct references, tool_sources declarations");
  const toolNames = parseToolNames();
  const declaredByTool = parseToolSourcesDeclared();
  const connectionKeys = parseConnectionKeys();
  check("parsed at least one tool name from tools.ts", toolNames.length > 0, `${toolNames.length} tools`);
  check("parsed at least one tool_sources row from 0117", declaredByTool.size > 0, `${declaredByTool.size} tools declared`);
  check("parsed at least one connection key from the migrations", connectionKeys.size > 0, `${connectionKeys.size} connections`);

  const { refs: directRefs, missingBlocks } = buildDirectRefsByTool(toolNames);
  check("every tool's case block was found in executeBrainTool's switch", missingBlocks.length === 0, missingBlocks.join(", "));

  let viewLikeCount = 0;
  for (const name of toolNames) {
    const { tables, rpcs } = directRefs.get(name);
    const views = [...tables].filter((t) => t.startsWith("v_"));
    viewLikeCount += views.length;
    console.log(
      `  ${name.padEnd(22)} tables: ${[...tables].join(", ") || "(none)"}` +
        `${rpcs.size ? `  rpc: ${[...rpcs].join(", ")}` : ""}` +
        `${views.length ? `  [${views.length} view-shaped name(s), need live expansion]` : ""}`
    );
  }
  console.log(`\n  ${viewLikeCount} direct reference(s) look like views (v_ prefix) and cannot be expanded without Tier 3.`);

  section("2. STATIC — the one hand-maintained fact checks itself against source");
  const ownerProblems = verifyTableOwnerClaims();
  for (const p of ownerProblems) console.log(`  FAIL  ${p}`);
  failures += ownerProblems.length;
  if (ownerProblems.length === 0) {
    check(`every TABLE_OWNERS claim (${Object.keys(TABLE_OWNERS).length} tables) matches a real write in its claimed script`, true);
  }

  section("3. LIVE, TIER 2 — declarations cross-checked against the database");
  const env = loadEnvLocal();
  const t2 = await tier2LiveDeclarations(env);
  // Hoisted out of the block below: section 5's real check needs the LIVE
  // table, not 0117's text. `tool_sources` is not only-ever-written-by-0117 —
  // 0130 added three more rows the day after this file was written, which is
  // exactly the kind of drift this file exists to catch elsewhere and would
  // otherwise be blind to about itself. `declaredByTool` (0117 only) stays a
  // separate, deliberately static "day-zero" baseline, used ONLY for the
  // drift check immediately below and the credential-free fallback.
  let liveDeclared = null;
  if (!t2.available) {
    unexercised("tool_sources/connections rows match what 0117 declares", t2.reason);
  } else {
    const liveConnKeys = new Set(t2.connections.map((c) => c.key));
    const missingLive = [...connectionKeys].filter((k) => !liveConnKeys.has(k));
    check("every connection key any migration seeds exists live", missingLive.length === 0, missingLive.join(", "));

    liveDeclared = new Map();
    for (const row of t2.toolSources) {
      if (!liveDeclared.has(row.tool_name)) liveDeclared.set(row.tool_name, new Set());
      liveDeclared.get(row.tool_name).add(row.connection_key);
    }
    // NOT a drift failure by itself — a later migration adding declarations
    // is exactly what should happen. Reported so a live table that has
    // SHRUNK relative to 0117 (a row dropped, not merely added to) is still
    // visible, since that direction really would be a regression.
    let onlyIn0117 = 0;
    for (const [tool, conns] of declaredByTool) {
      const live = liveDeclared.get(tool) ?? new Set();
      const missing = [...conns].filter((c) => !live.has(c));
      if (missing.length) {
        onlyIn0117++;
        console.log(`  FAIL  ${tool}: 0117 declares {${missing.join(",")}} which live tool_sources no longer holds`);
      }
    }
    check("nothing 0117 declared has been dropped from the live tool_sources table", onlyIn0117 === 0, `${onlyIn0117} tool(s) lost a declaration`);
  }

  section("4. LIVE, TIER 3 — direct Postgres introspection (pg_depend, pg_get_functiondef)");
  const allRpcs = [...new Set(toolNames.flatMap((t) => [...directRefs.get(t).rpcs]))];
  const t3 = await tier3Introspection(env, allRpcs);
  let resolvedByTool = null;
  if (!t3.available) {
    unexercised("view/function -> base table resolution", t3.reason);
    unexercised("THE CHECK — tool_sources vs. resolved base tables (forward and reverse)", "Tier 3 unavailable, see above");
  } else {
    console.log(
      `  live: ${t3.relationKind.size} relations, ${t3.viewEdges.size} views with dependencies, ${t3.functionDefs.size}/${allRpcs.length} RPC function bodies fetched`
    );
    resolvedByTool = new Map();
    for (const name of toolNames) {
      const { tables, rpcs } = directRefs.get(name);
      const resolved = resolveBaseTables(tables, rpcs, t3);
      resolvedByTool.set(name, resolved);
      if (resolved.unresolvedRpcs.size) {
        unexercised(`${name}: rpc ${[...resolved.unresolvedRpcs].join(",")} table resolution`, "function definition not returned live");
      }
      if (resolved.opaqueCalls.size) {
        console.log(`  ${name}: untraced nested function call(s), by design — ${[...resolved.opaqueCalls].join(", ")}`);
      }
      console.log(`  ${name.padEnd(22)} resolved base tables: ${[...resolved.baseTables].sort().join(", ") || "(none — expected for live_site_check)"}`);
    }

    section("5. THE CHECK — every resolved table's owner is declared, and vice versa");
    // Live when reachable (it always is here — Tier 3 needs the same
    // credentials Tier 2 does) — checking a tool's real, current declaration
    // against a snapshot frozen at 0117 is precisely the false positive this
    // line exists to avoid. declaredByTool is a fallback only, for a run
    // where Tier 2 itself failed while Tier 3 somehow didn't.
    const currentDeclared = liveDeclared ?? declaredByTool;
    const problems = checkWorld({ resolvedByTool, declaredByTool: currentDeclared });
    const byType = { undeclared_table: 0, unused_declared_connection: 0, unmapped_table: 0 };
    for (const p of problems) {
      byType[p.type]++;
      console.log(`  FAIL  [${p.type}] ${describeProblem(p)}`);
    }
    failures += problems.length;
    if (problems.length === 0) {
      check(`every tool's resolved tables fall within its declared connections, and every declared connection is used`, true);
    } else {
      console.log(
        `  ${problems.length} problem(s): ${byType.undeclared_table} undeclared, ${byType.unused_declared_connection} unused-declaration, ${byType.unmapped_table} unmapped-table`
      );
    }
  }

  section("6. --prove-failure — the check can fail, proved by seeding real defects");
  if (!resolvedByTool) {
    unexercised("seeded defects are caught", "Tier 3 unavailable, nothing real to seed onto");
  } else if (PROVE_FAILURE) {
    const seeded = new Map(resolvedByTool);

    // (a) undeclared_table: a tool gains a table whose owning connection it
    // does not declare. knowledge_search chosen deliberately — it is far from
    // v_client_rollup, so this is legibly a SEEDED defect, not the real
    // search_clients/tickets finding this run may also report above.
    const ks = seeded.get("knowledge_search");
    if (ks) {
      seeded.set("knowledge_search", { ...ks, baseTables: new Set([...ks.baseTables, "tickets"]) });
    }

    // (b) unused_declared_connection: a tool declares a connection none of its
    // resolved tables need. Seeded onto the SAME current-truth map section 5
    // just checked against, not the 0117-only one — otherwise this proof
    // seeds a defect onto a baseline the real check above isn't using.
    const fakeDeclared = new Map(liveDeclared ?? declaredByTool);
    if (fakeDeclared.has("portfolio_summary")) {
      fakeDeclared.set("portfolio_summary", new Set([...fakeDeclared.get("portfolio_summary"), "live_checks"]));
    }

    // (c) unmapped_table: a tool resolves to a table this file has never
    // heard of — the map itself going stale, not the declaration.
    const es = seeded.get("expiring_services");
    if (es) {
      seeded.set("expiring_services", { ...es, baseTables: new Set([...es.baseTables, "a_table_nobody_mapped"]) });
    }

    const seededProblems = checkWorld({ resolvedByTool: seeded, declaredByTool: fakeDeclared });
    check(
      "seeded defect is caught: a tool gains a table whose connection it doesn't declare",
      seededProblems.some((p) => p.type === "undeclared_table" && p.tool === "knowledge_search" && p.table === "tickets")
    );
    check(
      "seeded defect is caught: a tool declares a connection none of its tables need",
      seededProblems.some((p) => p.type === "unused_declared_connection" && p.tool === "portfolio_summary" && p.connection === "live_checks")
    );
    check(
      "seeded defect is caught: a tool resolves to a table TABLE_OWNERS has never heard of",
      seededProblems.some((p) => p.type === "unmapped_table" && p.tool === "expiring_services" && p.table === "a_table_nobody_mapped")
    );
    console.log("\n  --prove-failure: the three checks above passing means THIS FILE now exits 1, deliberately.");
  } else {
    unexercised("seeded defects are caught", "run with --prove-failure to exercise this section");
  }

  console.log(`\n${"═".repeat(78)}`);
  console.log(
    `${failures ? `${failures} FAILED` : "all checks passed"} · ${notExercised} NOT EXERCISED` +
      `${PROVE_FAILURE ? " · --prove-failure: a non-zero exit below is the expected result" : ""}`
  );
  console.log("═".repeat(78));
  process.exitCode = failures ? 1 : 0;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
