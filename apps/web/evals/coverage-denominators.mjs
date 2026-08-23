#!/usr/bin/env node
/**
 * COVERAGE TRAVELS WITH EVERY AGGREGATE — no total reaches a caller without the
 * denominator it was computed over (roadmap 16.A.9).
 *
 * ── WHY THE ASSERTION IS A WALK ─────────────────────────────────────────────
 *
 * A test that listed the aggregates this codebase produces today —
 * `summary.recorded_value.service_lines`, `.maintenance_all`,
 * `.maintenance_active` — would pass against the bug. The bug is not that a
 * known total lacks its denominator; it is that a total can be ADDED anywhere
 * in a response shape that grows, and arrive bare. That is the same mistake as
 * the redactor that named `maintenance_plans` and `service_lines` and let
 * prices out through `hosting`, and `npm run eval:money` exists because a test
 * enumerating those four buckets would have passed.
 *
 * So this walks the whole returned structure and asserts two things about
 * anything it finds, at any depth, under any key:
 *
 *   1. every covered total is COMPLETE — it carries `rows`, `with_value` and
 *      `without_value`, and they are internally consistent;
 *   2. no BARE money total exists outside one. The forbidden names are derived
 *      from MONEY_FIELDS rather than listed, so a money column added tomorrow
 *      brings its own forbidden `total_*` / `*_total` forms with it.
 *
 * ── AND ONE ASSERTION THAT IS NOT STRUCTURAL, DELIBERATELY ──────────────────
 *
 * Both checks above pass on an aggregate whose denominator is the POPULATED
 * SUBSET — `rows === with_value`, `without_value === 0`, perfectly consistent
 * and perfectly wrong. That is the actual defect. It can only be caught against
 * data known to be mixed, so the fixture client is chosen by first proving from
 * the raw tables that it has both priced and unpriced lines, and both a real
 * and a missing contract value. Assert the pre-condition, then assert the
 * claim — CP8, an empty row cannot corroborate.
 *
 * ── PROVING IT CAN FAIL ─────────────────────────────────────────────────────
 *
 *   node evals/coverage-denominators.mjs --seed=bare-total
 *   node evals/coverage-denominators.mjs --seed=subset-denominator
 *   node evals/coverage-denominators.mjs --seed=leaky-redaction
 *
 * Each injects one defect into the live result and must turn this suite red. A
 * suite nobody has watched fail is a suite nobody knows works.
 *
 * Usage: node evals/coverage-denominators.mjs
 */

import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { coveredTotal, redactMoney, MONEY_FIELDS } from "../lib/brain/redact.ts";
import { getClient360 } from "../lib/brain/client360.ts";
import { getWebsite360 } from "../lib/brain/website360.ts";
import { summariseToolResult } from "../lib/brain/trace.ts";

const SEED = (process.argv.find((a) => a.startsWith("--seed=")) ?? "").slice(7);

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

/* ── The two walks ───────────────────────────────────────────────────────── */

/** Every covered aggregate in the structure, with the path it was found at. */
function findAggregates(value, path = "$", out = [], seen = new Set()) {
  if (value === null || typeof value !== "object") return out;
  if (seen.has(value)) return out;
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((v, i) => findAggregates(v, path + "[" + i + "]", out, seen));
    return out;
  }
  if (value.aggregate === "covered") {
    out.push({ path, agg: value });
    return out;
  }
  for (const [k, v] of Object.entries(value)) findAggregates(v, path + "." + k, out, seen);
  return out;
}

/**
 * Names that can only ever be a money TOTAL.
 *
 * DERIVED FROM MONEY_FIELDS, not typed out — the one imported list of what
 * counts as commercial produces the forbidden aggregate names for each of its
 * members, so `renewal_rate_amount` arriving in MONEY_FIELDS tomorrow brings
 * `total_renewal_rate_amount` and friends with it at no cost.
 *
 * The generic tail (`total`, `sum`, `subtotal`, …) is what catches a total
 * nobody named after a column at all — which is how one usually arrives.
 * Deliberately does NOT include the bare `*_value` / `*_price` shapes, because
 * `contract_value` and `price` are legitimate PER-ROW columns; a row carrying
 * its own price is data, and redaction already governs it.
 */
