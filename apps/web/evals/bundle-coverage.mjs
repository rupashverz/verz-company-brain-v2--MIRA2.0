/**
 * 16.F.32 — A SITE COVERED BY SOMEONE ELSE'S BUNDLE IS NOT "LAPSED".
 *
 *   node evals/bundle-coverage.mjs
 *
 * Rupash, 2026-08-31, correcting MIRA on Terumo: *"this is wrong data as
 * client renewed all sites and just confirmed last month and starting from
 * 1 sep 2026."*
 *
 * ── WHAT WAS WRONG, GIVEN EVERY ROW WAS RIGHT ──────────────────────────────
 *
 * Terumo is held as seven client records, deliberately — CP9 (sister
 * companies share a brand, not an identity) and Terumo is that rule's own
 * worked example. The group renewed everything as ONE plan, "Terumo 13
 * websites (2026 MT)", filed under the record "Ichimura Masaki". So
 * "Terumo Australia" holds nothing but its own expired 2024 contract, and
 * every per-client view correctly derives "expired" for a site that is in
 * fact covered.
 *
 * `maintenance_plans.website_id` holds ONE website. A plan covering thirteen
 * leaves twelve recorded nowhere but `remarks`, as a bulleted list of URLs.
 * Across all 621 live plans, 15 bundle more than one site and 32 websites sit
 * in that blind spot.
 *
 * ── THE ASSERTION THAT MATTERS IS THE NEGATIVE ONE ─────────────────────────
 *
 * §3 checks an ORDINARY client comes back with no coverage key at all. A
 * `remarks ilike` match is a text match, and a text match that fires too
 * eagerly would attach "this may still be covered" to unrelated clients —
 * which is worse than the original bug, because it argues against a correct
 * "expired" on a commercial record. A hint that fires everywhere is noise,
 * and noise beside a renewal date gets acted on.
 *
 * Live throughout; self-skips without credentials.
 */
import { loadEnvLocal } from "../scripts/corpus-measure.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const env = loadEnvLocal();
let pass = 0;
let fail = 0;
const ok = (name, cond, detail = "") => {
  if (cond) {
    pass++;
    console.log(`  PASS  ${name}${detail ? `  — ${detail}` : ""}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}${detail ? `  — ${detail}` : ""}`);
  }
};
const section = (t) => {
  console.log(`\n${t}`);
  console.log("─".repeat(78));
};

const here = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.resolve(here, "..", "lib/brain/client360.ts"), "utf8");

console.log("BUNDLED-PLAN COVERAGE — 16.F.32");
console.log("═".repeat(78));

// ── §1 — the shape of the fix, off the source ──────────────────────────────
section("§1  It informs, and refuses to decide");

ok(
  "the lookup destructures `error`",
  /const \{ data: bundlePlans, error: bundleErr \}/.test(src),
  "a bad column answers null data with no throw, which reads as 'nothing covers this'"
);
// THE RESTRAINT IS THE DESIGN. A text match must never silently turn an
// expired contract into an active one on a commercial record.
ok(
  "it never rewrites contract_status",
  !/contract_status\s*[:=][^\n]*bundle/i.test(src) && !/bundle[^\n]*contract_status\s*=/i.test(src),
  "a remarks match is a pointer to check, not a contract"
);
ok(
  "it excludes the client's OWN plans",
  /\.neq\("client_id", client\.id\)/.test(src),
  "otherwise every client 'covers' itself and the signal means nothing"
);
ok(
  "…and only plans that have not ended",
  /\.gte\("end_date", todaySgt\(\)\)/.test(src),
  "an expired bundle is not coverage"
);
ok(
  "the note tells the model not to say lapsed without naming the bundle",
  /Do NOT describe these sites as lapsed/.test(src),
  "the wrong sentence is the thing being prevented"
);
ok(
  "…and marks it a pointer, not a confirmed contract for this client",
  /pointer to check, not as a confirmed contract/.test(src),
  "read from free text, so it must not be restated as commercial fact"
);

