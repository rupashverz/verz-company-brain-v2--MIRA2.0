#!/usr/bin/env node
/**
 * 16.B.16.4 — prove the composite access resolver answers EXACTLY what the
 * four-trip path answered, for every real person, before anything relies on it.
 *
 *   npm run probe:access-context
 *   npm run probe:access-context -- --json
 *
 * READ-ONLY. It selects, and it calls functions declared `stable`. It writes no
 * row and creates no database object — see "HOW IT RUNS THE NEW SQL", which is
 * the one part of this script that needed thought.
 *
 * ── WHY A PROBE AT ALL ──────────────────────────────────────────────────────
 *
 * The change under test collapses five questions into one:
 *
 *     employees (by lark_open_id)   ┐
 *     employee_by_email + employees │
 *     employee_capabilities()       ├─→  resolve_access_context()   ONE trip
 *     employee_reaches_assistant()  │
 *     assistant_tools ⋈ permissions ┘
 *
 * Every one of those decides whether a member of staff is answered or refused.
 * A refactor here cannot be verified by reading it: the failure mode is one
 * capability quietly missing from a set, which produces an answer that looks
 * entirely reasonable and is missing a client's renewals. So this runs BOTH
 * implementations over EVERY directory row and diffs `allowed`, `reason`, the
 * matched person, and the capability set itself.
 *
 * A probe over a handful of people is NOT EXERCISED. The rows that matter are
 * the rare ones — the suspended contractors, the single super admin, the people
 * with no `lark_open_id`, the people whose address is an ALIAS rather than a
 * primary. Sampling misses exactly those.
 *
 * ── HOW IT RUNS THE NEW SQL WITHOUT APPLYING THE MIGRATION ──────────────────
 *
 * Two modes, and it prints which one it took, because a check that silently
 * tested something weaker than it claimed is worse than no check:
 *
 *   RPC     `resolve_access_context` is in the database. The probe calls
 *           `resolveIdentity()` itself, so what is proven is the whole wiring —
 *           PostgREST, argument names, jsonb shape, decision logic.
 *
 *   INLINE  it is not there yet. The probe reads the function BODY out of
 *           `supabase/migrations/0113_access_context.sql`, between the two
 *           marker comments, runs it as a parameterised SELECT over a direct
 *           Postgres connection, and feeds the result to the SAME
 *           `resolveIdentityFromContext()` the request path uses.
 *
 * The body is EXTRACTED, never re-typed. A probe carrying its own copy of the
 * SQL proves the copy correct and says nothing about the migration — the same
 * defect as `eval:mention-gate` hardcoding an open_id that the gate resolved
 * live, which made a working gate look broken for a day.
 *
 * INLINE proves the SQL. RPC proves the SQL *and* the wiring. **Re-run this in
 * RPC mode once 0113 is applied** — the script says so on its way out.
 *
 * ── THE CONTROL ARM ─────────────────────────────────────────────────────────
 *
 * The "old" answer comes from `resolveIdentityLegacy()` in `lib/brain/access.ts`
 * — the pre-0113 body, kept verbatim and called by nothing else on a healthy
 * deploy. Transcribing it into this file would make the comparison a comparison
 * of two things one person wrote on one afternoon.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
// The target assertion lives in ONE place. `v2Client()` refuses anything that
// is not the v2 project ref and exits 2, which is what CLAUDE.md requires of
// every script that can reach a database — copying the check here would be a
// second copy to keep in step with, and the copy is the one that goes stale.
import { loadEnvLocal, v2Client, selectAll } from "./corpus-measure.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "..");
const REPO = path.resolve(WEB, "..", "..");
const MIGRATION = path.join(REPO, "supabase", "migrations", "0113_access_context.sql");

const JSON_OUT = process.argv.includes("--json");
const AGENT = "mira";
const CHANNEL = "mira-lark";

// Production constants this probe reports AGAINST rather than re-derives.
// 16.A.9's whole subject is that a figure without its denominator is the
// defect, so both the numerator's source and the denominator's are named.
const PROD_TRIP_MS = 301; // 16.B.16, measured against the deployed functions

// ---------------------------------------------------------------------------
// env, and the target assertion CLAUDE.md requires of anything touching a
// database from a script
// ---------------------------------------------------------------------------
const env = loadEnvLocal();
for (const [k, v] of Object.entries(env)) if (!process.env[k]) process.env[k] = v;

const db = v2Client(env); // exits 2 if this is not the v2 project
const SUPABASE_URL = env.NEXT_PUBLIC_SUPABASE_URL;
const REF = new URL(SUPABASE_URL).hostname.split(".")[0];

// ---------------------------------------------------------------------------
// TRIPS, COUNTED RATHER THAN ASSERTED.
//
// The whole item is stated in round trips, so a probe that carried the numbers
// 4 and 1 as constants would be reporting what somebody believed rather than
// what the code did — and it would keep reporting 1 the day a fifth question
// crept back in. `v2Client` builds its client with `(u, i) => fetch(...)`,
// which resolves `fetch` from the global scope on every call, so swapping the
// global counts every PostgREST request the resolver makes.
// ---------------------------------------------------------------------------
async function countTrips(fn) {
  const real = globalThis.fetch;
  let postgrest = 0;
  globalThis.fetch = (u, i) => {
    if (String(u).startsWith(SUPABASE_URL)) postgrest++;
    return real(u, i);
  };
  const directBefore = directQueries;
  try {
    const value = await fn();
    return { value, postgrest, direct: directQueries - directBefore };
  } finally {
    globalThis.fetch = real;
  }
}
let directQueries = 0;

const {
  resolveIdentity,
  resolveIdentityLegacy,
  resolveIdentityFromContext,
  serviceCallerExemption,
  allowedToolNames,
} = await import("../lib/brain/access.ts");
const { refreshSettings, settingOrEnv, settingSource } = await import("../lib/settings.ts");

/**
 * Run something under a given BRAIN_ACCESS_MODE.
 *
 * PRODUCTION RUNS `whitelist`; a laptop's `.env.local` does not set the
 * variable at all, so a probe left to its own devices exercises `allow_all` —
 * the mode in which an unknown person is ALLOWED and the refusal branch that
 * matters most is never reached. That is a suite passing without testing the
 * thing it exists for.
 *
 * The override is in-process and read-only: `settings.BRAIN_ACCESS_MODE` is
 * NULL, so `settingOrEnv` falls through to the environment, and nothing here
 * writes a row. Asserted rather than assumed — if somebody sets that row, the
 * database wins and this override would silently do nothing.
 */
