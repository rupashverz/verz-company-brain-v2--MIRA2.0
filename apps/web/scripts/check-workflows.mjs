#!/usr/bin/env node
/**
 * DO THE GITHUB WORKFLOWS STILL PARSE, AND DO THE SCHEDULED ONES SAY SO WHEN
 * THEY FAIL?
 *
 *   npm run check:workflows
 *
 * ── WHY THIS EXISTS ────────────────────────────────────────────────────────
 *
 * A malformed workflow file does not fail loudly. GitHub simply stops running
 * it, and the only symptom is that a thing which used to happen every night
 * quietly stops — which is the same silence 3.2.5 was written to remove. Five
 * schedules run against this database unattended (backup, digest, live checks,
 * data sync, staff directory), and CLAUDE.md already records the day a stale
 * claim about those crons would have had a future session reason from the
 * wrong facts.
 *
 * So this parses every workflow properly rather than eyeballing indentation,
 * and then asserts the property 3.2.5 asked for: **anything that runs on a
 * schedule must have a failure alert.** A sync that fails in silence leaves the
 * Brain answering confidently from stale data, which is worse than it being
 * down — nothing looks different.
 *
 * Offline: reads files, no network, no credentials. Belongs in `gate`.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";

const here = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.resolve(here, "../../../.github/workflows");

let pass = 0;
let fail = 0;
const ok = (name, cond, detail = "") => {
  if (cond) {
    pass++;
    console.log(`  ok    ${name}${detail ? `  — ${detail}` : ""}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}${detail ? `  — ${detail}` : ""}`);
  }
};

console.log("GITHUB WORKFLOWS — parse, and alert when they fail\n");

const files = fs.readdirSync(DIR).filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"));
ok("the workflow directory is not empty", files.length > 0, `${files.length} file(s)`);

for (const file of files.sort()) {
  const full = path.join(DIR, file);
  let doc;
  try {
    doc = yaml.load(fs.readFileSync(full, "utf8"));
  } catch (err) {
    ok(`${file} parses`, false, String(err.message).split("\n")[0]);
    continue;
  }
  ok(`${file} parses`, Boolean(doc) && typeof doc === "object");

  // `on:` is YAML 1.1's boolean `true`, which js-yaml resolves as the KEY
  // `true` rather than the string "on". Reading doc.on alone silently finds
  // nothing and every workflow looks unscheduled — the same shape of
  // false negative that has cost this repo six greps in one day.
  const triggers = doc.on ?? doc[true] ?? {};
  const scheduled = Boolean(triggers.schedule);
  if (!scheduled) continue;

  const steps = Object.values(doc.jobs ?? {}).flatMap((j) => j?.steps ?? []);
  const alerts = steps.filter((s) => String(s?.if ?? "").includes("failure()"));
  ok(
    `${file} runs on a schedule and says so when it fails`,
    alerts.length > 0,
    alerts.length
      ? `${alerts.length} failure step(s): ${alerts.map((a) => a.name).join(", ")}`
      : "a scheduled job that fails in silence is one nobody finds out about"
  );

  // An alert that cannot reach anybody is decorative. `notify-lark.mjs`
  // returns false and warns when the id is absent rather than throwing, so a
  // step missing the secret would look like it worked.
  for (const a of alerts) {
    const env = a.env ?? {};
    ok(
      `${file} → "${a.name}" carries the credentials to deliver`,
      Boolean(env.LARK_NOTIFY_OPEN_ID && env.LARK_APP_ID && env.LARK_APP_SECRET),
      Object.keys(env).join(", ") || "no env at all"
    );
  }
}

console.log("");
console.log(`  ${pass} passed, ${fail} failed`);
process.exitCode = fail === 0 ? 0 : 1;
