#!/usr/bin/env node
/**
 * Money redaction — NOTHING commercial survives, ANYWHERE in the object.
 *
 * WHY THE ASSERTION IS "ANYWHERE" AND NOT A LIST OF KEYS
 *
 * The first redactor named the keys it cleaned — `maintenance_plans` and
 * `service_lines` — which reads as complete, because those are the two tables
 * that hold a price. `client_360` also returns `domains`, `hosting`, `ssl` and
 * `cdn`: `byType()` filters holding the SAME row objects as `service_lines`.
 * Redaction returned shallow copies, so rewriting `service_lines` left those
 * four arrays pointing at the originals, `price` and all. Someone without the
 * Money capability got line prices back underneath a note saying commercial
 * values had been removed.
 *
 * A test that checked the same four keys the code checked would have passed.
 * So this walks the whole returned structure and fails on a money field found
 * at any depth, under any key — the response shape is allowed to grow, and the
 * guarantee is not allowed to be re-enumerated by hand every time it does.
 *
 * MONEY_FIELDS is IMPORTED, never re-listed here. Two copies of "what counts
 * as commercial" is the drift this repo keeps re-learning (see the eval-suite
 * note in CLAUDE.md).
 *
 * Runs the REAL client_360 query against the LIVE database, not a fixture: the
 * defect lived in the seam between what client360.ts returns and what redact.ts
 * knew about, and a hand-built object is exactly the thing that cannot show
 * that seam. The live section asserts the UNREDACTED record really does carry
 * prices in those buckets first — an empty check corroborates nothing (CP8),
 * and a redaction test on a client with no priced lines passes vacuously.
 *
 * Usage: npm run eval:money
 */

import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { redactMoney, MONEY_FIELDS } from "../lib/brain/redact.ts";
import { getClient360 } from "../lib/brain/client360.ts";
import { getWebsite360 } from "../lib/brain/website360.ts";

function loadEnvLocal() {
  const env = { ...process.env };
  try {
    for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m && !env[m[1]]) env[m[1]] = m[2].trim();
    }
  } catch {
    // No .env.local — fall back to the real environment.
  }
  return env;
}

/** Every path at which a money field survives. Empty means clean. */
function moneyPaths(value, path = "$", found = []) {
  if (Array.isArray(value)) {
    value.forEach((v, i) => moneyPaths(v, path + "[" + i + "]", found));
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (MONEY_FIELDS.includes(k)) found.push(path + "." + k);
      moneyPaths(v, path + "." + k, found);
    }
  }
  return found;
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

