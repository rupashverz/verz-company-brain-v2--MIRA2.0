#!/usr/bin/env node
/**
 * 16.B.12 — the agent → data gate, asserted in both directions.
 *
 *   npm run eval:sources
 *   npm run eval:sources -- --prove-failure   # seed a real defect; must exit 1
 *
 * ── WHAT THIS IS FOR ────────────────────────────────────────────────────────
 *
 * `assistant_sources` bounds which connections an agent's tools may reach
 * (migration 0117). The bound is only as good as the declarations underneath
 * it, and there are two ways for those to rot, both silent:
 *
 *   a tool with no `tool_sources` row     → REFUSED, so unreachable. Nobody
 *                                           gets an error; the tool simply is
 *                                           not offered to the model, which is
 *                                           indistinguishable from the model
 *                                           choosing not to use it.
 *   a `tool_sources` row with no tool     → a bound over something that does
 *                                           not exist. Survives a rename and
 *                                           points at nothing.
 *
 * That is the same pair `check-tool-reachability.mjs` asserts about
 * `assistant_tools`, and it exists because `website_360` was built, dispatched,
 * documented, drawn in the architecture — and had no `assistant_tools` row, so
 * nobody could reach it and nothing failed.
 *
 * ── IT READS THE SOURCE FILES, NOT THE DATABASE ─────────────────────────────
 *
 * The declarations are the thing under test, and both of them are in the tree:
 * the tool list in `lib/brain/tools.ts` and every `insert into tool_sources`
 * block across `supabase/migrations/`. So the static half runs with no
 * credentials and no database, which is what lets it sit in `npm run gate`
 * beside the other assertions CI runs on a build that has none.
 *
 * CORRECTED 16.F.20 (2026-08-26) — `parseToolSources()` used to read ONLY
 * `0117_agent_sources.sql`, the migration that happened to be the first (and,
 * until this item, the only) one to insert into `tool_sources`. Every real
 * tool this app had ever gained after 0117 arrived through 0152 granting an
 * EXISTING tool to a new agent, never a genuinely new tool — so the gap
 * stayed latent for four waves. `client_tickets` (16.F.20) was the first new
 * tool since 0117, and this file failed it outright: "client_tickets has no
 * tool_sources row" against a database where it plainly does, because the
 * row lives in 0158, not 0117. `parseConnectionKeys()` a few lines down
 * already scans the whole migrations directory — this brings the tool_sources
 * parser in line with the pattern sitting right next to it, rather than
 * leaving two functions in one file disagreeing about how many migrations
 * matter.
 *
 * Reading `tools.ts` as TEXT rather than importing it is deliberate and is the
 * house pattern: it pulls in the whole Supabase client stack and uses `@/`
 * path aliases, so raw Node cannot load it at all.
 *
 * ── AND A LIVE HALF, WHEN THERE ARE CREDENTIALS ─────────────────────────────
 *
 * The static half cannot see the one failure that would matter most after the
 * migration lands: somebody edits `assistant_sources` and a tool quietly stops
 * being offered to 126 people. So when the database is reachable AND 0117 has
 * been applied, every agent's enabled tools are compared against what
 * `assistant_permitted_tools()` actually returns. Without credentials, or
 * before the migration is applied, that section prints NOT EXERCISED — never a
 * pass. A check that did not run is not a check that succeeded.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "..");
const REPO = path.resolve(WEB, "..", "..");
const TOOLS_TS = path.join(WEB, "lib", "brain", "tools.ts");
const MIGRATIONS = path.join(REPO, "supabase", "migrations");

/**
 * Seed a real defect into the real declarations and let it flow through the
 * real counters, so what is demonstrated is that this FILE exits 1 — not
 * merely that a helper returns a string. Section 2 below proves the checker
 * notices; this proves the noticing is wired to the exit code.
 */
const PROVE_FAILURE = process.argv.includes("--prove-failure");

// ---------------------------------------------------------------------------
// Parsing. Every parser asserts it found SOMETHING: a regex that has drifted
// returns an empty list, and an empty list satisfies every "for each" check
// below vacuously. That is CP8 — an empty row cannot corroborate — and it is
// the most likely way this file rots into a permanent green.
// ---------------------------------------------------------------------------
function parseToolNames() {
  const src = fs.readFileSync(TOOLS_TS, "utf8");
  return [...src.matchAll(/^\s*name:\s*"([a-z_0-9]+)",/gm)].map((m) => m[1]);
}

