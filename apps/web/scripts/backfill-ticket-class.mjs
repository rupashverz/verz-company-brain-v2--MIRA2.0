/**
 * ROADMAP 16.0.7.3 — classify every existing ticket.
 *
 * Re-runnable, and idempotent by construction: it writes only rows whose class
 * or rule would actually change, so a second run reports 0 updated. That is
 * the check this repo learned to insist on — three separate syncs "looked"
 * idempotent and were not, and the only thing that proved it either way was
 * running them twice and diffing.
 *
 * It also means adding a rule to `classify.ts` and re-running is safe and
 * cheap: only the newly-matching rows move.
 *
 *   node scripts/backfill-ticket-class.mjs [--dry]
 */
import { createClient } from "@supabase/supabase-js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { classifyTicket } from "../lib/tickets/classify.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const DRY = process.argv.includes("--dry");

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
if (!url || !key) { console.error("Need NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY."); process.exit(1); }

// Writes to a database, so it names its target. Read-only comparison against
// v1 is fine; writing is not.
if (!url.includes("jevlmkmfchxuwpuehmgy")) {
  console.error(`REFUSING: this writes, and the target is not v2 -> ${url}`);
  process.exit(2);
}
const db = createClient(url, key, { auth: { persistSession: false } });

/* `.select()` alone stops at 1000 rows with no warning. */
let tickets = [], from = 0;
for (;;) {
  const { data, error } = await db
    .from("tickets")
    .select("id,subject,source_class,source_class_rule,requester_email")
    .range(from, from + 999);
  if (error) { console.error("read failed:", error.message); process.exit(1); }
  tickets = tickets.concat(data);
  if (data.length < 1000) break;
  from += 1000;
}

const changes = [];
const byRule = new Map();
for (const t of tickets) {
  const c = classifyTicket(t.subject, t.requester_email);
  if (c.sourceClass === "machine") byRule.set(c.rule, (byRule.get(c.rule) || 0) + 1);
  if (t.source_class !== c.sourceClass || (t.source_class_rule ?? null) !== c.rule) {
    changes.push({ id: t.id, source_class: c.sourceClass, source_class_rule: c.rule });
  }
}

const machine = [...byRule.values()].reduce((a, b) => a + b, 0);
console.log(`tickets ${tickets.length}`);
console.log(`would be machine: ${machine} (${(machine / tickets.length * 100).toFixed(1)}%)`);
console.log(`rows needing a write: ${changes.length}`);
for (const [r, n] of [...byRule].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(5)}  ${r}`);

if (DRY) { console.log("\n--dry, nothing written."); process.exit(0); }
if (!changes.length) { console.log("\nAlready in step. Nothing written."); process.exit(0); }

let written = 0;
for (let i = 0; i < changes.length; i += 500) {
  const chunk = changes.slice(i, i + 500);
  // One statement per row: `upsert` on a table with FKs and triggers would
  // rewrite columns this script has no business touching.
  await Promise.all(chunk.map((c) =>
    db.from("tickets")
      .update({ source_class: c.source_class, source_class_rule: c.source_class_rule })
      .eq("id", c.id)
  ));
  written += chunk.length;
  process.stdout.write(`\r  written ${written}/${changes.length}`);
}
console.log(`\ndone: ${written} rows.`);
console.log("Run again to confirm it reports 0 — that is the idempotency check, not the intention.");