async function withAccessMode(mode, fn) {
  const before = process.env.BRAIN_ACCESS_MODE;
  process.env.BRAIN_ACCESS_MODE = mode;
  await refreshSettings(true);
  if (settingSource("BRAIN_ACCESS_MODE") !== "environment") {
    throw new Error(
      "settings.BRAIN_ACCESS_MODE now holds a value, so the database decides the mode " +
        "and this probe can no longer exercise both. Clear the row, or run the probe twice."
    );
  }
  try {
    return await fn();
  } finally {
    if (before === undefined) delete process.env.BRAIN_ACCESS_MODE;
    else process.env.BRAIN_ACCESS_MODE = before;
    await refreshSettings(true);
  }
}

// ---------------------------------------------------------------------------
// A direct Postgres client, if one can be had.
//
// `pg` is not a dependency of apps/web and must not become one — the web app
// talks PostgREST and nothing else. It IS installed under `.tmp-clone/`, where
// this repo already keeps its direct-SQL diagnostics. Without it the probe can
// still run in RPC mode; what it cannot do is INLINE, and it says so rather
// than quietly testing less.
// ---------------------------------------------------------------------------
function loadPg() {
  for (const anchor of [
    path.join(REPO, ".tmp-clone", "package.json"),
    path.join(WEB, "package.json"),
  ]) {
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
  const url =
    `postgresql://postgres.${REF}:${encodeURIComponent(env.SUPABASE_DB_PASSWORD)}` +
    `@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres`;
  const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
  await c.connect();
  // Counted for the same reason the PostgREST calls are: in INLINE mode this is
  // where the composite's one trip actually goes, and "1" has to be observed.
  const query = c.query.bind(c);
  c.query = (...args) => {
    directQueries++;
    return query(...args);
  };
  return c;
}

// ---------------------------------------------------------------------------
// Extract the function body from the migration, so the probe cannot drift
// ---------------------------------------------------------------------------
const PARAMS = ["p_lark_open_id", "p_email", "p_assistant_key", "p_channel_key"];

function migrationBody() {
  const sql = readFileSync(MIGRATION, "utf8");
  const a = sql.indexOf("-- >>> BODY");
  const b = sql.indexOf("-- <<< BODY");
  if (a < 0 || b < 0) {
    throw new Error(
      `${MIGRATION} has lost its "-- >>> BODY" / "-- <<< BODY" markers. The probe ` +
        `extracts the SQL it tests from the migration; re-typing it here would test a copy.`
    );
  }
  // Skip the marker comment block itself, keep everything up to the closer.
  const body = sql.slice(sql.indexOf(">>>\n", a) + 4, b);
  // Named parameters become positional placeholders, in a fixed order. Longest
  // name first so a shorter name cannot eat a prefix of a longer one.
  let out = body;
  PARAMS.map((name, i) => [name, i + 1])
    .sort((x, y) => y[0].length - x[0].length)
    .forEach(([name, pos]) => {
      out = out.replace(new RegExp(`\\b${name}\\b`, "g"), `$${pos}::text`);
    });
  for (const name of PARAMS) {
    if (new RegExp(`\\b${name}\\b`).test(out)) throw new Error(`parameter ${name} survived substitution`);
  }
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
  const absent =
    error.code === "PGRST202" ||
    error.code === "42883" ||
    /could not find the function|does not exist/i.test(error.message ?? "");
  if (!absent) {
    throw new Error(`resolve_access_context failed for a reason other than absence: ${error.message}`);
  }
  direct = await directClient();
  if (!direct) {
    console.error(
      "\nNOT EXERCISED — and that is a result, not a pass.\n" +
        "`resolve_access_context` is not in the database, and no direct Postgres client\n" +
        "is reachable, so the new path could not be run at all. Apply\n" +
        "supabase/migrations/0113_access_context.sql, then re-run.\n"
    );
    process.exit(3);
  }
  inlineSql = migrationBody();
  mode = "inline";
}

/** The NEW path's identity, through whichever mode is available. */
async function newIdentity(opts) {
  if (mode === "rpc") return resolveIdentity(db, opts);

  // INLINE. The two things `resolveIdentity` does before the trip are done
  // here by calling the SAME functions it calls — not by restating them.
  await refreshSettings();
  const exempt = serviceCallerExemption(opts);
  if (exempt) return exempt;

  const { rows } = await direct.query(inlineSql, [
    opts.larkOpenId ?? null,
    opts.email ?? null,
    opts.assistantKey ?? null,
    opts.channelKey ?? null,
  ]);
  return resolveIdentityFromContext(Object.values(rows[0])[0], opts);
}

// ---------------------------------------------------------------------------
// reporting
// ---------------------------------------------------------------------------
let failures = 0;
const notes = [];
const say = (s = "") => {
  if (!JSON_OUT) console.log(s);
};
const check = (what, ok, detail = "") => {
  say(`  ${ok ? "pass" : "FAIL"}  ${what}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/**
 * The things a refusal turns on, plus who was matched.
 *
 * FIELD BY FIELD, never `JSON.stringify` on the employee. The first version did
 * exactly that and reported all 252 comparisons as divergent: `to_jsonb(row)`
 * emits columns in table order and the old code built an object literal, so
 * every pair differed only in KEY ORDER. Two identical records failing a
 * comparison is the same defect as a wrong value passing one — the check has
 * to compare what actually decides something.
 */
const EMPLOYEE_FIELDS = ["id", "full_name", "email", "role_key", "is_super_admin"];

function diff(a, b) {
  const out = [];
  if (a.allowed !== b.allowed) out.push(`allowed ${a.allowed} vs ${b.allowed}`);
  if ((a.reason ?? null) !== (b.reason ?? null))
    out.push(`reason ${a.reason ?? "-"} vs ${b.reason ?? "-"}`);
  if (Boolean(a.employee) !== Boolean(b.employee))
    out.push(`employee ${a.employee ? "matched" : "null"} vs ${b.employee ? "matched" : "null"}`);
  else if (a.employee) {
    for (const f of EMPLOYEE_FIELDS) {
      if ((a.employee[f] ?? null) !== (b.employee[f] ?? null))
        out.push(`employee.${f} ${a.employee[f]} vs ${b.employee[f]}`);
    }
    // A field the composite forgot to return would read as undefined on one
    // side and be invisible to the loop above if the old side were undefined
    // too — so assert the shape is complete rather than merely equal.
    for (const f of EMPLOYEE_FIELDS) {
      if (!(f in b.employee)) out.push(`employee.${f} missing from the composite`);
    }
  }
  if (a.isServiceCaller !== b.isServiceCaller)
    out.push(`isServiceCaller ${a.isServiceCaller} vs ${b.isServiceCaller}`);
  const ca = [...a.capabilities].sort().join(",");
  const cb = [...b.capabilities].sort().join(",");
  if (ca !== cb) out.push(`capabilities [${ca}] vs [${cb}]`);
  return out;
}

async function both(opts) {
  // Sequentially, not concurrently: the legacy path makes four trips and the
  // new one makes one, and interleaving them on a shared pool is how a latency
  // reading turns into a queueing reading.
  const oldOne = await resolveIdentityLegacy(db, opts);
  const newOne = await newIdentity(opts);
  return [oldOne, newOne];
}

// ---------------------------------------------------------------------------
await chooseMode();

say(`\naccess context — 16.B.16.4`);
say(`project ${REF} · new path runs in ${mode.toUpperCase()} mode · agent "${AGENT}" · channel "${CHANNEL}"`);
await refreshSettings();
say(
  `BRAIN_ACCESS_MODE here = ${settingOrEnv("BRAIN_ACCESS_MODE") || "(unset → allow_all)"}` +
    ` · the sweep below forces "whitelist", which is what production runs\n`
);

if (mode === "inline") {
  notes.push(
    "INLINE mode: the migration's SQL was proven equivalent, the PostgREST wiring was not. Re-run after applying 0113."
  );
}

// ── 1. the directory, in full ───────────────────────────────────────────────
const { data: people, error: peopleErr } = await db
  .from("employees")
  .select("id, full_name, email, lark_open_id, role_key, is_super_admin, active")
  .order("full_name");
if (peopleErr) throw new Error(`employees: ${peopleErr.message}`);

const active = people.filter((p) => p.active);
const inactive = people.filter((p) => !p.active);
const roleCounts = {};
for (const p of active) roleCounts[p.role_key ?? "(none)"] = (roleCounts[p.role_key ?? "(none)"] ?? 0) + 1;

say(`1. the population being exercised — the denominator for everything below`);
say(`   ${people.length} directory rows: ${active.length} active, ${inactive.length} inactive`);
say(`   roles among the active: ${Object.entries(roleCounts).map(([k, v]) => `${k} ${v}`).join(", ")}`);
say(`   with a lark_open_id: ${active.filter((p) => p.lark_open_id).length} · with an email: ${active.filter((p) => p.email).length}\n`);

// ── 2. equivalence, every row, every identity shape it can be asked by ──────
say(`2. both paths over every directory row, in whitelist mode`);
const divergences = [];
let compared = 0;
let viaOpenId = 0;
let viaEmail = 0;
const reasonCounts = {};

// Whitelist ONLY for this section, and that is exact rather than lazy: the mode
// is read in exactly one branch — the one where nobody was matched — so for a
// row that IS in the directory the two modes cannot differ. The unknown-person
// cases in section 3 are run under BOTH.
await withAccessMode("whitelist", async () => {
  for (const p of people) {
    const shapes = [];
    if (p.lark_open_id) shapes.push(["open_id", { larkOpenId: p.lark_open_id }]);
    if (p.email) shapes.push(["email", { email: p.email }]);
    // Somebody with neither is unreachable by any caller; recorded, not skipped
    // silently, because "0 shapes" reads identically to "passed".
    if (!shapes.length) {
      notes.push(`${p.full_name} has neither lark_open_id nor email — no caller can name them`);
      continue;
    }
    for (const [label, hint] of shapes) {
      const opts = { ...hint, channelKey: CHANNEL, assistantKey: AGENT };
      const [oldOne, newOne] = await both(opts);
      compared++;
      if (label === "open_id") viaOpenId++;
      else viaEmail++;
      const key = `${oldOne.allowed ? "allowed" : oldOne.reason ?? "refused"}`;
      reasonCounts[key] = (reasonCounts[key] ?? 0) + 1;
      const d = diff(oldOne, newOne);
      if (d.length) {
        divergences.push({ who: p.full_name, via: label, diffs: d });
        if (divergences.length <= 10) say(`  FAIL  ${p.full_name} via ${label} — ${d.join("; ")}`);
      }
    }
  }
});
check(
  `${compared} resolutions (${viaOpenId} by open_id, ${viaEmail} by email) agree on person, allowed, reason and capabilities`,
  divergences.length === 0,
  divergences.length ? `${divergences.length} divergent` : ""
);
say(`        outcomes seen: ${Object.entries(reasonCounts).map(([k, v]) => `${k} ${v}`).join(", ")}`);
// A run in which nothing was refused has not exercised the refusal branches,
// and would pass while proving only the happy path. CP8, in a different table.
check(
  "the refusal branches were actually reached (not a vacuous pass)",
  Object.keys(reasonCounts).some((k) => k !== "allowed"),
  Object.keys(reasonCounts).join("/")
);
say("");

// ── 3. the shapes no employee row can produce ───────────────────────────────
say(`3. the cases that are not a directory row`);

const SERVICE = { isServiceCaller: true, channelKey: CHANNEL, assistantKey: AGENT };
const someone = active.find((p) => p.lark_open_id && p.email) ?? active[0];

const edge = [
  [
    "a machine naming nobody is exempt (n8n, the digest, the eval suite)",
    { ...SERVICE },
  ],
  [
    "THE SCAR — a service token NAMING A PERSON is not exempt: the token attests " +
      '"this came from our own infrastructure", not "this is on nobody\'s behalf"',
    { ...SERVICE, larkOpenId: someone?.lark_open_id },
  ],
  [
    "a service token naming a person by email is not exempt either",
    { ...SERVICE, email: someone?.email },
  ],
  [
    "a service token naming an UNKNOWN person is not exempt",
    { ...SERVICE, larkOpenId: "ou_probe_not_a_real_open_id" },
  ],
  ["an unknown open_id", { larkOpenId: "ou_probe_not_a_real_open_id", channelKey: CHANNEL, assistantKey: AGENT }],
  ["an unknown email", { email: "nobody@probe.invalid", channelKey: CHANNEL, assistantKey: AGENT }],
  ["no identity hint at all, and no service token", { channelKey: CHANNEL, assistantKey: AGENT }],
  [
    "an empty-string open_id must not match an empty-string column",
    { larkOpenId: "", email: someone?.email, channelKey: CHANNEL, assistantKey: AGENT },
  ],
  ["an empty-string email", { larkOpenId: someone?.lark_open_id, email: "", channelKey: CHANNEL, assistantKey: AGENT }],
  [
    "an empty-string agent means DO NOT CHECK, as it did before 15.3.3",
    { larkOpenId: someone?.lark_open_id, channelKey: CHANNEL, assistantKey: "" },
  ],
  [
    "no agent named at all — every caller before 15.3.3, and the webhook still",
    { larkOpenId: someone?.lark_open_id, channelKey: CHANNEL },
  ],
  ["no channel named", { larkOpenId: someone?.lark_open_id, assistantKey: AGENT }],
  // "an agent no role reaches" (assistantKey: "no-such-agent") is deliberately
  // NOT in this table any more — 16.B.11 (migration 0129) added a real,
  // INTENDED divergence here: department (level 1) is checked before agent
  // (level 2), so a bogus agent key now fails closed at the department gate
  // instead of the agent gate. Both sides still refuse; only the labelled
  // REASON changes, on purpose. A blind equivalence assertion would call that
  // a regression. See the dedicated check below instead.
  [
    "an email ALIAS resolves the same as the primary",
    { email: null, channelKey: CHANNEL, assistantKey: AGENT }, // filled in below
  ],
];

// The alias case needs a real alias, and there may not be one. Absence is
// reported rather than passed over — an alias-shaped hole is exactly what
// `employee_by_email` exists for.
const { data: aliases } = await db
  .from("employee_emails")
  .select("email, employee_id, is_primary")
  .eq("is_primary", false)
  .limit(1);
if (aliases?.length) {
  edge[edge.length - 1][1] = { email: aliases[0].email, channelKey: CHANNEL, assistantKey: AGENT };
} else {
  edge.pop();
  notes.push("no non-primary employee_emails row exists, so the ALIAS branch was not exercised by a real alias");
}

// "Every capability" is measured against the live registry, not restated as a
// literal. `serviceCallerExemption()` grants `ALL_CAPABILITIES` — a constant in
// `lib/brain/access.ts` — and a hardcoded count here would really be asserting
// that constant against itself: always true, and silent the day someone adds a
// capability to the `capabilities` table (and `ALL_CAPABILITIES`) without also
// touching this file, which is exactly the staleness this probe exists to catch
// everywhere else. Counting the table is how the rest of this probe already
// prefers to measure.
const { count: capabilityCount, error: capabilityCountErr } = await db
  .from("capabilities")
  .select("key", { count: "exact", head: true });
if (capabilityCountErr) throw new Error(`capabilities: ${capabilityCountErr.message}`);

// BOTH modes, because this is where `accessMode()` is actually read. In
// allow_all an unknown person is ALLOWED with everything, in whitelist they are
// refused as `unknown_person`, and a probe that only ever saw one of those
// would pass while never touching the branch the feature exists for.
for (const accessMode of ["whitelist", "allow_all"]) {
  say(`   under BRAIN_ACCESS_MODE=${accessMode}`);
  await withAccessMode(accessMode, async () => {
    for (const [what, opts] of edge) {
      const [oldOne, newOne] = await both(opts);
      const d = diff(oldOne, newOne);
      check(
        `${what}  →  ${newOne.allowed ? "allowed" : `refused: ${newOne.reason}`}`,
        d.length === 0,
        d.join("; ")
      );
    }
    // 16.B.11. The case pulled out of the table above: a bogus agent key.
    // OLD code only ever checked level 2, so it refused with agent_not_permitted
    // — still correct, and still asserted, so a regression in the LEGACY path
    // would still be caught. NEW code checks level 1 FIRST (the documented
    // "① department ② agent" order) and a nonexistent agent has no department
    // to grant reach to, so it now fails closed one check earlier, with
    // department_not_permitted. Both must still refuse — that is the invariant
    // that actually matters — the reason string is allowed, and expected, to
    // differ.
    const [oldBogus, newBogus] = await both({
      larkOpenId: someone?.lark_open_id,
      channelKey: CHANNEL,
      assistantKey: "no-such-agent",
    });
    check(
      "an agent no role reaches: OLD path still says agent_not_permitted (level 2 only, unaffected by 0129)",
      oldBogus.allowed === false && oldBogus.reason === "agent_not_permitted",
      `allowed=${oldBogus.allowed} reason=${oldBogus.reason ?? "-"}`
    );
    check(
      "an agent no role reaches: NEW path refuses at level 1 instead — department_not_permitted, not a silent allow",
      newBogus.allowed === false && newBogus.reason === "department_not_permitted",
      `allowed=${newBogus.allowed} reason=${newBogus.reason ?? "-"}`
    );

    // The scar, asserted rather than merely observed: whatever the whitelist
    // says about that person, a NAMED person must not come back as a service
    // caller. This is the check that would have failed before the fix.
    const [, viaToken] = await both({ ...SERVICE, larkOpenId: someone?.lark_open_id });
    check(
      "…and the exempt flag itself is false for a token that named somebody",
      viaToken.isServiceCaller === false && viaToken.employee?.id === someone?.id,
      `isServiceCaller=${viaToken.isServiceCaller} employee=${viaToken.employee?.full_name ?? "-"}`
    );
    const [, machine] = await both({ ...SERVICE });
    check(
      "…and a machine naming nobody still holds every capability",
      // Measured against the live `capabilities` table, not restated as a
      // literal — a literal here would really be asserting ALL_CAPABILITIES
      // against itself (serviceCallerExemption() grants exactly that constant),
      // so it would stay silently true forever, including the day 16.B.11
      // (migration 0129) added `department.maintenance` and the count moved
      // 7 → 8. This was that literal, caught the same way: a hardcoded total
      // stops tracking the registry the moment it grows.
      machine.isServiceCaller === true && machine.allowed && machine.capabilities.size === capabilityCount,
      `${machine.capabilities.size} capabilities, registry holds ${capabilityCount}`
    );
  });
}

// THE ORDERING, WHICH IS THE ONE THING A COMPOSITE COULD MOST EASILY BREAK.
//
// 15.3.3 put `agent_not_permitted` after the resolver-error branch and before
// the empty-capabilities branch, deliberately: a suspended person's role
// reaches no agent, so the wrong order tells them "your role does not reach
// this agent" and somebody spends an afternoon looking for a suspension nobody
// set. Both facts now arrive in the SAME payload, so the order is entirely a
// property of the code that reads it — which is exactly why it is asserted
// here rather than assumed to have survived.
{
  const suspended = active.find((p) => p.role_key === "suspended");
  if (!suspended) {
    notes.push("no employee holds the `suspended` role, so the reason ORDERING was not exercised");
    check("the refusal ordering was exercised", false, "no suspended employee to test with");
  } else {
    const opts = {
      larkOpenId: suspended.lark_open_id,
      email: suspended.lark_open_id ? undefined : suspended.email,
      channelKey: CHANNEL,
      assistantKey: AGENT,
    };
    const [oldOne, newOne] = await both(opts);
    check(
      `a suspended person is told SUSPENDED, not "your role does not reach this agent" (${suspended.full_name})`,
      newOne.reason === "suspended" && oldOne.reason === "suspended",
      `old=${oldOne.reason} new=${newOne.reason}`
    );
    const [oldUnreach, newUnreach] = await both({ ...opts, assistantKey: "no-such-agent" });
    check(
      "…and still SUSPENDED when the agent they named does not exist either",
      newUnreach.reason === "suspended" && oldUnreach.reason === "suspended",
      `old=${oldUnreach.reason} new=${newUnreach.reason}`
    );
  }
}
say("");

// ── 4. the tool list, which was the fourth trip ─────────────────────────────
say(`4. allowedToolNames — the precomputed set against the query it replaces`);
let toolChecked = 0;
let toolDivergent = 0;
for (const p of active) {
  if (!p.lark_open_id && !p.email) continue;
  const opts = {
    ...(p.lark_open_id ? { larkOpenId: p.lark_open_id } : { email: p.email }),
    channelKey: CHANNEL,
    assistantKey: AGENT,
  };
  const identity = await newIdentity(opts);
  const fromTrip = await allowedToolNames(db, AGENT, { ...identity, tools: undefined });
  const fromContext = await allowedToolNames(db, AGENT, identity);
  toolChecked++;
  const a = [...fromTrip].sort().join(",");
  const b = [...fromContext].sort().join(",");
  if (a !== b) {
    toolDivergent++;
    say(`  FAIL  ${p.full_name} — tools [${a}] vs [${b}]`);
  }
}
check(`${toolChecked} people get an identical tool list without the extra trip`, toolDivergent === 0);
{
  // A tool list resolved for one agent must never be handed to another.
  const identity = await newIdentity({
    larkOpenId: someone?.lark_open_id,
    channelKey: CHANNEL,
    assistantKey: AGENT,
  });
  const other = await allowedToolNames(db, "some-other-agent", identity);
  const { data: otherRows } = await db
    .from("assistant_tools")
    .select("tool_name")
    .eq("assistant_key", "some-other-agent");
  check(
    "the cached list is keyed on the AGENT, so another agent re-queries",
    other.size === (otherRows?.length ?? 0) && other.size === 0,
    `${other.size} tools`
  );
}
say("");

// ── 5. trips and time, stated in trips first ───────────────────────────────
say(`5. what it costs — trips first, because the millisecond figure moves 10x on where the function runs`);

const LEGS = [
  ["baseline: an empty round trip", () => db.from("capabilities").select("key").limit(1)],
  [
    "employees by lark_open_id",
    () =>
      db.from("employees").select("id, full_name, email, role_key, is_super_admin, active")
        .eq("lark_open_id", someone.lark_open_id).maybeSingle(),
  ],
  ["employee_by_email", () => db.rpc("employee_by_email", { p_email: someone.email })],
  [
    "employee_capabilities",
    () => db.rpc("employee_capabilities", { p_employee_id: someone.id, p_channel_key: CHANNEL }),
  ],
  [
    "employee_reaches_assistant",
    () => db.rpc("employee_reaches_assistant", { p_employee_id: someone.id, p_assistant_key: AGENT }),
  ],
  [
    "assistant_tools ⋈ permissions",
    () => db.from("assistant_tools").select("tool_name, enabled, permissions(capability_key)").eq("assistant_key", AGENT),
  ],
];
if (mode === "rpc") {
  LEGS.push([
    "resolve_access_context (all five)",
    () =>
      db.rpc("resolve_access_context", {
        p_lark_open_id: someone.lark_open_id,
        p_email: null,
        p_assistant_key: AGENT,
        p_channel_key: CHANNEL,
      }),
  ]);
}

const REPS = 9;
for (const [label, run] of LEGS) {
  await run(); // warm
  const ms = [];
  for (let i = 0; i < REPS; i++) {
    const t = Date.now();
    await run();
    ms.push(Date.now() - t);
  }
  say(`   ${String(Math.round(median(ms))).padStart(4)}ms  ${label}`);
}

if (mode === "inline") {
  // 16.B.16.3's method: the WORK, measured against an empty query on the same
  // warm connection, so the network is subtracted rather than measured twice.
  const empty = [];
  const full = [];
  for (let i = 0; i < REPS; i++) {
    let t = Date.now();
    await direct.query("select 1");
    empty.push(Date.now() - t);
    t = Date.now();
    await direct.query(inlineSql, [someone.lark_open_id, null, AGENT, CHANNEL]);
    full.push(Date.now() - t);
  }
  say(
    `   ${String(Math.round(median(full) - median(empty))).padStart(4)}ms  resolve_access_context, WORK ONLY ` +
      `(direct SQL, empty query subtracted — 16.B.16.3's method)`
  );
}

// The wall clock, both paths, same machine, sequential.
const wall = { legacy: [], composite: [] };
for (let i = 0; i < REPS; i++) {
  const opts = { larkOpenId: someone.lark_open_id, channelKey: CHANNEL, assistantKey: AGENT };
  let t = Date.now();
  await resolveIdentityLegacy(db, opts);
  wall.legacy.push(Date.now() - t);
  t = Date.now();
  await newIdentity(opts);
  wall.composite.push(Date.now() - t);
}

// Counted, not asserted. `refreshSettings` is warmed first so its own read is
// not charged to permission resolution: it is cached for 30s and shared by
// every reader, which makes it an amortised trip rather than a per-question one.
await refreshSettings(true);
const larkOpts = { larkOpenId: someone.lark_open_id, channelKey: CHANNEL, assistantKey: AGENT };
const emailOpts = { email: someone.email, channelKey: CHANNEL, assistantKey: AGENT };

const legacyLark = await countTrips(() => resolveIdentityLegacy(db, larkOpts));
const legacyEmail = await countTrips(() => resolveIdentityLegacy(db, emailOpts));
const legacyTools = await countTrips(() =>
  allowedToolNames(db, AGENT, { ...legacyLark.value, tools: undefined })
);
const compositeLark = await countTrips(() => newIdentity(larkOpts));
const compositeEmail = await countTrips(() => newIdentity(emailOpts));
const compositeTools = await countTrips(() => allowedToolNames(db, AGENT, compositeLark.value));

const trip = (r) => r.postgrest + r.direct;
const TRIPS_BEFORE = {
  openId: trip(legacyLark) + trip(legacyTools),
  email: trip(legacyEmail) + trip(legacyTools),
};
const TRIPS_AFTER = {
  openId: trip(compositeLark) + trip(compositeTools),
  email: trip(compositeEmail) + trip(compositeTools),
};

say("");
say(`   TRIPS, COUNTED by instrumenting the client — resolving one asker for one agent on one channel:`);
say(`     before   open_id ${TRIPS_BEFORE.openId}  ·  email ${TRIPS_BEFORE.email}   (identity ${trip(legacyLark)}/${trip(legacyEmail)} + allowedToolNames ${trip(legacyTools)})`);
say(`     after    open_id ${TRIPS_AFTER.openId}  ·  email ${TRIPS_AFTER.email}   (identity ${trip(compositeLark)} + allowedToolNames ${trip(compositeTools)})`);
say(`     resolveChannel is a further 1 before either, unchanged — it produces the channel key this takes as an argument`);
check(
  "the composite really is one trip, and the tool list really is none",
  TRIPS_AFTER.openId === 1 && TRIPS_AFTER.email === 1 && trip(compositeTools) === 0,
  `identity ${trip(compositeLark)}, tools ${trip(compositeTools)}`
);
say("");
say(`   local wall clock, this machine, median of ${REPS}: legacy ${median(wall.legacy)}ms · composite ${median(wall.composite)}ms`);
say(`   local numbers do not transfer — 16.B.16.6 found the functions run in iad1 and the database in Singapore.`);

// The production figure, WITH ITS DENOMINATOR. 16.A.9's whole subject is that
// a percentage without the thing it is a percentage of is the defect, so the
// answer population is paginated in full — `.select()` caps at 1000 rows
// silently — and both the sample size and what was excluded are printed.
const convos = await selectAll(db, "ai_conversations", "latency_ms, source");
const timed = convos.filter((c) => c.latency_ms != null);
const human = timed.filter((c) => c.source === "human").map((c) => c.latency_ms);
const all = timed.map((c) => c.latency_ms);
const medianAll = median(all);
const medianHuman = human.length ? median(human) : null;

const before = TRIPS_BEFORE.openId * PROD_TRIP_MS;
const after = TRIPS_AFTER.openId * PROD_TRIP_MS;
say("");
say(`   the denominator: ${convos.length} rows in ai_conversations, ${all.length} carrying a latency, ${human.length} of those from a human`);
say(`   in production, at ${PROD_TRIP_MS}ms per round trip (16.B.16):`);
say(`     before  ${before}ms  = ${((before / medianAll) * 100).toFixed(2)}% of a ${(medianAll / 1000).toFixed(1)}s median answer (n=${all.length})`);
say(`     after   ${after}ms  = ${((after / medianAll) * 100).toFixed(2)}%`);
say(`     saved   ${before - after}ms = ${(((before - after) / medianAll) * 100).toFixed(2)} percentage points`);
if (medianHuman) {
  say(
    `     against a HUMAN question's ${(medianHuman / 1000).toFixed(1)}s median (n=${human.length}): ` +
      `${((before / medianHuman) * 100).toFixed(2)}% → ${((after / medianHuman) * 100).toFixed(2)}%`
  );
}
// 500/900 held unchanged as of wave 18 (2026-08-25) despite 16.B.16.6 finding
// ~260ms/trip is an iad1-vs-sin1 region tax, not permission-layer cost. The
// region fix is prepared but NOT deployed — 16.B.16.6.1 reserves that decision
// for Rupash (data residency, not latency) — so PROD_TRIP_MS above is still the
// honest number for what is actually running. Re-measure and reconsider only
// after that decision lands and a real post-fix sample exists; see
// docs/ROADMAP.md 16.B.16.5 for the arithmetic on why p50 and the hard-fail
// ceiling should NOT move by the same amount even then.
say(`   16.B.16.5's budget is one trip, 500ms p50, 900ms hard fail: ${after <= 500 ? "MET" : "NOT MET"} at ${after}ms.`);

// ---------------------------------------------------------------------------
say("");
for (const n of notes) say(`   note: ${n}`);
if (mode === "inline") {
  say(`\n   INLINE mode proves the SQL. Apply 0113 and re-run to prove the PostgREST wiring too.`);
}
say(`\n${failures ? `${failures} FAILED` : "all checks passed"}\n`);

if (JSON_OUT) {
  console.log(
    JSON.stringify(
      {
        mode,
        directoryRows: people.length,
        active: active.length,
        comparisons: compared,
        divergences,
        outcomes: reasonCounts,
        toolListsCompared: toolChecked,
        toolListDivergences: toolDivergent,
        tripsBefore: TRIPS_BEFORE,
        tripsAfter: TRIPS_AFTER,
        prodTripMs: PROD_TRIP_MS,
        medianAnswerMs: medianAll,
        medianHumanAnswerMs: medianHuman,
        answersSampled: all.length,
        failures,
        notes,
      },
      null,
      2
    )
  );
}

if (direct) await direct.end();
process.exit(failures ? 1 : 0);
