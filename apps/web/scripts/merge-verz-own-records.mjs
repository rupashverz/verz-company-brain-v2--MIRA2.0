#!/usr/bin/env node
/**
 * Fold Verz's own seven client records into one, named VERZ DESIGN PTE LTD.
 *
 *   node scripts/merge-verz-own-records.mjs           # dry run
 *   node scripts/merge-verz-own-records.mjs --apply
 *
 * THE EVIDENCE HERE IS AN INSTRUCTION, NOT A RULE, and that is why this is its
 * own script rather than a case in `merge-same-name-clients.mjs`. That one
 * refuses anything without a shared exact contact email, and rightly: it runs
 * over 3,493 clients it knows nothing about. These seven are Verz's own
 * records, and the person who owns the company said what they are.
 *
 * Rupash, 2026-08-19: *"You merge the below into one client named VERZ DESIGN
 * Pte Ltd as they all belongs to Verz Design Pte Ltd"*, listing:
 *
 *   Verz Design                                 9 sites, 17 lines, 2 tickets
 *   Verz Consulting Pte Ltd                     9 sites, 19 lines, 683 tickets
 *   seo.verzdesign.com                          1 site
 *   demo.verzdesign.com                         1 site
 *   DO NOT RENEW IN APR 2025 AS PER SIR HENRY   1 site (sg.verzdesign.com)
 *   Gautam                                      1 site (digital.verzdesign.com), 3 plans
 *   sg5.verzdesign.com                          1 site
 *
 * THIS REVERSES AN EARLIER RULING AND THE REVERSAL IS DELIBERATE. On
 * 2026-08-18 he said Verz Design and Verz Consulting were sister companies to
 * be kept apart, and `merge-same-name-clients.mjs` still holds them back on
 * that basis. He has now said otherwise for these specific rows. Recorded here
 * so the next person does not read the old note, "correct" this, and split
 * them again — the merge/split cycle this repo has already paid for twice.
 *
 * THE SURVIVOR IS THE HEAVIEST ROW, THEN RENAMED. Verz Consulting Pte Ltd
 * carries 683 tickets and 19 service lines; merging it INTO a lighter row would
 * move all of that for no reason and risk more. It survives and takes the name
 * Rupash asked for. Nothing is lost either way — every website, line, plan,
 * ticket and contact moves first, and each discarded name is recorded in
 * `client_aliases` so the next sync resolves it here instead of recreating it.
 *
 * The move/dedupe/alias/delete mechanics are `merge-apply.mjs`, shared with the
 * other two merge scripts.
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { writeAuditLog } from "./audit-log.mjs";
import { cleanName } from "./merge-rules.mjs";
import { applyClientMerge } from "./merge-apply.mjs";

function loadEnvLocal() {
  const env = { ...process.env };
  try {
    for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m && !env[m[1]]) env[m[1]] = m[2].trim();
    }
  } catch {
    /* CI */
  }
  return env;
}
const env = loadEnvLocal();
const APPLY = process.argv.includes("--apply");

const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
  global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
});

const FINAL_NAME = "VERZ DESIGN PTE LTD";

/**
 * BY NAME, NOT BY ID, SO THIS IS RE-RUNNABLE.
 *
 * The first version hardcoded uuids and refused if any had gone — which made it
 * a single-use script, and the second batch (2026-08-19, below) would have
 * needed a copy of the whole file. A copy is how two scripts that merge Verz
 * come to disagree about what Verz is.
 *
 * Names are safe as the key HERE specifically, where they would not be in a
 * general merge tool: these are Verz's own records, named by the person who
 * owns them, and each is confirmed to resolve to exactly one row before
 * anything moves. Anything already merged simply is not found, and is skipped.
 */
const SURVIVOR_NAMES = ["VERZ DESIGN PTE LTD", "Verz Consulting Pte Ltd"];
const VICTIM_NAMES = [
  // Batch 1 — 2026-08-19, "merge the below into one client named VERZ DESIGN Pte Ltd"
  "Verz Design",
  "seo.verzdesign.com",
  "demo.verzdesign.com",
  "DO NOT RENEW IN APR 2025 AS PER SIR HENRY", // sg.verzdesign.com
  "Gautam", // digital.verzdesign.com
  "sg5.verzdesign.com",
  // Batch 2 — same day, after the search fix showed what else was Verz's own:
  // "those highlighted/marked in red can be merged with Verz Design"
  "VERZ DESIGN PTE LTD (INTERNAL USE)",
  "Verz", // m2.verztest.com
  "Test1", // test.com
];