const FORBIDDEN_TOTAL_KEYS = new Set(
  [
    ...MONEY_FIELDS.flatMap((f) => [
      "total_" + f,
      f + "_total",
      "sum_" + f,
      f + "_sum",
      "total_" + f + "s",
      f + "s_total",
    ]),
    "total",
    "sum",
    "subtotal",
    "grand_total",
    "total_value",
    "value_total",
    "total_amount",
    "amount_total",
    "total_price",
    "price_total",
    "total_revenue",
    "revenue",
  ].map((s) => s.toLowerCase())
);

/**
 * Every bare money total sitting outside a covered aggregate.
 *
 * A covered aggregate's own `total` is skipped BY DESCENT — the walk stops at
 * the aggregate, so its fields are never examined. That is the whole
 * distinction being tested: the same number is fine inside the object that
 * carries the denominator and forbidden anywhere else.
 */
function findBareTotals(value, path = "$", out = [], seen = new Set()) {
  if (value === null || typeof value !== "object") return out;
  if (seen.has(value)) return out;
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((v, i) => findBareTotals(v, path + "[" + i + "]", out, seen));
    return out;
  }
  if (value.aggregate === "covered") return out;
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === "number" && FORBIDDEN_TOTAL_KEYS.has(k.toLowerCase())) {
      out.push(path + "." + k + " = " + v);
    }
    findBareTotals(v, path + "." + k, out, seen);
  }
  return out;
}

/** Money fields surviving anywhere — the eval:money walk, reused here. */
function moneyPaths(value, path = "$", found = [], seen = new Set()) {
  if (value === null || typeof value !== "object") return found;
  if (seen.has(value)) return found;
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((v, i) => moneyPaths(v, path + "[" + i + "]", found, seen));
    return found;
  }
  for (const [k, v] of Object.entries(value)) {
    if (MONEY_FIELDS.includes(k)) found.push(path + "." + k);
    moneyPaths(v, path + "." + k, found, seen);
  }
  return found;
}

function wellFormed(agg) {
  const problems = [];
  for (const k of ["of_what", "rows", "with_value", "without_value", "note"]) {
    if (!(k in agg)) problems.push("missing " + k);
  }
  if (typeof agg.rows !== "number") problems.push("rows is not a number");
  if (typeof agg.with_value !== "number") problems.push("with_value is not a number");
  if (typeof agg.without_value !== "number") problems.push("without_value is not a number");
  if (agg.with_value > agg.rows) problems.push("with_value > rows");
  if (agg.rows - agg.with_value !== agg.without_value) problems.push("without_value != rows - with_value");
  if (typeof agg.of_what !== "string" || !agg.of_what.trim()) problems.push("of_what is empty");
  if (typeof agg.note !== "string" || !agg.note.trim()) problems.push("note is empty");
  // A total present with nothing behind it is the CP8 shape wearing a currency.
  if (agg.with_value === 0 && typeof agg.total === "number") problems.push("a total over zero contributors");
  return problems;
}

