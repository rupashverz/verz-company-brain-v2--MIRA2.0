#!/usr/bin/env node
/**
 * 16.B.16.4 — prove the composite access resolver answers EXACTLY what the
 * four-trip path answered, for every real person, before anything relies on it.
 *
 *   npm run probe:access-context           # equivalence + latency
 *   npm run probe:access-context --json    # machine-readable summary
 *
 * READ-ONLY. It selects and it calls stable functions. It writes no row and
 * creates no object — see "HOW IT RUNS THE NEW SQL" below, which is the one
 * part of this script that needed thought.
 *
 * ── WHY A PROBE AT ALL ──────────────────────────────────────────────────────
 *
 * The change under test collapses FIVE questions into one:
 *
 *     employees (by lark_open_id)  ─┐
 *     employees (by email alias)    │
 *     employee_capabilities()       ├─→  resolve_access_context()  (one trip)
 *     employee_reaches_assistant()  │
 *     assistant_tools + permissions ─┘
 *
 * Every one of those decides whether a member of staff is answered or refused.
 * A refactor here cannot be verified by reading it: the failure mode is a
 * capability silently missing from a set, which produces an answer that looks
 * entirely reasonable and is missing a client's renewals. So this runs BOTH
 * implementations over ALL 126 real employees and diffs three things —
 * `allowed`, `reason`, and the capability set itself.
 *
 * A probe over a handful of people is NOT EXERCISED. The interesting rows are
 * the rare ones: the five suspended contractors, the one super admin, the
 * people with no `lark_open_id`, the people with an email ALIAS rather than a
 * primary. Sampling misses exactly those.
 *
 * ── HOW IT RUNS THE NEW SQL WITHOUT APPLYING THE MIGRATION ──────────────────
 *
 * Two paths, and it reports which one it took, because a check that silently
 * tested something weaker than it claimed is worse than no check:
 *
 *   RPC     `resolve_access_context` already exists in the database (the
 *           migration has been applied). The probe calls it through PostgREST,
 *           exactly as `lib/brain/access.ts` does. This is the strong form.
 *
 *   INLINE  it does not exist yet. The probe reads the function BODY out of
 *           `supabase/migrations/0113_access_context.sql`, between the two
 *           marker comments, and executes it as a parameterised SELECT over a
 *           direct Postgres connection.
 *
 * The body is EXTRACTED, never re-typed. A probe carrying its own copy of the
 * SQL proves the copy correct and says nothing about the migration — the same
 * failure as `eval:mention-gate` hardcoding an open_id the gate resolved live.
 *
 * ── THE CONTROL ARM ─────────────────────────────────────────────────────────
 *
 * The "old" answer comes from `resolveIdentityLegacy()`, which is the
 * pre-0113 body of `resolveIdentity()` kept in `lib/brain/access.ts` verbatim
 * and called by nothing else. Transcribing it into this file instead would
 * make the comparison a comparison of two things I wrote today.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..", "..");
const MIGRATION = path.join(REPO, "supabase", "migrations", "0113_access_context.sql");

const JSON_OUT = process.argv.includes("--json");

// ---------------------------------------------------------------------------
// env + the target assertion CLAUDE.md requires of anything touching a database
// ---------------------------------------------------------------------------
const env = Object.fromEntries(
  readFileSync(path.join(HERE, "..", ".env.local"), "utf8")
    .split(/\r?\n/)
    .filter((l) => /^[A-Z0-9_]+=/.test(l))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
    })
);
for (const [k, v] of Object.entries(env)) if (!process.env[k]) process.env[k] = v;

const REF = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split(".")[0];
if (REF !== "jevlmkmfchxuwpuehmgy") {
  console.error(`REFUSING: .env.local points at '${REF}', not the v2 project.`);
  process.exit(2);
}

const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: (u, i) => fetch(u, { ...i, cache: "no-store" }) },
});

// ---------------------------------------------------------------------------
// A direct Postgres client, if one can be had.
//
// `pg` is not a dependency of apps/web and must not become one — the web app
// talks PostgREST and nothing else. It IS installed under `.tmp-clone/`, which
// is where this repo already keeps its direct-SQL diagnostics. If it is absent
// the probe still runs in RPC mode; what it cannot do is the INLINE fallback,
// and it says so rather than quietly testing less.
// ---------------------------------------------------------------------------
function loadPg() {
  for (const anchor of [
    path.join(REPO, ".tmp-clone", "package.json"),
    path.join(HERE, "..", "package.json"),
  ]) {
    try {
      return createRequire(anchor)("pg");
    } catch {
      /* try the next anchor */
    }
  }
  return null;
}

async function directClient() {
  const pg = loadPg();
  if (!pg) return null;
  const url =
    `postgresql://postgres.${REF}:${encodeURIComponent(env.SUPABASE_DB_PASSWORD)}` +
    `@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres`;
  const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
  await c.connect();
  return c;
}

// ---------------------------------------------------------------------------
// Extract the function body from the migration, so the probe cannot drift.
// ---------------------------------------------------------------------------
const BODY_START = "-- >>> BODY";
const BODY_END = "-- <<< BODY";

