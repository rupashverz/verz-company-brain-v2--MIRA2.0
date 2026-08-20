#!/usr/bin/env node
/**
 * set-assistant-name — rename an assistant EVERYWHERE the name is displayed.
 *
 * WHY THIS EXISTS
 *
 * The assistant's display name is stored in four places, not one. Renaming the
 * `assistants` row fixed the assistants list and left the Channels panel on the
 * same page still reading "MIRA", because channels carry their own name. There
 * is no reason a person renaming an assistant should have to know that, and
 * every reason to expect the console to be self-consistent afterwards.
 *
 * Rupash, after the fork: "once we release any updated version then it should
 * be updated automatically throughout the system."
 *
 * WHAT IT CHANGES
 *
 *   assistants.name                        the display name
 *   assistants.description                 prose, name substituted
 *   assistants.introduction                prose, name substituted
 *   assistant_prompt_versions.introduction prose on every version row
 *   channels.name                          "MIRA" -> "MIRA 2.0",
 *                                          "MIRA-Web" -> "MIRA 2.0-Web"
 *
 * WHAT IT DELIBERATELY DOES NOT CHANGE
 *
 * - **Keys.** `assistants.key` is `mira` and SEVEN tables carry it as a foreign
 *   key: role_assistants, channels, assistant_sources, assistant_tools,
 *   assistant_chats, assistant_prompt_versions, escalation_routes. The key is
 *   identity; the name is a label. Renaming identity to change a label would
 *   either cascade through seven tables or fail outright, and neither is what
 *   anyone means by "rename it".
 * - **`ai_conversations`.** Past answers say "I'm MIRA" because that is what
 *   was said at the time. Rewriting them would falsify a log that the quality
 *   screens and the feedback detector both read. History is not a display
 *   surface.
 *
 * The substitution is plain text on the OLD name, so it also fixes prose that
 * embeds the name mid-sentence. Rows already containing the new name are
 * skipped, so a re-run cannot produce "MIRA 2.0 2.0".
 *
 *   node scripts/set-assistant-name.mjs --name "MIRA 2.0"
 *   node scripts/set-assistant-name.mjs --name "MIRA 3.0" --from "MIRA 2.0"
 *   node scripts/set-assistant-name.mjs --name "MIRA 2.0" --dry-run
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";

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

function arg(flag, fallback = null) {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const DRY = process.argv.includes("--dry-run");
const KEY = arg("--key", "mira");
const NEW = arg("--name");
const FROM = arg("--from");

if (!NEW) {
  console.error('usage: set-assistant-name.mjs --name "MIRA 2.0" [--from "MIRA"] [--key mira] [--dry-run]');
  process.exit(2);
}

const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
  global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
});

const { data: assistant, error: readErr } = await supabase
  .from("assistants")
  .select("key, name, description, introduction")
  .eq("key", KEY)
  .single();

if (readErr || !assistant) {
  console.error(`no assistant with key "${KEY}": ${readErr?.message ?? "not found"}`);
  process.exit(1);
}

// The name being replaced. Defaults to whatever the row currently says, which
// is right for a normal rename; --from covers the case where the assistants
// row was already changed by hand and the other tables were left behind.
const OLD = FROM ?? assistant.name;
if (OLD === NEW) {
  console.log(`assistants.name is already "${NEW}" and no --from was given; nothing to do.`);
  process.exit(0);
}

console.log(`renaming "${OLD}" -> "${NEW}" (key ${KEY})${DRY ? "   [DRY RUN]" : ""}\n`);

// A version bump usually makes the NEW name contain the OLD one ("MIRA" ->
// "MIRA 2.0"), so a blind replace on an already-renamed value yields
// "MIRA 2.0 2.0". Caught by the dry run on the first real use. Anything already
// carrying the new name is left alone, which also makes re-running safe.
const sub = (s) => {
  if (typeof s !== "string") return s;
  if (s.includes(NEW)) return s;
  return s.includes(OLD) ? s.split(OLD).join(NEW) : s;
};
const changes = [];

// 1. the assistant row itself
{
  const next = {
    name: NEW,
    description: sub(assistant.description),
    introduction: sub(assistant.introduction),
  };
  for (const [f, v] of Object.entries(next)) {
    if (assistant[f] !== v) changes.push({ table: "assistants", id: KEY, field: f });
  }
  if (!DRY) {
    const { error } = await supabase
      .from("assistants")
      .update({ ...next, updated_at: new Date().toISOString() })
      .eq("key", KEY);
    if (error) throw new Error(`assistants: ${error.message}`);
  }
}

// 2. channels — each carries its own display name
{
  const { data: channels, error } = await supabase
    .from("channels")
    .select("key, name")
    .eq("assistant_key", KEY);
  if (error) throw new Error(`channels read: ${error.message}`);
  for (const ch of channels ?? []) {
    const next = sub(ch.name);
    if (next === ch.name) continue;
    changes.push({ table: "channels", id: ch.key, field: "name", from: ch.name, to: next });
    if (!DRY) {
      const { error: e2 } = await supabase.from("channels").update({ name: next }).eq("key", ch.key);
      if (e2) throw new Error(`channels ${ch.key}: ${e2.message}`);
    }
  }
}

// 3. prompt versions — the introduction shown for each saved version
{
  const { data: versions, error } = await supabase
    .from("assistant_prompt_versions")
    .select("id, introduction")
    .eq("assistant_key", KEY);
  if (error) throw new Error(`prompt versions read: ${error.message}`);
  for (const v of versions ?? []) {
    const next = sub(v.introduction);
    if (next === v.introduction) continue;
    changes.push({ table: "assistant_prompt_versions", id: v.id, field: "introduction" });
    if (!DRY) {
      const { error: e2 } = await supabase
        .from("assistant_prompt_versions")
        .update({ introduction: next })
        .eq("id", v.id);
      if (e2) throw new Error(`prompt version ${v.id}: ${e2.message}`);
    }
  }
}

for (const c of changes) {
  console.log(
    `  ${c.table}.${c.field}  [${String(c.id).slice(0, 8)}]${c.from ? `  "${c.from}" -> "${c.to}"` : ""}`
  );
}
console.log(`\n${changes.length} field(s) ${DRY ? "would change" : "changed"}.`);

if (DRY) process.exit(0);

// ---- verify: the rename is complete, and identity is untouched -------------
const { data: a2 } = await supabase.from("assistants").select("key, name").eq("key", KEY).single();
const { data: ch2 } = await supabase.from("channels").select("key, name").eq("assistant_key", KEY);

console.log(`\nafter:`);
console.log(`  assistants.key  = ${a2.key}   (unchanged, 7 tables reference it)`);
console.log(`  assistants.name = ${a2.name}`);
for (const c of ch2 ?? []) console.log(`  channel ${c.key.padEnd(12)} = ${c.name}`);

const stale = (ch2 ?? []).filter((c) => c.name.includes(OLD) && !c.name.includes(NEW));
if (stale.length || a2.name !== NEW) {
  console.error(`\nINCOMPLETE — still showing the old name: ${stale.map((s) => s.key).join(", ")}`);
  process.exit(1);
}
console.log("\nrename complete and consistent.");
