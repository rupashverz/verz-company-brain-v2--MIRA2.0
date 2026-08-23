/**
 * §15.4.2 / ROADMAP 16.0.3.3 — CI assertion two.
 *
 * Every value in `settings.BRAIN_REASONER.allowed_values` must resolve to a
 * registered reasoner, and every registered reasoner must appear in that list.
 *
 * BOTH DIRECTIONS, AND THAT IS THE WHOLE POINT. This repo has just paid for
 * one-directional checking: `website_360` was built, dispatched, summarised,
 * documented and drawn in the architecture, and had no `assistant_tools` row —
 * so nobody could reach it, and nothing errored. A tool that is never offered
 * looks exactly like a model choosing not to use it.
 *
 * The two failures here are the same shape:
 *
 *   SELECTABLE BUT UNREGISTERED — an administrator picks it from the console
 *   dropdown and the request path finds nothing. The setting saves cleanly.
 *
 *   REGISTERED BUT UNSELECTABLE — the code is written, tested and dead. That
 *   is `website_360` exactly.
 *
 * WHY IT READS THE SOURCE RATHER THAN IMPORTING THE REGISTRY. `reasoners.ts`
 * imports `reasoner.ts`, which pulls in the whole provider and Supabase stack;
 * this check must run in CI, which builds with no credentials on purpose. So
 * it parses `registerReasoner(...)` call sites out of the source. That is
 * weaker than importing, and the weakness is bounded: it can miss a reasoner
 * registered dynamically, which nothing does and which the guard below would
 * catch if anything started.
 *
 *   npm run check:reasoners
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(here, "../lib/brain/reasoners.ts");
const src = fs.readFileSync(SRC, "utf8");

/* Each reasoner is declared `const x: Reasoner = { key: "…" }` and registered
   by name. Take the keys of the ones actually passed to registerReasoner. */
const registeredNames = [...src.matchAll(/registerReasoner\(\s*([A-Za-z0-9_]+)\s*\)/g)].map((m) => m[1]);
const keyOf = (varName) => {
  const re = new RegExp(`const\\s+${varName}\\s*:\\s*Reasoner\\s*=\\s*\\{[\\s\\S]*?key:\\s*"([^"]+)"`);
  return src.match(re)?.[1] ?? null;
};
const registered = registeredNames.map(keyOf).filter(Boolean).sort();

if (registered.length === 0) {
  console.error("FAIL  parsed 0 registered reasoners from lib/brain/reasoners.ts.");
  console.error("      The pattern has drifted, not the registry. A check that parses");
  console.error("      nothing and passes is worse than no check.");
  process.exit(1);
}
console.log(`registered in code : ${registered.join(", ")}`);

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
  console.log("skip  no database credentials — parsed the registry and stopped.");
  console.log("      This check needs settings.BRAIN_REASONER; it runs locally and in");
  console.log("      any job that has secrets. It is not a silent pass: it says which.");
  process.exit(0);
}

const db = createClient(url, key, { auth: { persistSession: false } });
const { data, error } = await db
  .from("settings")
  .select("key, allowed_values")
  .eq("key", "BRAIN_REASONER")
  .maybeSingle();

if (error) { console.error("FAIL  could not read settings:", error.message); process.exit(1); }
if (!data) {
  console.error("FAIL  settings has no BRAIN_REASONER row, but /api/brain/ask reads it.");
  console.error("      The route falls back to 'direct', so this is silent rather than broken —");
  console.error("      which is why it is worth failing on.");
  process.exit(1);
}

const allowed = [...(data.allowed_values ?? [])].sort();
console.log(`selectable in DB   : ${allowed.join(", ")}`);

const unregistered = allowed.filter((a) => !registered.includes(a));
const unselectable = registered.filter((r) => !allowed.includes(r));

let failed = false;

/* 0110 — the THIRD copy of "which reasoners exist", and the one most likely
   to drift. `assistants.reasoner_key` is a per-agent override with NO check
   constraint, deliberately: the valid set lives in lib/brain/reasoners.ts, and
   a CHECK here would be a copy of it written in a migration and updated by
   whoever remembers. This check is what makes that trade honest.

   A value here that no reasoner answers to is worse than an unselectable
   setting: the agent looks configured, the console shows the choice, and
   every question routed to that agent fails at request time. */
const { data: agents, error: agentErr } = await db
  .from("assistants")
  .select("key, reasoner_key")
  .not("reasoner_key", "is", null);

if (agentErr) {
  console.error(`\nFAIL  could not read assistants.reasoner_key: ${agentErr.message}`);
  failed = true;
} else if (!agents.length) {
  console.log("per-agent overrides : none — every agent uses the platform default");
} else {
  const bad = agents.filter((a) => !registered.includes(a.reasoner_key));
  console.log(`per-agent overrides : ${agents.map((a) => `${a.key}=${a.reasoner_key}`).join(", ")}`);
  if (bad.length) {
    console.error(
      `\nFAIL  AGENT POINTS AT AN UNREGISTERED REASONER: ${bad.map((a) => `${a.key} -> ${a.reasoner_key}`).join(", ")}` +
        `\n      Worse than an unselectable setting: the agent looks configured,` +
        `\n      the console shows the choice, and every question to it fails at` +
        `\n      request time.`
    );
    failed = true;
  }
}
if (unregistered.length) {
  console.error(
    `\nFAIL  SELECTABLE BUT UNREGISTERED: ${unregistered.join(", ")}\n` +
    `      An administrator can pick these and the request path finds nothing.\n` +
    `      The setting saves cleanly, which is what makes it dangerous.`
  );
  failed = true;
}
if (unselectable.length) {
  console.error(
    `\nFAIL  REGISTERED BUT UNSELECTABLE: ${unselectable.join(", ")}\n` +
    `      Written, tested and unreachable. This is website_360 exactly: built,\n` +
    `      dispatched, summarised, documented — and with no way to switch it on.`
  );
  failed = true;
}

if (!failed) console.log(`\nok    ${registered.length} reasoners, both directions agree`);
/* `process.exit()` HERE ABORTS THE PROCESS ON WINDOWS, after printing `ok`.
   Node 24 + libuv: exiting while supabase-js still holds an undici keep-alive
   socket trips `!(handle->flags & UV_HANDLE_CLOSING)` in win/async.c and the
   process dies 0xC0000409 having just said it passed. Reproduced 3/3, and it
   is why this check could never be wired into anything: the pre-push hook runs
   WITH credentials, so it would have blocked every push while printing ok.
   The credential-free `process.exit(0)` further up is fine — at that point no
   client exists. Setting exitCode instead lets Node close the socket and
   leave on its own terms. */
process.exitCode = failed ? 1 : 0;
