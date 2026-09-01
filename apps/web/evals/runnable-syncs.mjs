/**
 * eval:runnable-syncs — the "Run now" button and the worker must agree.
 *
 * ── WHY THIS EXISTS BEFORE ANYBODY HAS REPORTED A BUG ──────────────────────
 *
 * Roadmap 2.4.5.3 put a list of runnable connections in two places: the
 * `RUNNABLE_SYNCS` map in `scripts/worker.mjs`, which decides what the worker
 * will actually spawn, and a `RUNNABLE` set on the connection page, which
 * decides where the button appears. Two lists that can disagree eventually do
 * — this repository has the scars, and the specific way they would disagree
 * here is the worst available one:
 *
 *   - a key on the PAGE and not in the worker  → a button that enqueues a job
 *     which dead-letters with "no script for connection X". A control that
 *     looks configured and is not, which CLAUDE.md records four times.
 *   - a key in the WORKER and not on the page  → a sync that can be run and
 *     nobody can find, which is indistinguishable from one that cannot.
 *
 * A shared module would remove the duplication, and was not used, for one
 * reason: the worker is a plain `.mjs` script run by raw Node inside the
 * brain-sync image, which copies `scripts/` and `lib/` and not `app/`. An
 * import across that boundary is exactly the shape `check-eval-imports`
 * exists to stop. So the lists stay separate and this asserts they match —
 * a check that fails loudly beats a lookup that hides a mismatch.
 *
 * ── AND EVERY RUNNABLE SYNC MUST TAKE THE LOCK ─────────────────────────────
 *
 * The third assertion is the one with teeth. Migration 0196 only prevents two
 * concurrent runs if the SCRIPT takes the lock — the worker cannot take it on
 * the script's behalf, because the crontab does not go through the worker. A
 * runnable sync that never calls `claimSyncOrExit` would collide with the
 * nightly run and leave duplicate clients behind, silently, and every other
 * check here would still pass.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const web = join(here, "..");
const read = (p) => readFileSync(join(web, p), "utf8");

let failed = 0;
const check = (ok, label, detail) => {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  — ${detail}` : ""}`);
  if (!ok) failed++;
};

console.log("RUNNABLE SYNCS — the button, the worker and the lock\n");

// ── 1. Parse both lists ────────────────────────────────────────────────────
const workerSrc = read("scripts/worker.mjs");
const workerBlock = workerSrc.match(/const RUNNABLE_SYNCS = \{([\s\S]*?)\n\};/);
check(Boolean(workerBlock), "worker.mjs declares RUNNABLE_SYNCS");
if (!workerBlock) process.exit(1);

const workerEntries = [...workerBlock[1].matchAll(/^\s*([A-Za-z_][A-Za-z0-9_]*):\s*\{\s*argv:\s*\[([^\]]*)\]/gm)].map(
  (m) => ({ key: m[1], argv: m[2].replace(/["']/g, "").split(",").map((s) => s.trim()).filter(Boolean) })
);
const workerKeys = new Set(workerEntries.map((e) => e.key));
check(workerKeys.size > 0, "…and it names at least one connection", [...workerKeys].join(", "));

const pageSrc = read("app/admin/platform/connections/[key]/page.tsx");
const pageBlock = pageSrc.match(/const RUNNABLE = new Set\(\[([^\]]*)\]\)/);
check(Boolean(pageBlock), "the connection page declares RUNNABLE");
if (!pageBlock) process.exit(1);
const pageKeys = new Set(
  pageBlock[1]
    .split(",")
    .map((s) => s.replace(/["'\s]/g, ""))
    .filter(Boolean)
);

// ── 2. They must be the same set, in both directions ───────────────────────
const onlyPage = [...pageKeys].filter((k) => !workerKeys.has(k));
const onlyWorker = [...workerKeys].filter((k) => !pageKeys.has(k));
check(
  onlyPage.length === 0,
  "no button offers a sync the worker cannot run",
  onlyPage.length ? `page-only: ${onlyPage.join(", ")}` : "none"
);
check(
  onlyWorker.length === 0,
  "no runnable sync is hidden from the page",
  onlyWorker.length ? `worker-only: ${onlyWorker.join(", ")}` : "none"
);

// ── 3. Every runnable script exists, and takes the lock ────────────────────
for (const { key, argv } of workerEntries) {
  const path = argv[0];
  let src = null;
  try {
    src = read(path);
  } catch {
    /* reported below */
  }
  check(src !== null, `${key} → ${path} exists`);
  if (src === null) continue;

  check(
    /claimSyncOrExit\(/.test(src),
    `${key} takes the sync lock before writing`,
    "0196 — the crontab does not go through the worker, so the script is the only place both callers meet"
  );
  check(
    /releaseSyncSlot\(/.test(src),
    `${key} releases it`,
    "the 30-minute lease is the backstop for a crash, not the mechanism"
  );
  check(
    new RegExp(`claimSyncOrExit\\(\\s*["']${key}["']`).test(src),
    `${key} locks its OWN connection key`,
    "a script locking the wrong key protects the wrong sync and reads as correct"
  );
}

// ── 4. The lock helpers must fail open ─────────────────────────────────────
const recordRun = read("scripts/record-run.mjs");
check(
  /acquireSyncSlot[\s\S]*?catch[\s\S]*?return \{ ok: true/.test(recordRun),
  "an unreachable lock lets the sync proceed",
  "a sync that silently stops running is worse than a rare double-run"
);
check(
  /process\.exit\(3\)/.test(recordRun),
  "a genuinely held lock exits 3, not 0 and not 1",
  "0 would tell cron the sync ran; 1 is indistinguishable from a crash"
);
check(
  /code === 3/.test(workerSrc),
  "the worker reads exit 3 as skipped rather than failed",
  "filling the dead queue with correct behaviour teaches people to skim it"
);

console.log(`\n${failed === 0 ? "all checks passed" : `${failed} failed`}`);
process.exit(failed === 0 ? 0 : 1);
