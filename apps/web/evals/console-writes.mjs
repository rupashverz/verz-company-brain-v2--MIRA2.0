/**
 * Every console write the routes attempt is actually PERMITTED to write.
 *
 *   node evals/console-writes.mjs
 *
 * ── THIS EXISTS BECAUSE I SHIPPED A BUTTON THAT COULD NOT WRITE ────────────
 *
 * 16.F.59 added Pause/Resume for a channel, built on `admin_audited_write`
 * like every other console write. It was committed and deployed with `npm run
 * build` green, `eval:admin-auth` 95/95, CI green on both Node versions and a
 * successful deploy. The first real press would have returned:
 *
 *   admin_audited_write: status is not a writable field on channels
 *
 * and then, once that was fixed:
 *
 *   admin_audited_write: key is not an allowed key column on channels
 *
 * **Two separate guards, two separate errors, and every existing check was
 * blind to both** — because they all test that the route REFUSES the wrong
 * caller. None tested that it accepts the right one. A control that refuses
 * everybody is indistinguishable from a working one until somebody tries it,
 * which is the same lesson the Lark mention gate cost this project.
 *
 * ── WHAT IT CHECKS, AND WHY STATICALLY ─────────────────────────────────────
 *
 * Calling every console action for real would need an admin session, a browser
 * and a willingness to mutate production. Instead this reads the routes,
 * extracts each `admin_audited_write` call's table, its SET columns and its
 * WHERE columns, and asserts the database's two allowlists permit them —
 * `admin_writable_fields` for what may be set, `admin_writable_keys` for what
 * may be matched on. Those are the exact two checks the RPC performs, so
 * agreeing with them is agreeing with production.
 *
 * ── IT REPORTS WHAT IT COULD NOT PARSE, RATHER THAN PASSING ────────────────
 *
 * A call whose `p_set` is built from a variable cannot be read statically. The
 * temptation is to skip it quietly, which would make this suite's green mean
 * "nothing detectable is wrong" while reading as "everything is checked" — the
 * vacuous pass this repository calls CP8. Unparseable calls are counted and
 * printed, so the number of things NOT covered is visible beside the number
 * that are.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let pass = 0;
let fail = 0;
const ok = (name, cond, detail = "") => {
  if (cond) {
    pass++;
    console.log(`  PASS  ${name}${detail ? `  — ${detail}` : ""}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}${detail ? `  — ${detail}` : ""}`);
  }
};

const here = path.dirname(fileURLToPath(import.meta.url));
try {
  for (const line of fs.readFileSync(path.resolve(here, "..", ".env.local"), "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
} catch {
  /* CI has no .env.local */
}

