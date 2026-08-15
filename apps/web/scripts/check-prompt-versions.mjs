#!/usr/bin/env node
/**
 * What prompt is live, where it came from, and whether it was ever tested.
 *
 * The console shows this too; this is the CLI answer to the same question, for
 * when the thing being diagnosed is the console. Read-only.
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
const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
  global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
});

const { data: assistants } = await supabase
  .from("assistants")
  .select("key, name, system_prompt, live_prompt_version_id")
  .order("key");

for (const a of assistants ?? []) {
  console.log(`\n${a.key} — ${a.name}`);
  console.log(
    `  live prompt: ${a.system_prompt ? `${a.system_prompt.length} chars (database override)` : "NULL — the built-in from lib/brain/reasoner.ts"}`
  );
  console.log(`  live version id: ${a.live_prompt_version_id ?? "none"}`);

  const { data: versions } = await supabase
    .from("assistant_prompt_versions")
    .select("id, changed_at, note, system_prompt, eval_status, eval_score, eval_total, eval_ran_at")
    .eq("assistant_key", a.key)
    .order("changed_at", { ascending: false })
    .limit(10);

  for (const v of versions ?? []) {
    const live = v.id === a.live_prompt_version_id ? " <- LIVE" : "";
    const verdict =
      v.eval_status === "untested"
        ? "untested"
        : `${v.eval_status} ${v.eval_score}/${v.eval_total} on ${v.eval_ran_at?.slice(0, 16).replace("T", " ")}`;
    console.log(
      `   ${v.changed_at.slice(0, 16).replace("T", " ")}  ${String(v.note ?? "").padEnd(14)}` +
        `${v.system_prompt ? `${v.system_prompt.length} chars` : "built-in"}  ${verdict}${live}`
    );
    console.log(`     ${v.id}`);
  }
}
