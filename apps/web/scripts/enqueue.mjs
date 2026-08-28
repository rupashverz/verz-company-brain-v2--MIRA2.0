#!/usr/bin/env node
/**
 * 16.D.5 — put a job on the queue by hand.
 *
 *   node scripts/enqueue.mjs <kind> [json-payload] [--dedupe KEY] [--max-attempts N] [--in SECONDS]
 *
 * Examples:
 *   node scripts/enqueue.mjs worker:echo '{"hello":"world"}'
 *   node scripts/enqueue.mjs worker:echo '{}' --dedupe nightly-echo --in 3600
 *
 * WHY THIS EXISTS AS A SCRIPT rather than as a line in a runbook: the same
 * reason `docker compose run --rm brain-sync <script>` is the cron line —
 * the command a person runs to test something should be the command the
 * system runs, not a second spelling of it that can drift.
 *
 * It writes with the service role, so it asserts the target project first
 * (v2Client). A node script bypasses the tool-level confinement hook entirely;
 * CLAUDE.md's rule is that every script touching a database says which one it
 * means.
 */
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? null : args[i + 1];
};

const kind = args[0];
if (!kind || kind.startsWith("--")) {
  console.error("usage: node scripts/enqueue.mjs <kind> [json-payload] [--dedupe KEY] [--max-attempts N] [--in SECONDS]");
  process.exitCode = 2;
} else {
  const rawPayload = args[1] && !args[1].startsWith("--") ? args[1] : "{}";
  let payload;
  try {
    payload = JSON.parse(rawPayload);
  } catch (e) {
    // Refusing beats enqueuing `{}` and letting the handler wonder why its
    // payload is empty.
    console.error(`payload is not valid JSON: ${rawPayload}`);
    process.exitCode = 2;
    payload = null;
  }

  if (payload !== null) {
    const sb = v2Client(loadEnvLocal());
    const inSeconds = Number(flag("--in") || 0);

    const row = {
      kind,
      payload,
      ...(flag("--dedupe") ? { dedupe_key: flag("--dedupe") } : {}),
      ...(flag("--max-attempts") ? { max_attempts: Number(flag("--max-attempts")) } : {}),
      ...(inSeconds > 0 ? { run_after: new Date(Date.now() + inSeconds * 1000).toISOString() } : {}),
    };

    const { data, error } = await sb.from("jobs").insert(row).select().single();
    if (error) {
      // The dedupe index is the expected failure here, and it is a success
      // from the caller's point of view: the work is already queued.
      console.error(`enqueue failed: ${error.message}`);
      process.exitCode = 1;
    } else {
      console.log(`${data.id}  ${data.kind}  ${data.status}  run_after=${data.run_after}`);
    }
  }
}
