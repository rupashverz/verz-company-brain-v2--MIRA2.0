/**
 * Two sessions, one repository. This is the check that catches the collisions
 * a worktree does NOT isolate.
 *
 * CLAUDE.md already says a second session works in its own `git worktree`, and
 * that is right for FILES. It does nothing for two things:
 *
 *   1. MIGRATION NUMBERS ARE A SHARED NAMESPACE. This repo has the scar:
 *      `0059_model_benchmarks.sql` was already on main and applied when the
 *      other session wrote `0059_audit_logs_append_only.sql`. The CLI keys on
 *      the numeric prefix, so the second would have been treated as already
 *      applied and **silently never run** — the worst outcome available for a
 *      migration whose whole job was to revoke a privilege.
 *
 *   2. TWO SESSIONS CAN CLAIM THE SAME ITEM. A roadmap task claimed twice is
 *      two people writing the same code, and the merge is where they find out.
 *
 * Neither is caught by git, by a branch, or by a worktree. Both are caught by
 * reading two lists and comparing them, which is what this does.
 *
 * Runs with no credentials and no network, so it belongs in `npm run verify`
 * and in CI, unlike the checks that need the database.
 *
 *   npm run check:parallel
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const MIG = path.resolve(here, "../../../supabase/migrations");
const ROADMAP = path.resolve(here, "../../../docs/ROADMAP.md");

let failed = false;

/* ---- 1. duplicate migration numbers ---- */
const files = fs.readdirSync(MIG).filter((f) => f.endsWith(".sql"));
const byNum = new Map();
for (const f of files) {
  const n = f.match(/^(\d+)/)?.[1];
  if (!n) {
    console.error(`FAIL  migration with no numeric prefix: ${f}`);
    failed = true;
    continue;
  }
  if (!byNum.has(n)) byNum.set(n, []);
  byNum.get(n).push(f);
}
const dupes = [...byNum.entries()].filter(([, v]) => v.length > 1);
if (dupes.length) {
  for (const [n, v] of dupes) {
    console.error(
      `FAIL  TWO MIGRATIONS NUMBERED ${n}: ${v.join(", ")}\n` +
      `      The CLI keys on the prefix. One of these will be treated as already\n` +
      `      applied and SILENTLY NEVER RUN. Renumber the later one now — it is\n` +
      `      cheap, and a migration everyone believes ran is not.`
    );
  }
  failed = true;
} else {
  console.log(`ok    ${files.length} migrations, every number unique (latest ${[...byNum.keys()].sort().pop()})`);
}

/* ---- 2. reserved blocks honoured ---- */
const md = fs.readFileSync(ROADMAP, "utf8");
const block = md.match(/<!-- MIGRATION-BLOCKS\n([\s\S]*?)-->/);
if (block) {
  const rows = [...block[1].matchAll(/^\s*([A-Za-z0-9-]+)\s*:\s*(\d+)\s*-\s*(\d+)\s*$/gm)]
    .map((m) => ({ owner: m[1], lo: Number(m[2]), hi: Number(m[3]) }));
  const covered = (n) => rows.find((r) => n >= r.lo && n <= r.hi);
  const overlap = rows.filter((a, i) => rows.some((b, j) => i !== j && a.lo <= b.hi && b.lo <= a.hi));
  if (overlap.length) {
    console.error(`FAIL  reserved migration blocks overlap: ${overlap.map((r) => `${r.owner} ${r.lo}-${r.hi}`).join(" · ")}`);
    failed = true;
  }
  const unreserved = [...byNum.keys()].map(Number).filter((n) => n > 87 && !covered(n));
  if (unreserved.length) {
    console.error(
      `FAIL  migration(s) outside every reserved block: ${unreserved.join(", ")}\n` +
      `      Either claim a block in ROADMAP's MIGRATION-BLOCKS comment, or renumber.`
    );
    failed = true;
  } else if (rows.length) {
    console.log(`ok    ${rows.length} reserved block(s), no overlap, nothing numbered outside them`);
  }
} else {
  console.log("skip  no MIGRATION-BLOCKS comment in ROADMAP.md — single session, nothing to reserve");
}

/* ---- 3. no roadmap item claimed twice ---- */
const claims = [...md.matchAll(/^\|\s*`([^`]+)`\s*\|\s*([^|]+?)\s*\|\s*([^|]*?)\s*\|\s*$/gm)]
  .filter((m) => /^(16|15)\.[0-9A-G]/.test(m[1]));
const owners = new Map();
for (const m of claims) {
  const item = m[1].trim(), who = m[2].trim();
  if (!owners.has(item)) owners.set(item, new Set());
  owners.get(item).add(who);
}
const contested = [...owners.entries()].filter(([, v]) => v.size > 1);
if (contested.length) {
  for (const [item, who] of contested) {
    console.error(`FAIL  ${item} is claimed by more than one session: ${[...who].join(" and ")}`);
  }
  failed = true;
} else if (owners.size) {
  console.log(`ok    ${owners.size} item(s) claimed, none contested`);
} else {
  console.log("ok    no items claimed — single session");
}

process.exit(failed ? 1 : 0);
