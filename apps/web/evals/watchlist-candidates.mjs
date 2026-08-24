#!/usr/bin/env node
/**
 * ROADMAP 16.0.6 — "help Rupash CHOOSE sites, do not auto-enrol them."
 *
 * WHY THIS FILE EXISTS RATHER THAN A NEW BUILD. `v_watchlist_candidates`
 * (migrations 0090, 0091) and the "Worth watching" panel (`suggested.tsx`,
 * wired into `app/admin/platform/site-health/page.tsx`) already do exactly
 * what 16.0.6 asks for, built 2026-08-21. Re-reading them line by line found
 * working code, not a gap — so the work left is to VERIFY that against live
 * data rather than trust the migration comments, because a claim that reads
 * as checked and was not is this repo's most-repeated failure (CLAUDE.md:
 * "client.money gated nothing for two days", "model_providers.status changed
 * nothing", the merge detector that inferred success from a signal it had
 * itself tidied away). The top-level ROADMAP.md bullet for 16.0.6 was itself
 * a live instance of that failure: it still read "⬜" days after the
 * decomposed section below it recorded the same work "✅ DONE" — two sources
 * of truth for one item, the exact shape this file's own header warns about.
 *
 * FOUR THINGS ARE CHECKED, EACH AGAINST REAL DATA, NEVER AGAINST A FIXTURE:
 *
 *  1. THE RANKING IS SANE. Every `contract_value` row is > 0 (0091's own
 *     fix — 709 of 758 were exactly zero before it), tiers are 1..4 and
 *     internally consistent with the columns that justify them, and no
 *     candidate is already on the active watchlist — checked by
 *     intersecting the view's live output against a live read of
 *     `site_watchlist`, not by re-reading the view's SQL. The base
 *     population (distinct websites with a live, undeleted, unexpired
 *     service line) is independently recomputed from `service_lines`
 *     rather than trusted from the view's own count.
 *
 *  2. NOTHING READS THE VIEW WITH THE PUBLISHED ANON KEY.
 *     `security_invoker = true` makes the view run AS the caller, and every
 *     table it touches (service_lines, maintenance_plans, websites, clients,
 *     and — via v_uptime_signal — tickets) carries RLS restricted to
 *     `to authenticated` (0004, 0005, 0080). That is a claim about the ACL.
 *     `check-anon-execute.mjs` exists in this repo because the ACL and the
 *     BEHAVIOUR have disagreed before (0116: a security-definer function
 *     reachable with the anon key months after RLS looked complete), so this
 *     probes with the real browser key rather than trusting the grant.
 *     NEITHER `v_watchlist_candidates` NOR ITS TWO DEPENDENCY VIEWS
 *     (`v_uptime_signal`, `v_ticket_corpus`, both from 0089) carry the
 *     `revoke ... from anon` that 0140 later established as the paired
 *     convention — "a view does not inherit the base tables' RLS [without
 *     security_invoker] and Supabase grants SELECT on it by name
 *     regardless." All three predate that convention. This eval is what
 *     proves whether that gap is live or merely untidy, and 0150 closes it
 *     either way, as defence in depth: security_invoker is what makes RLS
 *     apply to the caller; the revoke is what stops the anon key from even
 *     reaching that evaluation if any one base table's RLS is ever loosened.
 *
 *  3. THE WRITE PATH IS SHUT STRUCTURALLY, NOT BY CONVENTION.
 *     `site_watchlist` (0068) carries exactly one RLS policy — SELECT for
 *     `service_role` — so no INSERT/UPDATE/DELETE is grantable to `anon` or
 *     `authenticated` regardless of what any future route does. Proven by
 *     attempting a real INSERT with the anon key and expecting it refused;
 *     the probe domain is cleaned up immediately if the impossible happens.
 *
 *  4. THE ONLY SERVER-SIDE WRITE PATH IS THE ONE ADMIN ROUTE. Every file
 *     under app/, scripts/, evals/ and lib/ that mentions `site_watchlist` is
 *     walked at runtime (not from a memorised list) and classified as a
 *     reader or a writer. The safety property this item exists to guarantee
 *     — "he decides what goes on the watchlist; nothing auto-enrols" — is
 *     that the writer set is exactly one file, and that file requires an
 *     authenticated admin session (`requireAdminApi`) plus a same-origin
 *     check, per real click, per domain, with no bulk-add in the UI it
 *     serves.
 *
 * Checks 1-3 need live credentials and are SKIPPED, not simulated, without
 * them — matching the pattern `evals/dept-scope.mjs` and
 * `evals/synthesis-redaction.mjs` were fixed to use after both crashed
 * uncaught in a credential-free run (2026-08-24). Check 4 is static and
 * always runs.
 *
 * NOT in `npm run gate`, matching `eval:money`'s own precedent: it reads
 * real contract values and issues real requests with the real anon key
 * against production, which is a heavier and slower check than gate's
 * credential-free CI run is for.
 *
 *   node evals/watchlist-candidates.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { loadEnvLocal, v2Client } from "../scripts/corpus-measure.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, "../../..");
const V2_REF = "jevlmkmfchxuwpuehmgy";
const SELF_PATH = fileURLToPath(import.meta.url);

let checks = 0;
let failures = 0;
function ok(cond, label) {
  checks++;
  if (cond) console.log(`  PASS  ${label}`);
  else {
    failures++;
    console.log(`  FAIL  ${label}`);
  }
}

console.log("=== 16.0.6 — watchlist candidates: the ranking and the write boundary ===");

// ---------------------------------------------------------------------------
// 4. STATIC — the only writer of site_watchlist, walked from the filesystem,
//    not recalled from memory. Always runs; needs no credentials.
// ---------------------------------------------------------------------------
console.log("\n4. THE ONLY WRITE PATH (static sweep of app/, scripts/, evals/, lib/)");
{
  const roots = ["apps/web/app", "apps/web/scripts", "apps/web/evals", "apps/web/lib"].map((r) =>
    path.join(REPO_ROOT, r)
  );
  const writers = [];
  const readers = [];

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.(mjs|ts|tsx|js)$/.test(entry.name)) continue;
      // This file itself contains a real INSERT against site_watchlist — it is
      // the anon-key PROBE in check 3 below, not a production write path, and
      // the sweep must not grade its own boundary test as the violation it is
      // built to detect. Same shape as roadmap:consistent's struck-id regex
      // once matching its own prose (CLAUDE.md): a self-referential check has
      // to exclude itself explicitly, not by accident of pattern.
      if (full === SELF_PATH) continue;
      const text = fs.readFileSync(full, "utf8");
      if (!text.includes("site_watchlist")) continue;
      const rel = path.relative(REPO_ROOT, full).replace(/\\/g, "/");
      // A "writer": insert/update/upsert/delete chained off .from("site_watchlist"),
      // OR an admin_audited_write call whose p_table names it — this codebase
      // routes every admin write through that RPC so it is atomic with its
      // audit row (0078), rather than calling .insert()/.update() directly.
      const mutates =
        /\.from\(\s*["']site_watchlist["']\s*\)[\s\S]{0,120}?\.(insert|update|upsert|delete)\(/.test(text) ||
        /p_table:\s*["']site_watchlist["']/.test(text);
      (mutates ? writers : readers).push(rel);
    }
  }
  for (const r of roots) if (fs.existsSync(r)) walk(r);

  console.log(`  ${readers.length} file(s) reference site_watchlist without mutating it:`);
  for (const r of readers.sort()) console.log(`    ${r}`);
  console.log(`  ${writers.length} file(s) mutate site_watchlist:`);
  for (const w of writers.sort()) console.log(`    ${w}`);

  ok(
    writers.length === 1 && writers[0] === "apps/web/app/api/admin/site-watchlist/route.ts",
    `exactly one writer, and it is the admin route (found: ${writers.join(", ") || "none"})`
  );
}

// ---------------------------------------------------------------------------
const env = loadEnvLocal();
const hasService = Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);
const hasAnon = Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.NEXT_PUBLIC_SUPABASE_ANON_KEY);

// ---------------------------------------------------------------------------
// 1. THE RANKING, live, service role.
// ---------------------------------------------------------------------------
console.log("\n1. THE RANKING (live, service role)");
if (!hasService) {
  console.log("  SKIPPED — no Supabase service credentials in this environment (expected in CI / npm run gate).");
} else {
  const sb = v2Client(env);

  // PAGINATED — again. The first version of this exact query had no
  // `.range()` and silently capped at 1000 of the real 1,400 rows: the
  // per-tier breakdown it printed summed to exactly 1000, which is what
  // caught it. The same trap this file's own comments quote from CLAUDE.md
  // ("four bugs in one day") bit this file twice while writing it — once in
  // the independent recompute below, and, missed on the first pass, here too.
  // `count: "exact"` was already correct throughout (it reads a header, not
  // `data`), which is why `candidateCount` was right even while `candidates`
  // silently was not.
  const candidates = [];
  let candidateCount = 0;
  for (let from = 0; ; from += 1000) {
    const { data, count, error } = await sb
      .from("v_watchlist_candidates")
      .select(
        "website_id, domain, client_name, contract_value, down_alerts, down_alerts_90d, rank_tier, rank_reason, next_expiry",
        { count: "exact" }
      )
      .order("rank_tier")
      .order("down_alerts_90d", { ascending: false })
      .order("website_id")
      .range(from, from + 999);
    if (error) throw new Error(`v_watchlist_candidates: ${error.message}`);
    candidateCount = count ?? 0;
    candidates.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }

  const { data: watchlist, error: wlErr } = await sb.from("site_watchlist").select("domain, active");
  if (wlErr) throw new Error(`site_watchlist: ${wlErr.message}`);
  const activeWatched = new Set((watchlist ?? []).filter((w) => w.active).map((w) => w.domain.split("/")[0]));

  console.log(`  ${candidateCount} candidates today (0090/0091 measured 1,401 on 2026-08-21)`);
  console.log(`  ${watchlist.length} total site_watchlist row(s), ${activeWatched.size} active`);

  const tierCounts = new Map();
  for (const c of candidates) tierCounts.set(c.rank_reason, (tierCounts.get(c.rank_reason) ?? 0) + 1);
  for (const [reason, n] of [...tierCounts].sort((a, b) => a[1] - b[1]).reverse()) {
    console.log(`    ${reason}: ${n}`);
  }

  ok(candidates.length > 0, "the view returns at least one real candidate");
  ok(
    candidates.every((c) => c.contract_value === null || c.contract_value > 0),
    "no candidate is ranked on a contract_value of exactly zero (0091's fix — 709/758 were, before it)"
  );
  ok(
    candidates.every((c) => [1, 2, 3, 4].includes(c.rank_tier)),
    "every row carries one of the four known tiers"
  );
  ok(
    candidates.every((c) => c.rank_tier !== 1 || c.down_alerts_90d > 0),
    "every failed_recently (tier 1) row actually carries a down-alert inside 90 days"
  );
  ok(
    candidates.every((c) => c.rank_tier !== 3 || c.contract_value !== null),
    "every contract_value (tier 3) row actually carries a value"
  );
  const overlap = candidates.filter((c) => activeWatched.has(c.domain));
  ok(overlap.length === 0, `no candidate is already on the active watchlist (${overlap.length} overlap)`);

  // Independent recomputation of the BASE population — not the tiering, which
  // stays view-only — so "N candidates" is not simply re-reading the view's
  // own count back to itself. A structural upper bound: the view can only
  // ever show a subset of "distinct websites with a live service line" (one
  // row per website_id, itself already grouped in `live_sites`), so the
  // candidate count can never exceed it. The one-day fuzz between this
  // UTC-dated cutoff and the view's Asia/Singapore one affects at most the
  // handful of lines expiring in the next 24 hours, never the direction of
  // this bound.
  //
  // PAGINATED BY HAND, DELIBERATELY, mirroring fetchAllOrdered's own loop
  // (order by id, page 1000, check the error, stop on a short page) rather
  // than calling it directly — it takes columns and an order key, not an
  // arbitrary filter chain, and service_lines alone holds over 6,000 rows. A
  // first version of this check used a plain `.select()` with no `.range()`,
  // silently capped at 1000 (CLAUDE.md: "four bugs in one day" from exactly
  // this), deduplicated to 780 distinct websites, and then failed a real
  // 1,400-candidate count against that undercount.
  const todayUtc = new Date().toISOString().slice(0, 10);
  const liveLines = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb
      .from("service_lines")
      .select("id, website_id")
      .is("source_deleted_at", null)
      .not("website_id", "is", null)
      .gte("expires_at", todayUtc)
      .order("id", { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error(`service_lines: ${error.message}`);
    liveLines.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  const distinctLiveWebsites = new Set(liveLines.map((l) => l.website_id));
  console.log(
    `  independently recomputed: ${distinctLiveWebsites.size} distinct website(s) with a live, undeleted, unexpired service line`
  );
  ok(
    candidateCount <= distinctLiveWebsites.size,
    `the view's count (${candidateCount}) does not exceed the independently recomputed base population (${distinctLiveWebsites.size})`
  );

  if (candidates.length) {
    console.log("  top of the list:");
    for (const c of candidates.slice(0, 3)) {
      console.log(
        `    ${c.domain} (${c.client_name ?? "no linked client"}) — ${c.rank_reason}` +
          `${c.down_alerts_90d ? `, ${c.down_alerts_90d} down-alert(s) in 90d` : ""}` +
          `${c.contract_value ? `, contract value ${c.contract_value}` : ""}`
      );
    }
  }
}

// ---------------------------------------------------------------------------
// 2. THE READ BOUNDARY, live, anon key.
// ---------------------------------------------------------------------------
console.log("\n2. THE READ BOUNDARY (live, anon key — what a browser attacker could try)");
if (!hasAnon) {
  console.log("  SKIPPED — no NEXT_PUBLIC_SUPABASE_ANON_KEY in this environment.");
} else {
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const ref = url.replace(/^https?:\/\//, "").split(".")[0];
  if (ref !== V2_REF) {
    console.error(`REFUSING: not v2 (project ref '${ref}')`);
    process.exit(2);
  }
  const anon = createClient(url, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false } });

  for (const view of ["v_watchlist_candidates", "v_uptime_signal", "v_ticket_corpus"]) {
    const { data, error } = await anon.from(view).select("*").limit(5);
    if (error) {
      console.log(`  ${view}: anon SELECT refused — ${error.code ?? "?"} ${error.message}`);
      ok(true, `${view} is not readable with the anon key (refused outright)`);
    } else {
      console.log(
        `  ${view}: anon SELECT returned ${data.length} row(s)` +
          (data.length ? ` — e.g. ${JSON.stringify(data[0]).slice(0, 140)}` : "")
      );
      ok(data.length === 0, `${view} returns no rows to the anon key (RLS on the base tables, applied via security_invoker)`);
    }
  }
}

// ---------------------------------------------------------------------------
// 3. THE WRITE BOUNDARY, live, anon key attempting to add a row.
// ---------------------------------------------------------------------------
console.log("\n3. THE WRITE BOUNDARY (live, anon key attempting to enrol a site)");
if (!hasAnon) {
  console.log("  SKIPPED — no NEXT_PUBLIC_SUPABASE_ANON_KEY in this environment.");
} else {
  const anon = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    auth: { persistSession: false },
  });
  const probeDomain = `eval-watchlist-safety-probe-${Date.now()}.invalid`;
  const { error } = await anon.from("site_watchlist").insert({ domain: probeDomain, active: true });

  if (error) {
    console.log(`  anon INSERT refused — ${error.code ?? "?"} ${error.message}`);
  } else {
    console.log("  anon INSERT SUCCEEDED — this is the bug this check exists to catch. Cleaning up the probe row.");
    if (hasService) {
      await v2Client(env).from("site_watchlist").delete().eq("domain", probeDomain);
    }
  }
  ok(Boolean(error), "the anon key cannot INSERT into site_watchlist (0068's single service_role-only policy holds)");
}

// ---------------------------------------------------------------------------
console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures) process.exit(1);
