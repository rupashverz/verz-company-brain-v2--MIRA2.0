/**
 * Which database functions can the BROWSER KEY call? — roadmap 16.B.16.7.
 *
 * ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
 *
 * Supabase ships `ALTER DEFAULT PRIVILEGES` granting EXECUTE on every new
 * function in `public` to `anon`, `authenticated` and `service_role` BY NAME.
 * So `revoke all on function … from public` — which several migrations here
 * carry, including 0108, written the same day this was found — leaves three
 * named grants standing. **PUBLIC and "the roles Supabase names individually"
 * are not the same set**, and the statement that reads like a lockdown is not
 * one.
 *
 * On 2026-08-24 that left `employee_reaches_assistant` callable with the anon
 * key that ships in the browser bundle: `security definer`, so RLS does not
 * apply inside it, and a real employee id came back `true` — a working oracle
 * over `role_assistants`. 0116 closed it. This check is what stops the next one
 * lasting as long, because the default applies to every function shipped next
 * and nothing in a migration diff looks like a permission change.
 *
 * ── HOW IT DECIDES, AND WHY IT NEEDS THE REAL ARGUMENT NAMES ───────────────
 *
 * PostgREST answers a denied function with `42501 permission denied`, which is
 * exactly the signal wanted. But it answers WRONG ARGUMENT NAMES with
 * `PGRST202 Could not find the function` — the same code as a function that is
 * not exposed at all. So `PGRST202` is ambiguous and cannot be read as safety:
 * measured, a locked function called with the right args gives 42501 and the
 * same function called with nonsense gives PGRST202.
 *
 * Hence the signatures are parsed out of the migrations and every argument is
 * sent by name. **A function this script cannot construct a call for is
 * reported as UNCHECKED, never as locked** — an absence of evidence here is the
 * whole failure mode being guarded against.
 *
 * ── WHAT IT DOES NOT DO ─────────────────────────────────────────────────────
 *
 * It does not read `pg_proc.proacl`; PostgREST cannot reach `pg_catalog`, and a
 * helper function that could would itself need this same treatment. So this is
 * a BEHAVIOURAL probe: what an attacker holding the published key can actually
 * call, which is the question that matters, rather than what the ACL says.
 *
 * It also cannot tell a harmless exposure from a harmful one. Three of the four
 * functions found on 2026-08-24 were callable and returned nothing, because
 * they are not `security definer` and RLS still governed their reads. That is a
 * property nobody wrote down and nothing enforces, so this script flags a
 * definer separately and loudly and still reports the others.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

const here = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = path.resolve(here, "../../../supabase/migrations");

/* ── env, without importing anything that opens a database ────────────────── */
let env = {};
const envPath = path.resolve(here, "../.env.local");
if (fs.existsSync(envPath)) {
  env = Object.fromEntries(
    fs
      .readFileSync(envPath, "utf8")
      .split(/\r?\n/)
      .filter((l) => l && !l.startsWith("#") && l.includes("="))
      .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()])
  );
}
const url = env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

/* ── parse every function definition out of the migrations ────────────────── */
function parseFunctions() {
  const found = new Map(); // name -> { args, definer, file }
  for (const file of fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    const sql = fs.readFileSync(path.join(MIGRATIONS, file), "utf8");
    /* Strip line comments so a function named inside prose is not parsed. */
    const code = sql.replace(/^\s*--.*$/gm, "");
    const re = /create\s+(?:or\s+replace\s+)?function\s+(?:public\.)?([a-z0-9_]+)\s*\(([\s\S]*?)\)\s*returns/gi;
    let m;
    while ((m = re.exec(code)) !== null) {
      const name = m[1];
      const argBlob = m[2];
      /* One arg per top-level comma. Types can contain no commas here, but
         `default` clauses can, so split on commas at depth 0 only. */
      const args = [];
      let depth = 0;
      let cur = "";
      for (const ch of argBlob) {
        if (ch === "(") depth++;
        if (ch === ")") depth--;
        if (ch === "," && depth === 0) {
          args.push(cur);
          cur = "";
        } else cur += ch;
      }
      if (cur.trim()) args.push(cur);
      const argNames = args
        .map((a) => a.trim().split(/\s+/)[0])
        .filter((a) => a && /^[a-z_][a-z0-9_]*$/i.test(a));

      /* Is this definition security definer? Look at the body that follows. */
      const after = code.slice(m.index, m.index + 2000).toLowerCase();
      const definer = /security\s+definer/.test(after);

      /* Later definitions win — `create or replace` is how this repo evolves. */
      found.set(name, { args: argNames, definer, file });
    }
  }
  return found;
}

