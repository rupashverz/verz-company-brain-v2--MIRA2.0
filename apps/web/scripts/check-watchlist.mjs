/**
 * The nightly health check, over the watchlist rather than every domain.
 *
 * REPLACES A BROAD, SHALLOW SWEEP WITH A NARROW, DEEP ONE. Rupash, 2026-08-18:
 * *"we don't really need site health to run every website and should only do
 * those websites that I will give the list from backend"*.
 *
 * The old `check-live-vs-records.mjs` asked 2,179 domains two questions — does
 * it resolve, does it answer — and produced 520 findings nobody worked through,
 * 376 of them the same kind. Breadth without depth produces a list; depth on
 * the sites that matter produces an action. A client whose MX record has gone
 * is not receiving email, and that sweep had no way to notice it on any of the
 * 2,179 domains it checked.
 *
 * THE OLD SCRIPT IS NOT DELETED. It still exists and still runs on demand, for
 * the one thing it is good at: a broad look for domains that stopped resolving
 * entirely. What changes is what runs every night.
 *
 * Every check goes through `lib/site-health/full-check.mjs`, the same function
 * the console's manual check calls, so the two cannot disagree about whether a
 * site is healthy.
 */
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { fullCheck } from "../lib/site-health/full-check.mjs";
import { recordRun } from "./record-run.mjs";
import { recordRunHistory, recordFormRuns } from "../lib/site-health/record-run.mjs";

const args = process.argv.slice(2);
const ONLY = args.includes("--domain") ? args[args.indexOf("--domain") + 1] : null;
// Six at a time. The old sweep used twelve against 2,179 domains; a watchlist
// is tens, and being polite to a client's server costs nothing here.
const CONCURRENCY = Number(args[args.indexOf("--concurrency") + 1]) || 6;

function loadEnvLocal() {
  const env = { ...process.env };
  try {
    for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m && !env[m[1]]) env[m[1]] = m[2].trim();
    }
  } catch {
    /* CI has no .env.local; process.env is the source there */
  }
  return env;
}

const env = loadEnvLocal();
if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
  console.error("Missing Supabase credentials");
  process.exit(1);
}

const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
});