console.log("CONSOLE WRITES ARE PERMITTED — 16.F.60");
console.log("═".repeat(78));

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (process.env.GATE_OFFLINE === "1" || !URL_ || !KEY) {
  console.log("  SKIPPED — GATE_OFFLINE or no Supabase credentials.");
} else {
  const H = { apikey: KEY, authorization: `Bearer ${KEY}` };
  const get = async (p) => {
    const r = await fetch(`${URL_}/rest/v1/${p}`, { headers: H });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  };

  const fields = new Set((await get("admin_writable_fields?select=table_name,column_name")).map((r) => `${r.table_name}.${r.column_name}`));
  const keys = new Set((await get("admin_writable_keys?select=table_name,column_name")).map((r) => `${r.table_name}.${r.column_name}`));

  // CP8 FIRST: if either list came back empty the checks below all pass
  // vacuously, and the suite would be green about nothing.
  ok("the two allowlists are readable and populated", fields.size > 10 && keys.size > 10, `${fields.size} fields, ${keys.size} key columns`);

  // ── walk the admin routes ────────────────────────────────────────────────
  const apiDir = path.resolve(here, "..", "app", "api", "admin");
  const routeFiles = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name === "route.ts") routeFiles.push(p);
    }
  };
  walk(apiDir);

  /**
   * Literal keys of a `{ a: …, b: … }` object, ignoring nested objects.
   *
   * ── DEPTH 1, NOT 0, AND THE FIRST VERSION HAD IT BACKWARDS ──────────────
   *
   * The keys of `{ status: next }` sit INSIDE the braces, at depth 1. The
   * first version collected at depth 0 and therefore returned nothing, for
   * every call, in every file — so the check below passed while examining
   * nothing at all.
   *
   * It was caught by revoking a permission and expecting the suite to go red.
   * Only the named assertion failed; the walk stayed green, which is what
   * exposed it. **A vacuous pass inside the eval written to prevent vacuous
   * passes** — and it would have read as 23 calls verified for as long as
   * nobody tried to make it fail.
   *
   * The shape is worth naming because it is not rare: a check that finds
   * nothing looks exactly like a check that finds nothing wrong.
   */
  const literalKeys = (obj) => {
    const out = [];
    let depth = 0;
    for (const part of obj.split(/([{}])/)) {
      if (part === "{") {
        depth++;
      } else if (part === "}") {
        depth--;
      } else if (depth === 1) {
        // Nested objects raise the depth, so their keys are skipped: a key
        // inside `metadata: { … }` is not a column on this table.
        for (const m of part.matchAll(/(?:^|,)\s*([A-Za-z_][A-Za-z0-9_]*)\s*[:,}]/g)) out.push(m[1]);
      }
    }
    return out;
  };

  let checked = 0;
  let unparseable = 0;
  const problems = [];

  for (const file of routeFiles) {
    const src = fs.readFileSync(file, "utf8");
    const rel = path.relative(path.resolve(here, ".."), file);
    // Each admin_audited_write call, up to its closing `})`.
    for (const call of src.matchAll(/admin_audited_write"?,\s*\{([\s\S]*?)\n\s*\}\)/g)) {
      const body = call[1];
      const table = body.match(/p_table:\s*"([a-z_]+)"/)?.[1];
      if (!table) {
        unparseable++;
        continue;
      }
      const setBlock = body.match(/p_set:\s*(\{[\s\S]*?\n?\s*\})/)?.[1];
      const whereBlock = body.match(/p_where:\s*(\{[^}]*\})/)?.[1];
      const pAction = body.match(/p_action:\s*"([a-z]+)"/)?.[1];

      if (!setBlock || !whereBlock) {
        unparseable++;
        continue;
      }
      checked++;
      /**
       * THE FIELD ALLOWLIST GOVERNS UPDATES, NOT INSERTS — and the first
       * version of this check did not know that, so it reported three real
       * columns in `people/route.ts` as violations. They are an INSERT: the
       * columns are the new row's own definition, not fields being set on an
       * existing one.
       *
       * That distinction is the entire reason `admin_models_create` and the
       * other dedicated create functions exist (0154): a column that must be
       * settable at creation must NOT thereby become settable on a row that
       * already exists, or a row's identity could be rewritten onto another's.
       *
       * A checker that cannot tell an insert from an update would push
       * somebody toward allowlisting `employees.full_name` to silence it, and
       * that is the opposite of what 0076 built.
       */
      if (pAction === "update") {
        for (const col of literalKeys(setBlock)) {
          if (!fields.has(`${table}.${col}`)) problems.push(`${rel}: updates ${table}.${col}, which is NOT in admin_writable_fields`);
        }
      }
      for (const col of literalKeys(whereBlock)) {
        if (!keys.has(`${table}.${col}`)) problems.push(`${rel}: matches on ${table}.${col}, which is NOT in admin_writable_keys`);
      }
    }
  }

  ok(
    "every statically-readable console write names a permitted column",
    problems.length === 0,
    problems.length ? problems.slice(0, 4).join(" · ") : `${checked} call(s) across ${routeFiles.length} route file(s)`
  );

  // Counted and printed rather than skipped, so the green above is honest
  // about its own coverage.
  console.log(
    `  NOTE  ${unparseable} call(s) could not be read statically (p_set or p_where built from a variable) — not checked, not counted as passing.`
  );

  // The specific pair that started this, asserted by name so a future
  // migration cannot quietly revoke it and leave the button broken again.
  ok("channels.status is settable", fields.has("channels.status"));
  ok("channels.key is matchable", keys.has("channels.key"));
  // And the one that must never become settable — 0154's argument, which
  // applies to every table's own identity column.
  ok(
    "assistants.key is NOT settable",
    !fields.has("assistants.key"),
    "a writable identity column would let one row be renamed onto another"
  );

  // 0197's three, asserted by name for the same reason as the pair above: the
  // route reads correct, and the only thing that decides whether the button
  // works is whether these rows are present.
  ok(
    "assistant_tools.permission_key is settable",
    fields.has("assistant_tools.permission_key"),
    "2.4.2.3 — without it the remap dropdown is a control that cannot write"
  );
  ok(
    "assistant_sources is addressable by BOTH halves of its key",
    keys.has("assistant_sources.assistant_key") && keys.has("assistant_sources.connection_key"),
    "half a composite key would unlink one connection from every assistant, and admin_audited_write only refuses an EMPTY where"
  );
  ok(
    "assistant_sources can be inserted",
    fields.has("assistant_sources.assistant_key") && fields.has("assistant_sources.connection_key"),
    "2.4.5.4 — linking is an INSERT of the whole row; the table is nothing but its key"
  );
}

console.log("");
console.log("═".repeat(78));
console.log(`  ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