/* ── Paginated read; a plain .select() caps at 1000 silently ─────────────── */
async function fetchAll(supabase, table, columns, tweak = (q) => q) {
  const out = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await tweak(supabase.from(table).select(columns)).range(from, from + PAGE - 1);
    if (error) throw new Error(table + ": " + error.message);
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

async function main() {
  const env = loadEnvLocal();
  const url = env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const ref = (url.match(/https:\/\/([a-z0-9]+)\.supabase\.co/) ?? [])[1];
  if (ref !== "jevlmkmfchxuwpuehmgy") {
    console.error("REFUSING: not v2 (ref=" + ref + ")");
    process.exit(2);
  }
  if (SEED) console.log("\n!! SEEDED DEFECT: " + SEED + " — this run is EXPECTED to fail\n");

  console.log("\nThe primitive\n");

  const mixed = coveredTotal("test lines", [{ price: 10 }, { price: 30 }, { price: null }, {}], "price");
  check(
    "a mixed set reports the population, not the contributors",
    mixed.rows === 4 && mixed.with_value === 2 && mixed.without_value === 2 && mixed.total === 40,
    JSON.stringify(mixed)
  );
  check("the note carries the coverage in words", /2 of 4/.test(mixed.note), mixed.note);

  const empty = coveredTotal("test lines", [], "price");
  check(
    "an aggregate over ZERO rows still reports its zero denominator",
    empty.rows === 0 && empty.with_value === 0 && empty.without_value === 0 && empty.total === null,
    JSON.stringify(empty)
  );

  const noneP = coveredTotal("test lines", [{ price: null }, {}, { price: undefined }], "price");
  check(
    "rows with no figure at all give a NULL total, never 0",
    noneP.rows === 3 && noneP.with_value === 0 && noneP.total === null && /not the same as nothing being charged/.test(noneP.note),
    JSON.stringify(noneP)
  );

  const zeroes = coveredTotal("test plans", [{ contract_value: 0 }, { contract_value: 500 }], "contract_value");
  check(
    "a stored ZERO counts as no figure (migration 0091's rule, one place)",
    zeroes.rows === 2 && zeroes.with_value === 1 && zeroes.total === 500,
    JSON.stringify(zeroes)
  );

  const mixedCur = coveredTotal(
    "test lines",
    [{ price: 10, currency: "SGD" }, { price: 20, currency: "USD" }],
    "price"
  );
  check(
    "two currencies are NOT added together",
    mixedCur.total === null && mixedCur.currency === "mixed" && mixedCur.rows === 2 && mixedCur.with_value === 2,
    JSON.stringify(mixedCur)
  );

  console.log("\nThe walks, on hand-built shapes\n");

  check(
    "the aggregate walk finds one nested three deep under an unknown key",
    findAggregates({ a: { b: { some_future_key: [coveredTotal("x", [{ price: 1 }], "price")] } } }).length === 1
  );
  check(
    "the bare-total walk flags a total nobody named after a column",
    findBareTotals({ summary: { deeper: { total: 17264 } } }).length === 1
  );
  check(
    "the bare-total walk flags a total named after a money column",
    findBareTotals({ x: [{ price_total: 99 }] }).length === 1
  );
  check(
    "the same number INSIDE a covered aggregate is not flagged",
    findBareTotals({ v: coveredTotal("x", [{ price: 17264 }], "price") }).length === 0
  );
  check(
    "a per-row price is not mistaken for a total",
    findBareTotals({ service_lines: [{ price: 480, contract_value: 900 }] }).length === 0
  );

  console.log("\nLive database — the fixture must be MIXED before anything is asserted (CP8)\n");

  const supabase = createClient(url, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }) },
  });

  // Pick the fixture from the RAW tables, deterministically: the lowest
  // client_id that has both a priced and an unpriced live service line, and
  // both a real and a missing contract value. Unordered `.limit(1)` is how the
  // money eval came to fail on a different client every fifth run.
  const rawLines = await fetchAll(supabase, "service_lines", "client_id, price, source_deleted_at");
  const rawPlans = await fetchAll(supabase, "maintenance_plans", "client_id, contract_value");
  const lineMix = new Map();
  for (const l of rawLines) {
    if (!l.client_id || l.source_deleted_at) continue;
    if (!lineMix.has(l.client_id)) lineMix.set(l.client_id, { priced: 0, unpriced: 0 });
    const e = lineMix.get(l.client_id);
    if (l.price != null && Number(l.price) !== 0) e.priced++;
    else e.unpriced++;
  }
  const planMix = new Map();
  for (const p of rawPlans) {
    if (!p.client_id) continue;
    if (!planMix.has(p.client_id)) planMix.set(p.client_id, { real: 0, absent: 0 });
    const e = planMix.get(p.client_id);
    if (p.contract_value != null && Number(p.contract_value) !== 0) e.real++;
    else e.absent++;
  }
  const candidates = [...lineMix.entries()]
    .filter(([id, v]) => v.priced > 0 && v.unpriced > 0 && planMix.get(id)?.real > 0 && planMix.get(id)?.absent > 0)
    .map(([id]) => id)
    .sort();

  check(
    "a client exists with BOTH priced and unpriced lines AND both a real and a missing contract value",
    candidates.length > 0,
    "without one, every check below would pass vacuously"
  );
  if (!candidates.length) {
    console.log("\n" + passed + " passed, " + failed + " failed\n");
    process.exit(1);
  }

  const clientId = candidates[0];
  const expectedLines = lineMix.get(clientId);
  const expectedPlans = planMix.get(clientId);
  console.log(
    "  fixture " + clientId + " — raw tables say " + expectedLines.priced + " priced / " +
      expectedLines.unpriced + " unpriced live lines, " + expectedPlans.real + " real / " +
      expectedPlans.absent + " missing contract values"
  );

  let record = await getClient360(supabase, clientId);
  if (!record) throw new Error("client_360 returned nothing for " + clientId);

  if (SEED === "bare-total") {
    // The defect as it usually arrives: somebody adds the sum they needed.
    record.summary.total_price = 17264;
  }
  if (SEED === "subset-denominator") {
    // The defect the roadmap describes: a denominator that is the populated
    // subset. Internally consistent, and wrong.
    for (const { agg } of findAggregates(record)) {
      agg.rows = agg.with_value;
      agg.without_value = 0;
    }
  }

  console.log("\nAs a MONEY-CAPABLE asker\n");

  const asAdmin = redactMoney(record, true);
  const adminAggs = findAggregates(asAdmin.data);
  check("client_360 carries covered totals at all", adminAggs.length > 0);
  console.log("  aggregates found: " + adminAggs.map((a) => a.path).join(", "));
  for (const { path, agg } of adminAggs) {
    const problems = wellFormed(agg);
    check("well-formed: " + path, problems.length === 0, problems.join("; "));
  }
  const adminBare = findBareTotals(asAdmin.data);
  check("no bare money total anywhere in the result", adminBare.length === 0, adminBare.join(", "));

  const lineAgg = adminAggs.find((a) => a.path.endsWith(".service_lines"))?.agg;
  const planAgg = adminAggs.find((a) => a.path.endsWith(".maintenance_all"))?.agg;
  check(
    "the service-line denominator is the WHOLE population, matching the raw tables",
    !!lineAgg &&
      lineAgg.rows === expectedLines.priced + expectedLines.unpriced &&
      lineAgg.with_value === expectedLines.priced,
    lineAgg ? JSON.stringify({ got: [lineAgg.with_value, lineAgg.rows], raw: expectedLines }) : "no aggregate"
  );
  check(
    "the unpriced lines are REPORTED, not silently dropped from the denominator",
    !!lineAgg && lineAgg.without_value === expectedLines.unpriced,
    lineAgg ? "without_value=" + lineAgg.without_value + " raw=" + expectedLines.unpriced : "no aggregate"
  );
  check(
    "the contract-value denominator counts every plan, including those with none",
    !!planAgg &&
      planAgg.rows === expectedPlans.real + expectedPlans.absent &&
      planAgg.with_value === expectedPlans.real,
    planAgg ? JSON.stringify({ got: [planAgg.with_value, planAgg.rows], raw: expectedPlans }) : "no aggregate"
  );

  console.log("\n  --- what a Money-capable asker actually receives ---");
  console.log(JSON.stringify(asAdmin.data.summary.recorded_value, null, 2).split("\n").map((l) => "  " + l).join("\n"));

  console.log("\nAs an asker WITHOUT the Money capability\n");

  let asStaff = redactMoney(record, false);
  if (SEED === "leaky-redaction") {
    // The trap: a covered total copied through untouched, because `total` and
    // `currency` are not in MONEY_FIELDS and the generic walk has no reason to
    // touch them. This is the `hosting` leak of 2026-08-18 in a new shape.
    for (const { agg } of findAggregates(asStaff.data)) {
      const source = findAggregates(record).find((s) => s.agg.of_what === agg.of_what);
      if (source) {
        agg.total = source.agg.total;
        agg.currency = source.agg.currency;
      }
    }
  }
  const staffAggs = findAggregates(asStaff.data);

  check("the aggregates are still there — the object is not hidden wholesale", staffAggs.length === adminAggs.length);
  check(
    "no MONEY_FIELD survives anywhere (the eval:money guarantee still holds)",
    moneyPaths(asStaff.data).length === 0,
    moneyPaths(asStaff.data).join(", ")
  );
  check(
    "NO covered total keeps its amount",
    staffAggs.every((a) => !("total" in a.agg) && !("currency" in a.agg)),
    staffAggs
      .filter((a) => "total" in a.agg || "currency" in a.agg)
      .map((a) => a.path + " -> " + JSON.stringify({ total: a.agg.total, currency: a.agg.currency }))
      .join(", ")
  );
  check(
    "every withheld total says so, so its absence can never be read as zero",
    staffAggs.every((a) => a.agg.total_withheld === true)
  );
  check(
    "THE DENOMINATOR SURVIVES — rows, with_value and without_value are identical to the unredacted ones",
    staffAggs.every((a) => {
      const src = adminAggs.find((s) => s.path === a.path);
      return (
        src &&
        a.agg.rows === src.agg.rows &&
        a.agg.with_value === src.agg.with_value &&
        a.agg.without_value === src.agg.without_value
      );
    })
  );
  check(
    "the redacted note still states the coverage and forbids guessing the amount",
    staffAggs.every((a) => /WITHHELD/.test(a.agg.note) && /never state, estimate or infer/i.test(a.agg.note))
  );
  check("no bare money total appears in the redacted result either", findBareTotals(asStaff.data).length === 0);
  check(
    "the record passed in was not mutated by redaction",
    findAggregates(record).every((a) => "total" in a.agg)
  );

  console.log("\n  --- what an asker without Money actually receives ---");
  console.log(JSON.stringify(asStaff.data.summary.recorded_value, null, 2).split("\n").map((l) => "  " + l).join("\n"));

  console.log("\nThe 30-day renewal window — the figure roadmap 16.A.9 is named after\n");

  /**
   * THE WINDOW QUERY IS RESTATED HERE, and that is a deliberate compromise
   * rather than an oversight. `expiring_services` lives in `lib/brain/tools.ts`,
   * which imports through `@/` path aliases and therefore cannot be loaded by
   * raw Node — an eval that reached it would fail `npm run check:eval-imports`.
   *
   * What is asserted below is the CONTRACT, not the query: the same
   * `coveredTotal` the tool calls, over the same view and window, must report a
   * denominator larger than its contributor count on real data. If the tool's
   * own filter and this one ever diverge the numbers move together, because
   * both read `v_service_expiry`, which is the single place 0067 put that
   * filter for exactly this reason.
   */
  const window30 = await fetchAll(supabase, "v_service_expiry", "price, currency", (q) =>
    q.gte("days_until_expiry", 0).lte("days_until_expiry", 30)
  );
  const renewal = coveredTotal("service lines expiring in the next 30 days", window30, "price");
  console.log(
    "  " + renewal.with_value + " of " + renewal.rows + " lines priced, total " +
      renewal.total + " " + renewal.currency
  );
  check(
    "the live 30-day window really does contain unpriced lines",
    renewal.without_value > 0,
    "nothing unpriced today, so the assertion below proves nothing (CP8)"
  );
  check(
    "the renewal total is reported over the WHOLE window, not the priced subset",
    renewal.rows > renewal.with_value && renewal.rows === window30.length
  );
  check("its note names the coverage", new RegExp(renewal.with_value + " of " + renewal.rows).test(renewal.note), renewal.note);

  // The tool's payload shape, redacted. `expiring_services` and
  // `expiring_maintenance` returned raw `price` / `maintenance_value` to every
  // asker until this item — they are behind the `renewals` capability, which
  // `staff` holds (112 of 126 people) and which does not imply `client.money`.
  const toolShape = {
    window_days: 30,
    total_matching: 153,
    returned: 100,
    recorded_value: renewal,
    services: [{ domain: "example.com", price: 324, currency: "SGD", status: "Active" }],
  };
  const toolRedacted = redactMoney(toolShape, false);
  check(
    "an expiring_services-shaped payload loses BOTH the row prices and the total",
    moneyPaths(toolRedacted.data).length === 0 &&
      !("total" in findAggregates(toolRedacted.data)[0].agg),
    JSON.stringify(toolRedacted.data.services)
  );
  check(
    "and keeps the coverage counts",
    findAggregates(toolRedacted.data)[0].agg.rows === renewal.rows &&
      findAggregates(toolRedacted.data)[0].agg.with_value === renewal.with_value
  );

  console.log("\nThe trace line\n");

  const adminTrace = summariseToolResult("client_360", asAdmin.data);
  const staffTrace = summariseToolResult("client_360", asStaff.data);
  console.log("  money-capable: " + adminTrace.summary);
  console.log("  no money:      " + staffTrace.summary);
  check("the trace carries the coverage", /\[cov:/.test(adminTrace.summary), adminTrace.summary);
  check(
    "the trace shows a denominator beside every amount it shows",
    (adminTrace.summary.match(/over \d+\/\d+/g) ?? []).length === adminAggs.length,
    adminTrace.summary
  );
  check("a withheld amount is traced as withheld, with its coverage intact", /withheld over \d+\/\d+/.test(staffTrace.summary), staffTrace.summary);

  // find_client delegates to the client_360 case. The suffix is appended once
  // at the public boundary, so delegating must not stamp it on twice — which
  // it did in the first version of this change.
  const viaFindClient = summariseToolResult("find_client", {
    matched: { name: asAdmin.data.client?.name },
    ...asAdmin.data,
  });
  check(
    "find_client renders the coverage exactly once, not twice",
    (viaFindClient.summary.match(/\[cov:/g) ?? []).length === 1,
    viaFindClient.summary
  );

  // A tool with NO case in the switch still gets its coverage rendered, because
  // the suffix is appended at the boundary rather than written per case.
  const unknownTool = summariseToolResult("some_tool_added_next_month", {
    things: [1, 2, 3],
    recorded_value: coveredTotal("things", [{ price: 5 }, { price: null }], "price"),
  });
  check(
    "a tool with no summariser case still gets its coverage in the trace",
    /no summariser for/.test(unknownTool.summary) && /\[cov:/.test(unknownTool.summary),
    unknownTool.summary
  );

  console.log("\nwebsite_360 — the other money-bearing shape (16.A.12)\n");
  {
    /* Pick a website belonging to the same fixture client, so the money in it is
       the money we already proved exists. A website with no priced line would
       pass this vacuously. */
    const { data: sites, error: siteErr } = await supabase
      .from("websites")
      .select("id")
      .eq("client_id", clientId)
      .order("id")
      .limit(1);
    if (siteErr) throw new Error("websites: " + siteErr.message);

    if (!sites || sites.length === 0) {
      console.log("  NOT EXERCISED — the fixture client has no website row, so nothing was checked here.");
    } else {
      const site = await getWebsite360(supabase, sites[0].id);
      if (!site) {
        console.log("  NOT EXERCISED — website_360 returned nothing for " + sites[0].id + ".");
      } else {
        if (SEED === "bare-total") site.total_price = 17264;

        for (const canSee of [true, false]) {
          const shown = redactMoney(site, canSee);
          const bare = findBareTotals(shown.data);
          check(
            "website_360 carries no bare total (" + (canSee ? "money-capable" : "no money") + ")",
            bare.length === 0,
            bare.join(", ")
          );
          /* If it ever GROWS an aggregate, that aggregate must be well-formed —
             the same rule client_360 is held to, asserted here before there is
             anything to assert it about, so the day it appears is not the day
             somebody has to remember this rule. */
          for (const { path, agg } of findAggregates(shown.data)) {
            check(
              "website_360 aggregate " + path + " states its denominator",
              typeof agg.rows === "number" && typeof agg.with_value === "number",
              JSON.stringify(agg)
            );
          }
        }
        console.log("  website_360 checked for both asker types; it computes no aggregate today, which is why there is nothing uncovered to find.");
      }
    }
  }
  console.log("\n" + passed + " passed, " + failed + " failed\n");
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