async function main() {
  let query = supabase.from("site_watchlist").select("domain, label, forms, active").eq("active", true);
  if (ONLY) query = query.eq("domain", ONLY);
  const { data: watched, error } = await query;

  // Checked, not assumed: PostgREST answers a missing table with an ERROR and
  // a null body, which reads exactly like "no rows" if nobody looks. That
  // equivalence has cost this project four bugs, and here it would report a
  // clean run over an empty list when the truth is that 0068 has not been
  // applied.
  if (error) {
    console.error(`Could not read the watchlist: ${error.message}`);
    await recordRun("live_checks", { status: "failed", summary: `watchlist unreadable: ${error.message}` });
    process.exit(1);
  }

  if (!watched?.length) {
    // A watchlist nobody has filled in is not a failure, and it is not a clean
    // bill of health either. Saying so plainly is the difference between "we
    // checked and everything is fine" and "we checked nothing".
    const summary = "The watchlist is empty, so nothing was checked. Add sites at Platform → Site health.";
    console.log(summary);
    await recordRun("live_checks", { status: "degraded", summary });
    return;
  }

  // ---- Submission credentials, read once -------------------------------
  //
  // Both must be present or nothing is submitted: the master switch AND a test
  // address. An empty address with the switch on is treated as OFF rather than
  // as an invitation to invent one — a form submission carrying a made-up
  // email address is worse than no test.
  const { data: settingRows } = await supabase
    .from("settings")
    .select("key, value")
    .in("key", ["SITE_CHECK_SUBMIT_FORMS", "SITE_CHECK_TEST_EMAIL", "SITE_CHECK_TEST_MESSAGE"]);
  const setting = new Map((settingRows ?? []).map((r) => [r.key, (r.value ?? "").trim()]));
  const submitOn = setting.get("SITE_CHECK_SUBMIT_FORMS") === "on";
  const testEmail = setting.get("SITE_CHECK_TEST_EMAIL") || "";
  // ONE KEY PER SITE (0081), read from the database rather than the
  // environment. The shared env var it replaces had to be added to Vercel, to
  // the repository's Actions secrets and to .env.local — and, far worse, sat
  // in plaintext in every client's wp-config.php while opening the exemption
  // on every OTHER client site. A per-site key contains a leak to the one site
  // it came from, and needs adding nowhere but that site.
  //
  // `SITE_CHECK_FORM_SECRET` is still honoured as a fallback so a site set up
  // under the old arrangement keeps working until its key is generated.
  const { data: keyRows } = await supabase.from("site_monitor_keys").select("domain, secret");
  const keyByDomain = new Map((keyRows ?? []).map((r) => [r.domain, r.secret]));
  const legacySecret = (process.env.SITE_CHECK_FORM_SECRET || "").trim() || null;

  const submitConfig =
    submitOn && testEmail
      ? {
          email: testEmail,
          message:
            setting.get("SITE_CHECK_TEST_MESSAGE") ||
            "Automated health check from Verz Design. Please ignore this message - no reply is needed.",
          // `secret` is filled in PER SITE below — it is the one field in this
          // config that differs by domain.
        }
      : null;

  if (submitOn && !testEmail) {
    console.log("  (form submission is switched on but no test address is set, so nothing will be submitted)");
  }

  console.log(
    `Checking ${watched.length} watched site${watched.length === 1 ? "" : "s"}` +
      (submitConfig ? " (submitting forms marked for it)" : "") +
      "..."
  );

  const results = [];
  const queue = [...watched];
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
      for (;;) {
        const site = queue.shift();
        if (!site) break;
        try {
          const r = await fullCheck(site.domain, {
            forms: Array.isArray(site.forms) ? site.forms : [],
            // This site's own key, falling back to the legacy shared one so a
            // site configured before 0081 keeps working until it is rotated.
            submit: submitConfig
              ? { ...submitConfig, secret: keyByDomain.get(site.domain) || legacySecret }
              : null,
          });
          results.push(r);
          const flags = [
            r.ns_ok === false && "no NS",
            r.a_ok === false && "no A",
            r.mx_ok === false && "no MX",
            r.reachable === false && "unreachable",
            r.forms_ok === false && "form",
            r.cert_days_remaining != null && r.cert_days_remaining < 0 && "cert expired",
          ].filter(Boolean);
          console.log(`  ${r.finding === "ok" ? "ok  " : "FLAG"} ${site.domain}${flags.length ? "  (" + flags.join(", ") + ")" : ""}`);
        } catch (err) {
          // One site that throws must not end the run for the rest — and it
          // must not be recorded as healthy either.
          console.error(`  ERR  ${site.domain}: ${err?.message ?? err}`);
          results.push({
            domain: site.domain,
            checked_at: new Date().toISOString(),
            finding: "down_but_active",
            check_error: String(err?.message ?? err),
            reachable: null,
          });
        }
      }
    })
  );

  // What our own records claim, read once for everything rather than per site.
  const domains = results.map((r) => r.domain);
  const { data: lines } = await supabase
    .from("service_lines")
    .select("domain_linked, status, expires_at")
    .in("domain_linked", domains);
  const recorded = new Map();
  for (const l of lines ?? []) {
    if (!recorded.has(l.domain_linked)) recorded.set(l.domain_linked, l);
  }

  const rows = results.map((r) => ({
    domain: r.domain,
    last_checked_at: r.checked_at,
    reachable: r.reachable,
    http_status: r.http_status ?? null,
    cert_valid_to: r.cert_valid_to ?? null,
    cert_days_remaining: r.cert_days_remaining ?? null,
    cert_issuer: r.cert_issuer ?? null,
    ns_ok: r.ns_ok ?? null,
    ns_records: r.ns_records ?? null,
    a_ok: r.a_ok ?? null,
    a_records: r.a_records ?? null,
    mx_ok: r.mx_ok ?? null,
    mx_records: r.mx_records ?? null,
    forms_ok: r.forms_ok ?? null,
    form_results: r.form_results ?? null,
    check_error: r.check_error ?? null,
    checked_scope: "watchlist",
    recorded_status: recorded.get(r.domain)?.status ?? null,
    recorded_expiry: recorded.get(r.domain)?.expires_at ?? null,
    finding: r.finding,
  }));

  const { error: writeError } = await supabase.from("site_checks").upsert(rows, { onConflict: "domain" });
  if (writeError) {
    console.error("Could not store results:", writeError.message);
    await recordRun("live_checks", { status: "failed", summary: `results not stored: ${writeError.message}` });
    process.exit(1);
  }

  // The history row for each site (0084), alongside the latest-result row
  // above. Written after, and allowed to fail without failing the run: a gap
  // in a chart is not the same severity as a site dropping off the findings
  // list, and the two must not share a fate.
  let historyWritten = 0;
  for (const r of results) {
    if (await recordRunHistory(supabase, r, "watchlist")) historyWritten++;
    await recordFormRuns(supabase, r, "watchlist");
  }
  if (historyWritten < results.length) {
    console.error(`  (${results.length - historyWritten} history rows could not be written)`);
  }

  // ── A SITE WE COULD NOT SEE IS NOT A FLAGGED SITE ─────────────────────
  //
  // `form_not_seen` and `form_after_click` were both introduced to stop this
  // check calling a working client form broken, and both say the same thing:
  // we could not establish anything about that form tonight. Counting them as
  // flags rebuilt the false alarm one layer up -- on 2026-09-11 the 06:30
  // report read "Live site reconciliation FAILED, 1 flagged
  // (seo.verzdesign.com form_not_seen)", which is the machine reporting its
  // own blind spot as somebody's website being broken.
  //
  // They are still SHOWN, on their own line, because a form that has not been
  // tested for a week is worth knowing about. They just do not make the run
  // read as a fault.
  const NOT_A_FAULT = new Set(["form_not_seen", "form_after_click"]);
  const unestablished = results.filter((r) => NOT_A_FAULT.has(r.finding));
  const flagged = results.filter((r) => r.finding !== "ok" && !NOT_A_FAULT.has(r.finding));
  const summary =
    `${results.length} watched site${results.length === 1 ? "" : "s"} checked: ` +
    `${flagged.length} flagged` +
    (flagged.length ? ` (${flagged.slice(0, 4).map((f) => `${f.domain} ${f.finding}`).join(", ")}${flagged.length > 4 ? ", …" : ""})` : "") +
    (unestablished.length
      ? `; ${unestablished.length} not established (${unestablished.slice(0, 3).map((f) => `${f.domain} ${f.finding}`).join(", ")})`
      : "");
  console.log("\n" + summary);

  // 'degraded' rather than 'failed' when sites are flagged: the run did its
  // job. Failing here would make a broken sync and a broken client site look
  // like the same event on the Platform screen.
  await recordRun("live_checks", { status: flagged.length ? "degraded" : "ok", summary });
}

main().catch(async (err) => {
  console.error("WATCHLIST CHECK FAILED:", err);
  await recordRun("live_checks", { status: "failed", summary: String(err?.message ?? err) });
  process.exit(1);
});