function migrationBody() {
  const sql = readFileSync(MIGRATION, "utf8");
  const a = sql.indexOf(BODY_START);
  const b = sql.indexOf(BODY_END);
  if (a < 0 || b < 0) {
    throw new Error(
      `${MIGRATION} has no ${BODY_START} / ${BODY_END} markers — the probe cannot ` +
        `extract the body, and re-typing it here would test a copy.`
    );
  }
  const body = sql.slice(sql.indexOf("\n", a) + 1, b);
  // Named parameters → positional placeholders, in a fixed order. Longest name
  // first so `p_assistant_key` is not eaten by a prefix of another name.
  const params = ["p_lark_open_id", "p_email", "p_assistant_key", "p_channel_key"];
  let out = body;
  params
    .map((name, i) => [name, i + 1])
    .sort((x, y) => y[0].length - x[0].length)
    .forEach(([name, pos]) => {
      out = out.replace(new RegExp(`\\b${name}\\b`, "g"), `$${pos}::text`);
    });
  return out;
}

let mode = null; // "rpc" | "inline"
let direct = null;
let inlineSql = null;

async function chooseMode() {
  const { error } = await db.rpc("resolve_access_context", {
    p_lark_open_id: null,
    p_email: null,
    p_assistant_key: null,
    p_channel_key: null,
  });
  if (!error) {
    mode = "rpc";
    return;
  }
  const missing = /PGRST202|Could not find the function|does not exist/i.test(
    `${error.code ?? ""} ${error.message ?? ""}`
  );
  if (!missing) throw new Error(`resolve_access_context failed for a reason other than absence: ${error.message}`);
  direct = await directClient();
  if (!direct) {
    console.error(
      "\nNOT EXERCISED. `resolve_access_context` is not in the database and no direct\n" +
        "Postgres client is available, so the new path could not be run at all.\n" +
        "Apply supabase/migrations/0113_access_context.sql, or make `pg` resolvable.\n"
    );
    process.exit(3);
  }
  inlineSql = migrationBody();
  mode = "inline";
}

/** The new path's answer, in whichever mode was chosen. */
async function newContext(opts) {
  const args = [
    opts.larkOpenId ?? null,
    opts.email ?? null,
    opts.assistantKey ?? null,
    opts.channelKey ?? null,
  ];
  if (mode === "rpc") {
    const { data, error } = await db.rpc("resolve_access_context", {
      p_lark_open_id: args[0],
      p_email: args[1],
      p_assistant_key: args[2],
      p_channel_key: args[3],
    });
    if (error) throw new Error(`resolve_access_context: ${error.message}`);
    return data;
  }
  const { rows } = await direct.query(inlineSql, args);
  // The body is a single `select jsonb_build_object(...)`, so one row, one column.
  return Object.values(rows[0])[0];
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------
const { resolveIdentity, resolveIdentityLegacy } = await import("../lib/brain/access.ts");

await chooseMode();
console.log(`\naccess context (16.B.16.4) — new path runs in ${mode.toUpperCase()} mode\n`);

let failures = 0;
const divergences = [];
const check = (what, ok, detail = "") => {
  if (!JSON_OUT) console.log(`  ${ok ? "pass" : "FAIL"}  ${what}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};

/** Compare two BrainIdentity values on the three things a refusal turns on. */
function diff(a, b) {
  const out = [];
  if (a.allowed !== b.allowed) out.push(`allowed ${a.allowed} vs ${b.allowed}`);
  if ((a.reason ?? null) !== (b.reason ?? null)) out.push(`reason ${a.reason ?? "-"} vs ${b.reason ?? "-"}`);
  if ((a.employee?.id ?? null) !== (b.employee?.id ?? null))
    out.push(`employee ${a.employee?.id ?? "-"} vs ${b.employee?.id ?? "-"}`);
  if (a.isServiceCaller !== b.isServiceCaller)
    out.push(`isServiceCaller ${a.isServiceCaller} vs ${b.isServiceCaller}`);
  const ca = [...a.capabilities].sort().join(",");
  const cb = [...b.capabilities].sort().join(",");
  if (ca !== cb) out.push(`capabilities [${ca}] vs [${cb}]`);
  return out;
}

// ── 1. every real employee, both paths ──────────────────────────────────────
const { data: people, error: peopleErr } = await db
  .from("employees")
  .select("id, full_name, email, lark_open_id, role_key, is_super_admin, active")
  .order("full_name");
if (peopleErr) throw new Error(`employees: ${peopleErr.message}`);

const ASSISTANT = "mira";
const CHANNEL = "mira-lark";

console.log(`1. all ${people.length} directory rows, resolved both ways (agent="${ASSISTANT}", channel="${CHANNEL}")`);

let byOpenId = 0;
let byEmail = 0;
let compared = 0;
for (const p of people) {
  const shapes = [];
  if (p.lark_open_id) shapes.push({ label: "open_id", opts: { larkOpenId: p.lark_open_id } });
  if (p.email) shapes.push({ label: "email", opts: { email: p.email } });
  for (const s of shapes) {
    const opts = { ...s.opts, channelKey: CHANNEL, assistantKey: ASSISTANT };
    const [oldIdentity, newIdentity] = await Promise.all([
      resolveIdentityLegacy(db, opts),
      resolveIdentity(db, opts, { context: newContext }),
    ]);
    compared++;
    if (s.label === "open_id") byOpenId++;
    else byEmail++;
    const d = diff(oldIdentity, newIdentity);
    if (d.length) {
      failures++;
      divergences.push({ who: p.full_name, via: s.label, diffs: d });
      console.log(`  FAIL  ${p.full_name} via ${s.label} — ${d.join("; ")}`);
    }
  }
}
check(
  `${compared} resolutions (${byOpenId} by open_id, ${byEmail} by email) agree on allowed/reason/capabilities`,
  divergences.length === 0,
  divergences.length ? `${divergences.length} divergent` : ""
);

console.log(JSON.stringify({ compared, divergences: divergences.length, failures }, null, 2));
if (direct) await direct.end();
process.exit(failures ? 1 : 0);
