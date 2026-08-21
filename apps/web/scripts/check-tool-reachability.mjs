/**
 * §15.1.2 — CI assertion number one, called "highest value per line in the
 * whole review" there, and this is why:
 *
 * `website_360` was built, dispatched in `executeBrainTool`, given its own
 * case in `summariseToolResult`, documented, and drawn in the architecture —
 * and had no `assistant_tools` row, so `allowedToolNames` never returned it
 * and **nobody could reach it**. Nothing failed. No error, no empty result,
 * no trace: the tool simply was not offered to the model, which is
 * indistinguishable from the model choosing not to use it.
 *
 * That is the same family as `client.money` gating nothing for two days and
 * `role_assistants` gating nothing today — a thing that exists, reads as
 * configured, and is inert. The only reliable detector is a check that
 * compares the code's list against the database's, in both directions.
 *
 * BOTH DIRECTIONS MATTER. A tool with no row is unreachable. A row with no
 * tool is a permission granted over something that does not exist, which
 * survives a rename and points at nothing.
 *
 * Skipped without credentials so CI can run it on a build that has none —
 * the same contract as the rest of the suite. It is not a silent pass: it
 * says which it did.
 *
 *   npm run check:tools
 */
import { createClient } from "@supabase/supabase-js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const TOOLS_TS = path.resolve(here, "../lib/brain/tools.ts");

// Read the names out of the source rather than importing it: tools.ts pulls in
// the whole Supabase client stack, and this check must run with no env at all.
const src = fs.readFileSync(TOOLS_TS, "utf8");
const defined = [...src.matchAll(/^\s*name:\s*"([a-z_0-9]+)",/gm)].map((m) => m[1]);

if (defined.length === 0) {
  console.error("FAIL  parsed 0 tool names from lib/brain/tools.ts — the pattern has drifted.");
  process.exit(1);
}

// Load .env.local when present so the check works locally as well as in CI.
const envPath = path.resolve(here, "../.env.local");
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
  console.log(`skip  no database credentials — parsed ${defined.length} tools from source and stopped.`);
  console.log("      This check needs the database; it runs locally and in any job that has secrets.");
  process.exit(0);
}

const db = createClient(url, key, { auth: { persistSession: false } });
const { data: assistants, error: ae } = await db.from("assistants").select("key,status");
const { data: rows, error: re } = await db.from("assistant_tools").select("assistant_key,tool_name,enabled");
if (ae || re) {
  console.error("FAIL  could not read assistants/assistant_tools:", (ae || re).message);
  process.exit(1);
}

let failed = false;
for (const a of assistants.filter((x) => x.status === "active")) {
  const mine = rows.filter((r) => r.assistant_key === a.key);
  const registered = new Set(mine.map((r) => r.tool_name));
  const missing = defined.filter((t) => !registered.has(t));
  const orphan = mine.map((r) => r.tool_name).filter((t) => !defined.includes(t));

  if (missing.length) {
    console.error(
      `FAIL  [${a.key}] built in code but UNREACHABLE — no assistant_tools row: ${missing.join(", ")}\n` +
      `      allowedToolNames() will never return these, so the model is never offered them.\n` +
      `      Nothing errors. Add a row with the capability that should gate each.`
    );
    failed = true;
  }
  if (orphan.length) {
    console.error(
      `FAIL  [${a.key}] assistant_tools rows with no matching tool in code: ${orphan.join(", ")}\n` +
      `      A permission granted over something that does not exist. Usually a rename.`
    );
    failed = true;
  }
  if (!missing.length && !orphan.length) {
    console.log(`ok    [${a.key}] all ${defined.length} tools registered, none orphaned`);
  }
}

process.exit(failed ? 1 : 0);
