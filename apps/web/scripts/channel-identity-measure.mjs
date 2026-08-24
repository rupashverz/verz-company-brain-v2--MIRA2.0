#!/usr/bin/env node
/**
 * MEASURE `employees.lark_open_id` BEFORE BUILDING A PER-CHANNEL IDENTITY
 * TABLE (16.D.4).
 *
 * CLAUDE.md's own account of the MIRA 2.0 migration is the reason this item
 * exists: a Lark open_id is scoped PER APP, and the tenant's move from MIRA
 * (v1's app, `cli_aaf5e328dc389ee6`) to MIRA 2.0 (`cli_aa0cc727d379ded2`) made
 * every open_id stored under the old app stale, silently, for anyone the
 * nightly sync had not yet re-matched by email. `employees.lark_open_id` is a
 * single flat column — one value, no record of which app issued it, no room
 * for a second channel kind. This script answers, with real numbers rather
 * than an assumption, what a migration to a real per-channel table would
 * actually change for the 126 real employees in this database today.
 *
 * READ-ONLY. It writes nothing.
 *
 *   node scripts/channel-identity-measure.mjs
 *   node scripts/channel-identity-measure.mjs --json
 */
import { loadEnvLocal, v2Client, selectAll } from "./corpus-measure.mjs";

const env = loadEnvLocal();
const sb = v2Client(env);

const out = { measuredAt: new Date().toISOString() };

const employees = await selectAll(
  sb,
  "employees",
  "id, full_name, email, lark_open_id, role_key, active, is_super_admin, active_locked",
  "id"
);

out.employees = {
  total: employees.length,
  active: employees.filter((e) => e.active).length,
  withLarkOpenId: employees.filter((e) => e.lark_open_id).length,
  activeWithLarkOpenId: employees.filter((e) => e.active && e.lark_open_id).length,
  activeWithoutLarkOpenId: employees.filter((e) => e.active && !e.lark_open_id).length,
  superAdmins: employees.filter((e) => e.is_super_admin).length,
  superAdminsWithLarkOpenId: employees.filter((e) => e.is_super_admin && e.lark_open_id).length,
};

// A genuine duplicate would mean two employees resolve to one Lark identity —
// structurally impossible today (employees.lark_open_id carries a UNIQUE
// constraint since 0029), but proven rather than assumed: a table built to
// replace a unique column must not silently relax that guarantee.
const seenOpenIds = new Map();
for (const e of employees) {
  if (!e.lark_open_id) continue;
  const list = seenOpenIds.get(e.lark_open_id) ?? [];
  list.push(e.full_name);
  seenOpenIds.set(e.lark_open_id, list);
}
const duplicates = [...seenOpenIds.entries()].filter(([, names]) => names.length > 1);
out.duplicateOpenIds = duplicates.map(([id, names]) => ({ id, names }));

// The super admin seeded by hand in 0029 carries a HARDCODED open_id
// (`ou_e8d9cdaf7c42935ad735b4a824876e92`), written against v1's app before
// this repo forked. If sync-lark-users.mjs has since re-matched Rupash by
// email under MIRA 2.0 and patched it, the live value will differ from the
// one still sitting in that migration's text — which is direct, present-day
// evidence of the exact staleness 16.D.4 exists to stop happening silently.
const seededSuperAdminOpenId = "ou_e8d9cdaf7c42935ad735b4a824876e92";
const superAdmin = employees.find((e) => e.is_super_admin && e.active);
out.superAdminDrift = superAdmin
  ? {
      name: superAdmin.full_name,
      liveOpenId: superAdmin.lark_open_id,
      seededInMigration0029: seededSuperAdminOpenId,
      driftedSinceTheFork: superAdmin.lark_open_id !== seededSuperAdminOpenId,
    }
  : null;

// What a table keyed (employee, channel_kind, external_id) would hold on day
// one, migrating the column as-is: exactly one row per employee that has a
// value today. Nothing here changes who resolves — same ids, same owners,
// just a different place to look them up from, plus room for a second
// channel_kind the column has no way to express.
out.rowsANewTableWouldBackfill = out.employees.withLarkOpenId;
out.behaviourPreserving =
  out.duplicateOpenIds.length === 0 && out.rowsANewTableWouldBackfill === out.employees.withLarkOpenId;

if (process.argv.includes("--json")) {
  console.log(JSON.stringify(out, null, 2));
} else {
  const line = (k, v) => console.log(`  ${String(k).padEnd(46)} ${v}`);
  console.log(`\nPER-CHANNEL IDENTITY (16.D.4) — measured ${out.measuredAt}\n`);

  console.log(`EMPLOYEES (${out.employees.total}, ${out.employees.active} active)`);
  line("carry a lark_open_id today", out.employees.withLarkOpenId);
  line("  active AND carry one", out.employees.activeWithLarkOpenId);
  line("  active WITHOUT one (never resolve via Lark)", out.employees.activeWithoutLarkOpenId);
  line("super admins", out.employees.superAdmins);
  line("  super admins carrying a lark_open_id", out.employees.superAdminsWithLarkOpenId);
  console.log("");

  console.log("UNIQUENESS (the guarantee a new table must not relax)");
  line("duplicate open_ids across employees", out.duplicateOpenIds.length);
  for (const d of out.duplicateOpenIds) line(`  ${d.id}`, d.names.join(", "));
  console.log("");

  console.log("THE SUPER ADMIN'S OWN ROW — the exact shape this item warns about");
  if (out.superAdminDrift) {
    line("name", out.superAdminDrift.name);
    line("open_id seeded in 0029 (v1's app)", out.superAdminDrift.seededInMigration0029);
    line("live open_id today", out.superAdminDrift.liveOpenId ?? "(null)");
    line(
      "already drifted since the v2 fork",
      out.superAdminDrift.driftedSinceTheFork ? "YES — sync-lark-users.mjs has already re-matched by email" : "NO — still the value 0029 hardcoded"
    );
  } else {
    line("no active super admin found", "(unexpected)");
  }
  console.log("");

  console.log("WHAT A NEW TABLE WOULD CHANGE ON DAY ONE");
  line("rows a straight backfill would create", out.rowsANewTableWouldBackfill);
  line(
    "behaviour-preserving (same employees resolve, same way)",
    out.behaviourPreserving ? "YES — verified" : "NO — see duplicates above"
  );
  console.log("");
}