async function main() {
  const env = loadEnvLocal();

  console.log("\nStructural cases\n");

  // 1. The exact defect: one row object, referenced from two arrays.
  const sharedRow = { id: "sl-1", line_type: "hosting", price: 480, status: "Active" };
  const aliased = {
    service_lines: [sharedRow],
    hosting: [sharedRow],
    domains: [],
    ssl: [],
    cdn: [],
  };
  const aliasedOut = redactMoney(aliased, false).data;
  check(
    "a row shared between service_lines and a byType bucket is stripped in both",
    moneyPaths(aliasedOut).length === 0,
    moneyPaths(aliasedOut).join(", ")
  );

  // 2. The input object is not mutated — callers may still hold it.
  check("the input object is left untouched", sharedRow.price === 480, "price is now " + sharedRow.price);

  // 3. Depth, and a key nobody has added yet.
  const nested = {
    summary: { commercials: { contract_value: 12000 } },
    some_future_bucket: [{ renewal_rate_amount: 90, deeper: [{ price: 5 }] }],
  };
  check(
    "money is stripped at any depth and under any key",
    moneyPaths(redactMoney(nested, false).data).length === 0
  );

  // 4. Service credits are operational, not commercial — they must survive.
  const withHours = {
    maintenance_plans: [
      { man_hours: 10, used_man_hours: 4, bal_man_hours: 6, credit_type: "paid", contract_value: 5000 },
    ],
  };
  const hoursOut = redactMoney(withHours, false).data.maintenance_plans[0];
  check(
    "service-credit hours and credit_type survive redaction",
    hoursOut.man_hours === 10 &&
      hoursOut.used_man_hours === 4 &&
      hoursOut.bal_man_hours === 6 &&
      hoursOut.credit_type === "paid" &&
      !("contract_value" in hoursOut)
  );

  // 5. canSeeMoney true changes nothing at all, by identity.
  const untouched = redactMoney(aliased, true);
  check(
    "canSeeMoney true returns the same object and no note",
    untouched.data === aliased && untouched.note === null
  );

  console.log("\nLive database\n");

  const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }) },
  });

  // A real client whose DOMAIN or HOSTING lines carry a price — the buckets
  // that leaked. PostgREST returns an error rather than a partial result on a
  // bad column name, and an unchecked error reads as "no rows", so it is
  // checked (CLAUDE.md, four bugs in one day).
  /**
   * THE LINE MUST BE LIVE, AND THE PICK MUST BE DETERMINISTIC.
   *
   * This asked for any priced domain/hosting line and took the first row of an
   * UNORDERED query. Both halves went wrong once 0067 landed: a line deleted at
   * source is routed to `service_lines_removed_from_lark`, NOT into the
   * `domains`/`hosting` buckets this eval is about, so picking one gives a
   * client with no priced bucket line and the CP8 pre-condition correctly
   * refuses. 43 of the 200 rows sampled are deleted, so it failed about one run
   * in five — and being unordered, it failed on a DIFFERENT client each time,
   * which reads as a random flake rather than a fixable bug.
   *
   * The pre-condition did its job: it refused to let the redaction check below
   * pass vacuously against a client with nothing to strip. That is the whole
   * point of CP8 and it is why this surfaced as a failure rather than as a
   * silent green tick.
   */
  const { data: priced, error: pricedError } = await supabase
    .from("service_lines")
    .select("client_id, line_type, price")
    .in("line_type", ["domain", "hosting"])
    .not("price", "is", null)
    .not("client_id", "is", null)
    .is("source_deleted_at", null)
    .order("client_id", { ascending: true })
    .limit(200);

  if (pricedError) throw new Error("service_lines lookup failed: " + pricedError.message);
  if (!priced || !priced.length) {
    throw new Error("No priced domain/hosting service line found — this eval would prove nothing.");
  }

  const clientId = priced[0].client_id;
  const record = await getClient360(supabase, clientId);
  if (!record) throw new Error("client_360 returned nothing for " + clientId);

  const before = moneyPaths(redactMoney(record, true).data);
  const bucketPaths = before.filter((p) => /^\$\.(domains|hosting|ssl|cdn)\[/.test(p));
  console.log(
    "  client " + clientId + " (" + (record.client && record.client.name) + "): " +
      before.length + " money fields unredacted, " + bucketPaths.length +
      " of them in domains/hosting/ssl/cdn"
  );

  // The pre-condition. Without it the next check can pass on an empty record.
  check(
    "the unredacted record really does carry money in the byType buckets",
    bucketPaths.length > 0,
    "this client has no priced bucket line, so the redaction check below proves nothing"
  );

  const redacted = redactMoney(record, false);
  const after = moneyPaths(redacted.data);
  check("no money field survives anywhere in the redacted record", after.length === 0, after.join(", "));

  check("a note is returned so the answer can say values were removed", typeof redacted.note === "string");

  // Redaction must remove FIELDS, not rows: hiding a price by dropping the
  // hosting line would satisfy the check above and be a worse lie.
  const shapeKept = [
    "service_lines",
    "service_lines_removed_from_lark",
    "domains",
    "hosting",
    "ssl",
    "cdn",
    "maintenance_plans",
  ].every(
    (k) => (redacted.data[k] || []).length === (record[k] || []).length
  );
  check("every row is still present — fields removed, not records", shapeKept);

  check("the live record passed in was not mutated", moneyPaths(record).length === before.length);

  // A line deleted in Lark (migration 0067) comes back under its own key and
  // still carries the price it was charged at. Checked on a client that has
  // one, rather than assumed from the walk: 0067 landed while this eval was
  // being written and is exactly the kind of new key the old redactor needed
  // telling about.
  const { data: deleted, error: deletedError } = await supabase
    .from("service_lines")
    .select("client_id, price")
    .not("source_deleted_at", "is", null)
    .not("price", "is", null)
    .not("client_id", "is", null)
    .limit(1);
  if (deletedError) throw new Error("deleted-line lookup failed: " + deletedError.message);

  if (!deleted || !deleted.length) {
    // Said out loud rather than passed silently — nothing was verified here.
    console.log("  SKIP  no client has a priced Lark-deleted line yet; 0067's key was not exercised");
  } else {
    const histRecord = await getClient360(supabase, deleted[0].client_id);
    const histBefore = moneyPaths(redactMoney(histRecord, true).data).filter((p) =>
      p.startsWith("$.service_lines_removed_from_lark[")
    );
    check(
      "the Lark-deleted bucket really carries money before redaction",
      histBefore.length > 0,
      "nothing to strip, so the next check proves nothing"
    );
    check(
      "a price on a Lark-deleted line is redacted too",
      moneyPaths(redactMoney(histRecord, false).data).length === 0
    );
  }

  // ---- website_360 (roadmap §14) ----------------------------------------
  //
  // A SECOND RESULT SHAPE MEANS A SECOND CHANCE TO LEAK, and this one has the
  // exact structure that leaked before: `domains` / `hosting` / `ssl` / `cdn`
  // are byType filters holding the SAME row objects as the array they came
  // from, plus `maintenance` rows carrying contract_value. That is the shared-
  // reference case the WeakSet version got wrong and the memo fixed, so it is
  // asserted here rather than assumed to be covered because the walk is generic.
  //
  // Its `coverage.hours_remaining` must SURVIVE. Service credits are
  // deliberately not commercial — Rupash: "service credits balances can be
  // visible to staffs as those are not sensitive data" — and a redactor that
  // over-removes is its own failure, taking from the support agent the one
  // number they needed.
  const { data: pricedSite, error: pricedSiteError } = await supabase
    .from("maintenance_plans")
    .select("website_id, contract_value")
    .not("website_id", "is", null)
    .not("contract_value", "is", null)
    .limit(1);
  if (pricedSiteError) throw new Error("priced-website lookup failed: " + pricedSiteError.message);

  if (!pricedSite?.length) {
    console.log("  SKIP  no website has a priced maintenance plan; website_360 was not exercised");
  } else {
    const siteRecord = await getWebsite360(supabase, pricedSite[0].website_id);
    check(
      "website_360 really carries money before redaction",
      moneyPaths(redactMoney(siteRecord, true).data).length > 0,
      "nothing to strip, so the next check proves nothing (CP8)"
    );
    const siteRedacted = redactMoney(siteRecord, false);
    check("no money field survives anywhere in website_360", moneyPaths(siteRedacted.data).length === 0);
    check(
      "hours_remaining SURVIVES redaction — operational, not commercial",
      siteRedacted.data.coverage?.hours_remaining === siteRecord.coverage.hours_remaining
    );
    check(
      "website_360 rows are kept, not dropped",
      (siteRedacted.data.maintenance || []).length === siteRecord.maintenance.length
    );
  }

  console.log("\n" + passed + " passed, " + failed + " failed\n");
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