const { data: rows, error } = await supabase
  .from("clients")
  .select("id, name, parent_account_id")
  .in("name", [...SURVIVOR_NAMES, ...VICTIM_NAMES]);
if (error) throw new Error(error.message);

const byName = new Map();
for (const c of rows ?? []) {
  if (!byName.has(c.name)) byName.set(c.name, []);
  byName.get(c.name).push(c);
}
// An AMBIGUOUS name is refused, never guessed at. Two rows called "Verz" would
// mean picking one on row order, which is the whole class of mistake this repo
// has paid for.
const ambiguous = [...byName.entries()].filter(([, v]) => v.length > 1);
if (ambiguous.length) {
  throw new Error(
    `refusing to run: ${ambiguous.map(([n, v]) => `"${n}" matches ${v.length} clients`).join("; ")}. Resolve by hand.`
  );
}

const survivorName = SURVIVOR_NAMES.find((n) => byName.has(n));
if (!survivorName) throw new Error(`refusing to run: no survivor found among ${SURVIVOR_NAMES.join(", ")}`);
const SURVIVOR = byName.get(survivorName)[0].id;

const victims = VICTIM_NAMES.filter((n) => byName.has(n)).map((n) => byName.get(n)[0]);
const alreadyDone = VICTIM_NAMES.filter((n) => !byName.has(n));

console.log(`survivor: ${survivorName}  ->  will be named "${FINAL_NAME}"`);
for (const v of victims) console.log(`  merging: ${v.name}`);
if (alreadyDone.length) console.log(`  already merged in an earlier run: ${alreadyDone.join(", ")}`);
if (!victims.length) {
  console.log("\nNothing left to merge.");
  process.exit(0);
}
const byId = new Map((rows ?? []).map((c) => [c.id, c]));
const VICTIMS = victims.map((v) => v.id);

if (!APPLY) {
  console.log("\nDry run — nothing written. Re-run with --apply.");
  process.exit(0);
}

let merged = 0;
for (const id of VICTIMS) {
  const r = await applyClientMerge(supabase, {
    from: id,
    to: SURVIVOR,
    victimName: byId.get(id).name,
    aliasSource: "merge-verz-own-records",
    aliasNote: `Verz's own record, folded into "${FINAL_NAME}" on Rupash's instruction 2026-08-19`,
    cleanName,
  });
  console.log(`  merged ${byId.get(id).name} (contacts moved ${r.contactsMoved}, deduped ${r.contactsDeduped})`);
  merged++;
}

const { error: renameError } = await supabase.from("clients").update({ name: FINAL_NAME }).eq("id", SURVIVOR);
if (renameError) throw new Error(`renaming survivor: ${renameError.message}`);

// The survivor's OWN former name needs an alias too — it is being renamed, and
// Laravel's rows still say "Verz Consulting Pte Ltd". Without this the next
// sync finds no client of that name and creates one, which is the merge undoing
// itself in the one way applyClientMerge cannot cover: it records the victims'
// names, not the survivor's.
const survivorAlias = cleanName(survivorName).toLowerCase();
const { data: existingAlias } = await supabase
  .from("client_aliases")
  .select("client_id")
  .eq("alias", survivorAlias)
  .maybeSingle();
if (!existingAlias) {
  const { error: aliasError } = await supabase.from("client_aliases").insert({
    alias: survivorAlias,
    client_id: SURVIVOR,
    source: "merge-verz-own-records",
    note: `renamed to "${FINAL_NAME}" on Rupash's instruction 2026-08-19`,
  });
  if (aliasError) throw new Error(`recording survivor alias: ${aliasError.message}`);
  console.log(`  recorded the survivor's own former name as an alias: "${survivorAlias}"`);
}

console.log(`\nMerged ${merged} records into "${FINAL_NAME}".`);

await writeAuditLog(supabase, {
  actorType: "system",
  actorId: "merge-verz-own-records",
  entityTable: "clients",
  entityId: null,
  action: "delete",
  after: { merged, survivor: SURVIVOR, finalName: FINAL_NAME },
  metadata: {
    reason: "Verz's own seven client records folded into one on Rupash's explicit instruction, 2026-08-19",
    victims: VICTIMS.map((id) => ({ id, name: byId.get(id).name })),
    note: "Reverses the 2026-08-18 ruling that Verz Design and Verz Consulting stay separate as sister companies.",
  },
});