/**
 * Every `insert into tool_sources ... values ('a','b'), ...` block across the
 * whole migrations directory — 0117 seeded the table, but it is not the only
 * migration allowed to add to it (16.F.20's 0158 is the second). Same
 * directory-scan shape as `parseConnectionKeys()` below, on purpose: two
 * parsers in one file reading a different number of migrations is exactly
 * the drift this file exists to catch in OTHER code, so it must not have it
 * itself.
 */
function parseToolSources() {
  const rows = [];
  for (const f of fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    const sql = fs.readFileSync(path.join(MIGRATIONS, f), "utf8");
    let at = sql.indexOf("insert into tool_sources");
    while (at >= 0) {
      const block = sql.slice(at, sql.indexOf(";", at));
      for (const m of block.matchAll(/\(\s*'([a-z_0-9]+)'\s*,\s*'([a-z_0-9]+)'\s*\)/g)) {
        rows.push({ tool: m[1], connection: m[2] });
      }
      at = sql.indexOf("insert into tool_sources", at + 1);
    }
  }
  return rows;
}

/** Every connection key any migration seeds, across the whole directory. */
function parseConnectionKeys() {
  const keys = new Set();
  for (const f of fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    const sql = fs.readFileSync(path.join(MIGRATIONS, f), "utf8");
    let at = sql.indexOf("insert into connections");
    while (at >= 0) {
      const block = sql.slice(at, sql.indexOf(";", at));
      // `values ('key', 'name', ...)` — the first literal in each tuple.
      for (const m of block.matchAll(/\(\s*'([a-z_0-9]+)'\s*,/g)) keys.add(m[1]);
      at = sql.indexOf("insert into connections", at + 1);
    }
  }
  return [...keys];
}

// ---------------------------------------------------------------------------
// The checks, as a pure function of the parsed declarations — so `--self-test`
// can hand them a broken world and assert they notice.
// ---------------------------------------------------------------------------
function checkDeclarations({ tools, toolSources, connections }) {
  const problems = [];
  const declared = new Set(toolSources.map((r) => r.tool));

  if (tools.length === 0)
    problems.push("parsed 0 tool names from lib/brain/tools.ts — the pattern has drifted");
  if (toolSources.length === 0)
    problems.push("parsed 0 tool_sources rows from any migration — the pattern has drifted");
  if (connections.length === 0)
    problems.push("parsed 0 connection keys from the migrations — the pattern has drifted");

  // A tool with no row is refused, which means unreachable, which means the
  // website_360 failure again — built, dispatched, documented, and offered to
  // nobody, with nothing failing to say so.
  for (const t of tools) {
    if (!declared.has(t)) problems.push(`${t} has no tool_sources row — it would be refused to everyone`);
  }
  // A row with no tool bounds something that does not exist.
  for (const t of declared) {
    if (!tools.includes(t)) problems.push(`tool_sources names "${t}", which is not a tool in tools.ts`);
  }
  // A row naming a connection that was never seeded is an FK violation waiting
  // for the migration to run, and reads as a bound until it does.
  for (const r of toolSources) {
    if (!connections.includes(r.connection))
      problems.push(`${r.tool} → "${r.connection}" is not a connection any migration creates`);
  }
  return problems;
}

// ---------------------------------------------------------------------------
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

const world = {
  tools: parseToolNames(),
  toolSources: parseToolSources(),
  connections: parseConnectionKeys(),
};

if (PROVE_FAILURE) {
  // The most likely real defect: a tool is added and nobody declares what it
  // reads. Under 0117 that tool is refused to everyone, silently.
  world.tools = [...world.tools, "recurring_issues"];
  console.log("\n--prove-failure: pretending tools.ts declares recurring_issues with no tool_sources row");
}

console.log(`\nagent → data declarations (16.B.12)`);
console.log(
  `  ${world.tools.length} tools · ${world.toolSources.length} tool_sources rows · ` +
    `${world.connections.length} connections\n`
);

// ── 1. the declarations agree, in both directions ──────────────────────────
{
  const problems = checkDeclarations(world);
  for (const p of problems) console.log(`  FAIL  ${p}`);
  failures += problems.length;
  if (!problems.length)
    check("every tool declares its sources and every declaration names a real tool", true);
}

// ── 2. this file can FAIL — proved by seeding the defect ───────────────────
//
// A gate nobody has ever seen fail is indistinguishable from a gate that
// cannot. Three defects, each the shape that would really happen: a tool added
// without a declaration, a declaration left behind by a rename, a connection
// that was never created.
{
  const seeded = [
    [
      "a tool added without a tool_sources row",
      { ...world, tools: [...world.tools, "recurring_issues"] },
      /recurring_issues has no tool_sources row/,
    ],
    [
      "a tool_sources row left behind by a rename",
      { ...world, toolSources: [...world.toolSources, { tool: "client_36o", connection: "laravel" }] },
      /not a tool in tools\.ts/,
    ],
    [
      "a source that no migration creates",
      { ...world, toolSources: [...world.toolSources, { tool: world.tools[0], connection: "qdrant" }] },
      /not a connection any migration creates/,
    ],
    [
      "the tools.ts pattern drifting to zero matches",
      { ...world, tools: [] },
      /parsed 0 tool names/,
    ],
  ];
  console.log("");
  for (const [what, broken, expect] of seeded) {
    const caught = checkDeclarations(broken).some((p) => expect.test(p));
    check(`seeded defect is caught: ${what}`, caught);
  }
}

// ── 3. the live half ───────────────────────────────────────────────────────
console.log("");
{
  const envPath = path.join(WEB, ".env.local");
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
      if (!line.includes("=") || line.startsWith("#")) continue;
      const k = line.slice(0, line.indexOf("=")).trim();
      if (!process.env[k]) process.env[k] = line.slice(line.indexOf("=") + 1).trim();
    }
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    unexercised(
      "every agent's enabled tools survive its source list",
      "no database credentials — the static half above ran and stopped"
    );
  } else if (new URL(url).hostname.split(".")[0] !== "jevlmkmfchxuwpuehmgy") {
    console.error("REFUSING: not the v2 project");
    process.exit(2);
  } else {
    const { createClient } = await import("@supabase/supabase-js");
    const db = createClient(url, key, { auth: { persistSession: false } });

    const { data: agents, error: agentsErr } = await db.from("assistants").select("key");
    if (agentsErr) throw new Error(`assistants: ${agentsErr.message}`);

    let applied = true;
    for (const a of agents ?? []) {
      const { data: enabled, error: e1 } = await db
        .from("assistant_tools")
        .select("tool_name")
        .eq("assistant_key", a.key)
        .eq("enabled", true);
      if (e1) throw new Error(`assistant_tools: ${e1.message}`);

      const { data: offered, error: e2 } = await db.rpc("assistant_permitted_tools", {
        p_assistant_key: a.key,
      });
      if (e2) {
        const absent =
          e2.code === "PGRST202" ||
          e2.code === "42883" ||
          /could not find the function|does not exist/i.test(e2.message ?? "");
        if (!absent) throw new Error(`assistant_permitted_tools: ${e2.message}`);
        applied = false;
        break;
      }
      const got = new Set((offered ?? []).map((r) => r.tool_name));
      const lost = (enabled ?? []).map((r) => r.tool_name).filter((t) => !got.has(t));
      check(
        `${a.key}: every enabled tool is still bounded by a source it holds`,
        lost.length === 0,
        lost.length ? `withdrawn: ${lost.join(", ")}` : `${got.size}/${enabled.length}`
      );
    }
    if (!applied) {
      unexercised(
        "every agent's enabled tools survive its source list",
        "assistant_permitted_tools is not in the database — 0117 has not been applied yet"
      );
    }
  }
}

console.log(
  `\n${failures ? `${failures} FAILED` : "all checks passed"}` +
    `${notExercised ? ` · ${notExercised} NOT EXERCISED` : ""}` +
    `${PROVE_FAILURE ? " · --prove-failure: exiting 1 is the expected result" : ""}\n`
);
process.exit(failures ? 1 : 0);
