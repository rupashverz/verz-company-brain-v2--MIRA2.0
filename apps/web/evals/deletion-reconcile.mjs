#!/usr/bin/env node
/**
 * Deletion reconciliation — the guards, and the two shapes that must never
 * produce a tombstone.
 *
 * WHY THIS EXISTS AS AN EVAL RATHER THAN A COMMENT. `sync-laravel.mjs` cannot
 * run anywhere except the VPS: the Laravel MySQL host IP-whitelists, and this
 * machine is not on the list. So the deletion rule would otherwise ship having
 * never once executed, and its failure mode is marking live contracts as
 * deleted — which hides them from every renewal view, silently, at the exact
 * moment somebody needed to renew them.
 *
 * The last section runs against the LIVE database and asserts the real fetch
 * shape produces zero tombstones, because a rule that is safe on invented data
 * and wrong on real ids is the interesting case: MySQL hands back numbers and
 * PostgREST hands back strings, and `new Set([1,2]).has("1")` is false.
 *
 * Usage: npm run eval:deletions
 */

import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { planDeletionReconcile, UnsafeDeletionReconcile } from "../scripts/reconcile-deletions.mjs";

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

let passed = 0;
let failed = 0;
function check(name, ok, detail) {
  if (ok) {
    passed++;
    console.log("  PASS  " + name);
  } else {
    failed++;
    console.log("  FAIL  " + name + (detail ? " — " + detail : ""));
  }
}
function refuses(name, fn) {
  try {
    fn();
    check(name, false, "it returned a plan instead of refusing");
  } catch (e) {
    check(name, e instanceof UnsafeDeletionReconcile, `threw ${e.constructor.name}: ${e.message}`);
  }
}

const rows = (...ids) =>
  ids.map((v, i) => ({
    id: `local-${i}`,
    source_id: v,
    source_deleted_at: null,
  }));

console.log("\nThe guards — each must REFUSE, not return an empty plan\n");

refuses("a partial fetch is refused outright", () =>
  planDeletionReconcile({ sourceIds: [1], localRows: rows(1, 2, 3), fetchWasComplete: false })
);

refuses("an empty source is never a mass deletion", () =>
  planDeletionReconcile({ sourceIds: [], localRows: rows(1, 2, 3), fetchWasComplete: true })
);

refuses("a drop above the threshold needs a human", () =>
  planDeletionReconcile({
    sourceIds: [1],
    localRows: rows(1, 2, 3, 4, 5, 6, 7, 8, 9, 10),
    fetchWasComplete: true,
  })
);

check(
  "…and goes through with the explicit override",
  planDeletionReconcile({
    sourceIds: [1],
    localRows: rows(1, 2, 3, 4, 5, 6, 7, 8, 9, 10),
    fetchWasComplete: true,
    allowMassDelete: true,
  }).toMark.length === 9
);

console.log("\nThe decisions\n");

const one = planDeletionReconcile({
  sourceIds: [1, 2, 3],
  localRows: rows(1, 2, 3, 4),
  fetchWasComplete: true,
  massDeleteRatio: 0.5,
});
check("a row absent from the source is marked", one.toMark.length === 1 && one.toMark[0].source_id === 4);
check("rows still present are left alone", one.toMark.every((r) => r.source_id !== 1));

const revived = planDeletionReconcile({
  sourceIds: [1, 2],
  localRows: [
    { id: "a", source_id: 1, source_deleted_at: "2026-08-01T00:00:00Z" },
    { id: "b", source_id: 2, source_deleted_at: null },
  ],
  fetchWasComplete: true,
});
check("a record that came back has its tombstone cleared", revived.toUnmark.length === 1 && revived.toUnmark[0].id === "a");
check("…and is not also marked", revived.toMark.length === 0);

const already = planDeletionReconcile({
  sourceIds: [1],
  localRows: [{ id: "a", source_id: 9, source_deleted_at: "2026-08-01T00:00:00Z" }],
  fetchWasComplete: true,
  massDeleteRatio: 1,
});
check("an already-marked absent row is not re-marked", already.toMark.length === 0);

const seeded = planDeletionReconcile({
  sourceIds: [1],
  localRows: [
    { id: "a", source_id: 1, source_deleted_at: null },
    { id: "seed", source_id: null, source_deleted_at: null },
  ],
  fetchWasComplete: true,
});
check("a row with no source id is never a candidate", seeded.toMark.length === 0 && seeded.skippedNoSourceId === 1);

/**
 * THE ONE THAT MATTERS. MySQL returns `id` as a NUMBER; PostgREST returns
 * `laravel_maintenance_id` as a STRING for a bigint. `new Set([1]).has("1")` is
 * false, so a version comparing them raw would find NOTHING present and mark
 * every contract in the database as deleted — passing every test above, because
 * invented fixtures use one type on both sides.
 */
const mixed = planDeletionReconcile({
  sourceIds: [1, 2, 3],
  localRows: [
    { id: "a", source_id: "1", source_deleted_at: null },
    { id: "b", source_id: "2", source_deleted_at: null },
    { id: "c", source_id: "3", source_deleted_at: null },
  ],
  fetchWasComplete: true,
});
check("number ids from MySQL match string ids from PostgREST", mixed.toMark.length === 0, `${mixed.toMark.length} would have been tombstoned`);

console.log("\nAgainst the live database\n");

const env = loadEnvLocal();
if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
  console.log("  SKIP  no Supabase credentials; the live section did not run");
} else {
  const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }) },
  });

  const all = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from("maintenance_plans")
      .select("id, laravel_maintenance_id, source_deleted_at")
      .order("id", { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error("reading maintenance_plans: " + error.message);
    all.push(...data);
    if (data.length < 1000) break;
  }
  const local = all.map((r) => ({
    id: r.id,
    source_id: r.laravel_maintenance_id,
    source_deleted_at: r.source_deleted_at,
  }));

  // Simulate the sync seeing exactly what we already hold — the correct
  // outcome of any run where nothing has been deleted in the portal.
  const sourceIds = local.map((r) => r.source_id).filter((v) => v != null);
  const live = planDeletionReconcile({ sourceIds, localRows: local, fetchWasComplete: true });
  console.log(`  ${local.length} maintenance_plans, ${sourceIds.length} carrying a laravel id`);
  check("a no-change run marks nothing", live.toMark.length === 0, `${live.toMark.length} would be tombstoned`);
  check("the seed fixture is skipped rather than marked", live.skippedNoSourceId === local.length - sourceIds.length);

  // And the shape that proves it can still detect a real one.
  const minusOne = sourceIds.slice(1);
  const detects = planDeletionReconcile({
    sourceIds: minusOne,
    localRows: local,
    fetchWasComplete: true,
  });
  check("removing one record from the source marks exactly one", detects.toMark.length === 1);
}

console.log("\n" + passed + " passed, " + failed + " failed\n");
process.exit(failed ? 1 : 0);