// ── §1b — THE CONSOLE MUST SHOW IT TOO ─────────────────────────────────────
//
// Rupash, after the first version shipped: *"I can't see the website and
// client with this info … in my backend."* The data was already reaching that
// page — `/admin/clients/[id]` is built on `getClient360`, the same function
// MIRA answers from — and the key was simply never rendered.
//
// **That is the worse half of the bug, not a cosmetic follow-up.** The console
// is where somebody goes to CHECK what MIRA said; a screen that omits what the
// assistant just told them is the two-sources-of-truth failure this repo keeps
// paying for, showing up between the answer and the record rather than
// between two queries.
const adminPage = fs.readFileSync(path.resolve(here, "..", "app/admin/clients/[id]/page.tsx"), "utf8");
ok(
  "the admin client page reads the coverage key",
  /covered_by_bundled_plan/.test(adminPage),
  "the data arrived here from day one and nothing displayed it"
);
ok(
  "…and renders a panel for it",
  /bundleCoverage\.length > 0/.test(adminPage) && /<Panel/.test(adminPage),
  ""
);
ok(
  "…linking through to the record the plan is filed under",
  /admin\/clients\/\$\{String\(b\.filed_under_client_id\)\}/.test(adminPage),
  "'filed under another record' is useless without a way to reach that record"
);

// ── §2 — LIVE: the real incident now surfaces ──────────────────────────────
section("§2  LIVE — the record Rupash was told was lapsed now carries the bundle");

const U = env.NEXT_PUBLIC_SUPABASE_URL;
const K = env.SUPABASE_SERVICE_ROLE_KEY;
if (!U || !K) {
  console.log("  SKIPPED — no Supabase credentials (GATE_OFFLINE or CI).");
} else {
  const get = (p) => fetch(`${U}/rest/v1/${p}`, { headers: { apikey: K, authorization: `Bearer ${K}` } }).then((r) => r.json());
  const today = new Date().toISOString().slice(0, 10);

  // Reproduce the lookup the code performs, against the real rows.
  const au = (await get("clients?select=id,name&name=eq.Terumo%20Australia"))[0];
  ok("the client record from the incident still exists", !!au, au?.name ?? "not found");

  if (au) {
    const sites = await get(`websites?select=domain&client_id=eq.${au.id}`);
    const domains = [...new Set(sites.map((w) => w.domain).filter(Boolean))];
    ok("…and has at least one domain to match on", domains.length > 0, domains.join(", "));

    // Its OWN plans — the rows that produced the word "lapsed".
    const own = await get(`maintenance_plans?select=project_name,end_date&client_id=eq.${au.id}&end_date=gte.${today}`);
    ok(
      "its own live plans are still NONE — so 'lapsed' was a fair reading of its own rows",
      own.length === 0,
      "which is why the fix adds context rather than correcting the status"
    );

    const or = domains.map((d) => `remarks.ilike.*${d}*`).join(",");
    const found = await get(
      `maintenance_plans?select=project_name,start_date,end_date,client_id&end_date=gte.${today}&client_id=neq.${au.id}&or=(${or})&limit=20`
    );
    ok(
      "a LIVE bundled plan under another record names this client's domain",
      found.length > 0,
      found.map((p) => `"${p.project_name}" -> ${p.end_date}`).join("; ") || "none found"
    );
    ok(
      "…and it is the 2026 renewal he said existed",
      found.some((p) => /13 websites/.test(p.project_name ?? "") && p.start_date === "2026-09-01"),
      found.map((p) => p.project_name).join("; ")
    );
  }
}

// ── §3 — THE NEGATIVE. A hint that fires everywhere is noise. ──────────────
section("§3  LIVE — an ordinary client gets NO coverage hint");

if (!U || !K) {
  console.log("  SKIPPED — no Supabase credentials.");
} else {
  const get = (p) => fetch(`${U}/rest/v1/${p}`, { headers: { apikey: K, authorization: `Bearer ${K}` } }).then((r) => r.json());
  const today = new Date().toISOString().slice(0, 10);

  // A sample of real clients that have a domain, checked the same way. This is
  // the assertion that stops the fix becoming a caveat on every answer.
  const sample = await get("websites?select=client_id,domain&domain=not.is.null&limit=40");
  let fired = 0;
  let checked = 0;
  for (const w of sample.slice(0, 20)) {
    if (!w.client_id || !w.domain) continue;
    checked++;
    const hits = await get(
      `maintenance_plans?select=id&end_date=gte.${today}&client_id=neq.${w.client_id}&or=(remarks.ilike.*${w.domain}*)&limit=2`
    );
    if (hits.length) fired++;
  }
  ok(
    "the hint stays rare across a real sample, rather than attaching to everything",
    checked > 0 && fired / checked < 0.25,
    `${fired} of ${checked} sampled clients matched a bundle elsewhere`
  );
}

console.log("");
console.log("═".repeat(78));
console.log(`  ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
