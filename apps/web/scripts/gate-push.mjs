#!/usr/bin/env node
/**
 * gate:push — what the pre-push hook runs.
 *
 * THE PROBLEM THIS SOLVES (found 2026-08-28). The hook called `gate`, and its
 * own comment said `gate` runs "exactly what CI runs … No network and no
 * credentials". That stopped being true on 2026-08-24: `gate` grew from 7
 * entries to 48, one or two per commit, and a dozen of the newer ones are LIVE
 * suites that call the deployed v2.
 *
 * They self-skip when there is no `.env.local`, which is why CI stayed fast and
 * green and nobody noticed. Locally `.env.local` exists, so the same script ran
 * strictly MORE than CI did — minutes per push, real model spend, and
 * `eval:agent-fanout-live` is flaky (measured: 3 failures, then 19/19 on
 * identical code).
 *
 * WHY THAT IS WORSE THAN SLOW. The documented escape is `--no-verify`, and
 * `--no-verify` skips the WHOLE hook, including the refusal to push to v1. A
 * gate that fails for reasons unrelated to its purpose trains you to disable
 * the guard that actually matters.
 *
 * THE FIX IS NOT A SECOND LIST. Hand-picking "safe" suites gives two lists that
 * can disagree, and they eventually do. Instead this reproduces CI's *condition*
 * — no `.env.local` — via GATE_OFFLINE, honoured in `loadEnvLocal()`, the one
 * function all 137 of these files already call. Every live suite then prints
 * SKIPPED for the same reason it does in CI, and there is nothing to keep in
 * step.
 *
 * So `gate` is unchanged and CI still runs it. The hook runs this.
 */
import { spawnSync } from "node:child_process";

const env = { ...process.env, GATE_OFFLINE: "1" };
// loadEnvLocal is consulted only after process.env, so a BRAIN_* exported into
// the real shell would still win. Remove them so the run is deterministic
// wherever it happens.
for (const k of ["BRAIN_URL", "BRAIN_BASE_URL", "BRAIN_API_BASE_URL", "BRAIN_SERVICE_TOKEN"]) delete env[k];

// ONE command STRING, not (command, args[]) with shell:true.
//
// Node 24 refuses to spawn a `.cmd` without a shell (the CVE-2024-27980
// mitigation), so Windows needs `shell: true` here; and passing a separate
// args array WITH a shell is what DEP0190 deprecates, because the args are
// concatenated rather than escaped. A single fixed string is both. There is no
// interpolation in it, so there is nothing to escape.
//
// Found the hard way: `spawnSync("npm.cmd", [...])` failed instantly with no
// output, and because `r.error` was not checked it surfaced as exit 1 —
// indistinguishable from the gate itself failing, and it blocked a push while
// saying nothing. Hence the explicit error branch below.
const r = spawnSync("npm run --silent gate", { stdio: "inherit", env, shell: true });

if (r.error) {
  console.error("\ngate:push COULD NOT RUN the gate — this is not a gate failure:");
  console.error("  " + r.error.message);
  console.error("Fix the runner, do not reach for --no-verify.");
  process.exitCode = 1;
} else {
  process.exitCode = r.status ?? 1;
}