const fns = parseFunctions();

if (!url || !anonKey) {
  console.log(`parsed ${fns.size} function(s) from migrations`);
  console.log("skip  no Supabase URL / anon key — nothing was probed.");
  console.log("      This check needs to CALL the API as an anonymous browser would;");
  console.log("      it runs locally and in any job that has the public keys. It is");
  console.log("      not a silent pass: it says which.");
  process.exitCode = 0;
} else {
  const ref = url.replace(/^https?:\/\//, "").split(".")[0];
  if (ref !== "jevlmkmfchxuwpuehmgy") {
    console.error(`REFUSING: not v2 (project ref '${ref}')`);
    process.exit(2);
  }

  const anon = createClient(url, anonKey, { auth: { persistSession: false } });

  const reachable = [];
  const unchecked = [];
  let locked = 0;

  for (const [name, meta] of [...fns].sort()) {
    const args = Object.fromEntries(meta.args.map((a) => [a, null]));
    const { error } = await anon.rpc(name, args);

    if (error?.code === "42501") {
      locked++;
      continue;
    }
    if (error?.code === "PGRST202") {
      /* Ambiguous: wrong argument names, or not exposed at all. Reported as
         UNCHECKED rather than counted as safe — see the header. */
      unchecked.push({ name, meta, why: "PGRST202 (argument names may not match)" });
      continue;
    }
    /* Anything else means the privilege check passed. Even an error raised
       INSIDE the function proves EXECUTE was granted. */
    reachable.push({ name, meta, why: error ? `${error.code} raised inside the function` : "returned a result" });
  }

  console.log(`parsed ${fns.size} function(s) from ${path.relative(process.cwd(), MIGRATIONS)}`);
  console.log(`  locked to the anon key : ${locked}`);
  console.log(`  reachable              : ${reachable.length}`);
  console.log(`  unchecked              : ${unchecked.length}`);

  const definersReachable = reachable.filter((r) => r.meta.definer);

  if (reachable.length) {
    console.log("\nREACHABLE WITH THE PUBLISHED BROWSER KEY:");
    for (const r of reachable) {
      console.log(`  ${r.meta.definer ? "SECURITY DEFINER " : "                 "}${r.name}  (${r.meta.file}) — ${r.why}`);
    }
  }
  if (unchecked.length) {
    console.log("\nUNCHECKED — reported rather than assumed safe:");
    for (const u of unchecked) console.log(`  ${u.name}  (${u.meta.file}) — ${u.why}`);
  }

  if (definersReachable.length) {
    console.error(
      `\nFAIL  ${definersReachable.length} SECURITY DEFINER function(s) callable with the anon key: ` +
        definersReachable.map((d) => d.name).join(", ") +
        "\n      A definer runs as the owner, so RLS does not apply inside it — this is the" +
        "\n      shape that made employee_reaches_assistant a live oracle until 0116." +
        "\n      Fix: revoke all on function <name>(<types>) from anon, authenticated, public;" +
        "\n           grant execute on function <name>(<types>) to service_role;"
    );
    process.exitCode = 1;
  } else if (reachable.length) {
    console.log(
      "\nok    no SECURITY DEFINER function is reachable.\n" +
        `      ${reachable.length} non-definer function(s) are callable and still governed by RLS,\n` +
        "      which is how they return nothing. That is a property of each function, not\n" +
        "      of the grant — adding `security definer` to any of them turns it into the\n" +
        "      0116 case with no line in the diff that looks like a permission change."
    );
    process.exitCode = 0;
  } else {
    console.log("\nok    nothing in public is callable with the anon key.");
    process.exitCode = 0;
  }
}
