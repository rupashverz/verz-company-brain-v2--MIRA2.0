#!/usr/bin/env node
/**
 * What prompt is live, where it came from, whether it was ever tested, and
 * whether that test still describes anything.
 *
 * The console shows this too; this is the CLI answer to the same question, for
 * when the thing being diagnosed is the console. Read-only.
 *
 * ── THE FOURTH COLUMN, AND WHY IT IS ONLY HALF ANSWERABLE HERE (16.0.5.5) ───
 *
 * A version with `system_prompt = null` is a POINTER to the `SYSTEM_PROMPT`
 * constant, not a snapshot of it, so its effective text moves every time
 * `reasoner.ts` is edited while the row does not change at all. 0103 records a
 * digest of what the suite actually scored so the verdict can be checked.
 *
 * This script imports the comparison itself — `lib/brain/prompt-digest.ts`,
 * the same module the console reads — rather than re-implementing it, so the
 * two cannot drift into describing one row differently. What it CANNOT do is
 * reach the constant: `reasoner.ts` imports the tool layer and the provider
 * registry through `@/` aliases, which raw Node does not resolve
 * (scripts/check-eval-imports.mjs states the rule). A first attempt at this
 * loaded `reasoner.ts` through a resolve hook with the heavy modules stubbed;
 * it worked, and it was thrown away, because a script that fakes a module's
 * dependencies in order to read one constant out of it is computing a digest
 * from something it deliberately did not load correctly. That is the
 * confidently-wrong-answer family this codebase keeps paying for.
 *
 * So, per version:
 *
 *   stored text  → the effective prompt is here, the verdict is decided here.
 *   pointer, no digest recorded → STALE, decided here and with certainty:
 *                  whatever the constant says today, nothing recorded what it
 *                  said then.
 *   pointer, digest recorded → printed, and the console is named as the
 *                  authority. Saying "fresh" would be a guess.
 *
 * Half an answer that names its own boundary beats a whole answer that is
 * sometimes invented.
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { promptDigest, promptVerdict, shortDigest } from "../lib/brain/prompt-digest.ts";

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

// 0103's column, asked for explicitly and RECOVERED FROM rather than assumed.
//
// PostgREST fails the whole select on a column it does not recognise and
// returns no rows, which reads exactly like "this assistant has no versions".
// Running against a database where 0103 has not been applied yet is a normal
// thing to do — that is the state this script is most useful in — so the
// absence is detected once, said out loud, and the query falls back.
const WITH_DIGEST =
  "id, changed_at, note, system_prompt, eval_status, eval_score, eval_total, eval_ran_at, eval_prompt_digest";
const WITHOUT_DIGEST =
  "id, changed_at, note, system_prompt, eval_status, eval_score, eval_total, eval_ran_at";

const probe = await supabase.from("assistant_prompt_versions").select(WITH_DIGEST).limit(1);
const hasDigestColumn = !probe.error;
if (!hasDigestColumn) {
  console.log(
    `\n! assistant_prompt_versions.eval_prompt_digest does not exist — migration 0103 has not been\n` +
      `  applied to this database. Every recorded verdict below is therefore unverifiable, which is\n` +
      `  the same answer the column would give it today.\n  (${probe.error.message})`
  );
}

for (const a of assistants ?? []) {
  console.log(`\n${a.key} — ${a.name}`);
  console.log(
    `  live prompt: ${a.system_prompt ? `${a.system_prompt.length} chars (database override)` : "NULL — the built-in from lib/brain/reasoner.ts"}`
  );
  console.log(`  live version id: ${a.live_prompt_version_id ?? "none"}`);

  const { data: versions, error } = await supabase
    .from("assistant_prompt_versions")
    .select(hasDigestColumn ? WITH_DIGEST : WITHOUT_DIGEST)
    .eq("assistant_key", a.key)
    .order("changed_at", { ascending: false })
    .limit(10);
  if (error) {
    console.error(`  could not read versions: ${error.message}`);
    continue;
  }

  for (const v of versions ?? []) {
    const live = v.id === a.live_prompt_version_id ? " <- LIVE" : "";
    const recordedDigest = v.eval_prompt_digest ?? null;

    let verdict;
    if (v.eval_status === "untested") {
      verdict = "untested";
    } else if (v.system_prompt) {
      // The text is on the row, so the whole comparison is answerable here.
      const r = promptVerdict({
        evalStatus: v.eval_status,
        recordedDigest,
        effectiveDigest: promptDigest(v.system_prompt),
      });
      verdict =
        r.verdict === "stale"
          ? `STALE (recorded ${r.recorded} ${v.eval_score}/${v.eval_total}; ${
              r.staleReason === "no-digest" ? "no digest recorded" : `scored ${shortDigest(recordedDigest)}, now ${shortDigest(r.effectiveDigest)}`
            })`
          : `${r.recorded} ${v.eval_score}/${v.eval_total} on ${v.eval_ran_at?.slice(0, 16).replace("T", " ")}`;
    } else if (!recordedDigest) {
      // A pointer to the constant with nothing recorded about which constant.
      // Decidable without the constant, and it decides the same way the console
      // does: absent reads stale, never passed.
      verdict = `STALE (recorded ${v.eval_status} ${v.eval_score}/${v.eval_total} on ${v.eval_ran_at?.slice(0, 16).replace("T", " ")}; no digest recorded, so nothing says which prompt it scored)`;
    } else {
      verdict = `recorded ${v.eval_status} ${v.eval_score}/${v.eval_total} against ${shortDigest(recordedDigest)} — built-in pointer, so freshness is the console's answer (reasoner.ts is not raw-node loadable)`;
    }

    console.log(
      `   ${v.changed_at.slice(0, 16).replace("T", " ")}  ${String(v.note ?? "").padEnd(14)}` +
        `${v.system_prompt ? `${v.system_prompt.length} chars` : "built-in"}  ${verdict}${live}`
    );
    console.log(`     ${v.id}`);
  }
}
