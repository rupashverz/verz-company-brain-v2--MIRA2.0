/**
 * check-live-vs-records — where does reality disagree with what we recorded?
 *
 * WHY
 *
 * MIRA answered a question about pohmeng.com and, unprompted, noticed that our
 * record said the hosting expired on 2026-08-14 while the site was plainly
 * still up and serving a certificate valid another 47 days. That is one domain
 * somebody happened to ask about. This asks the same question of the whole
 * book at once.
 *
 * Two findings matter, and they are not equally urgent:
 *
 *   LIVE BUT RECORDED EXPIRED   mostly harmless — a renewal nobody wrote down.
 *                               Worth fixing, because it trains everyone to
 *                               distrust the expiry column.
 *   DOWN BUT RECORDED ACTIVE    the one that costs a client conversation. Our
 *                               records say fine, the client's site says
 *                               otherwise, and nobody has looked.
 *
 * KEEP THIS IN STEP WITH `lib/brain/live-check.ts`. The certificate read is
 * duplicated because scripts run outside the Next/TS module system — the same
 * arrangement as canonical-domain.mjs and its SQL twin, and the same risk. This
 * copy is deliberately the smaller one: reachability and certificate expiry
 * only, no DNS, no hostname checks, so there is less that can drift.
 *
 *   node scripts/check-live-vs-records.mjs [--limit N] [--concurrency N]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { connect as tlsConnect } from "node:tls";
import { resolve4 as dnsResolve4 } from "node:dns/promises";
import { createClient } from "@supabase/supabase-js";
import { recordRun } from "./record-run.mjs";

const args = process.argv.slice(2);
const LIMIT = Number(args[args.indexOf("--limit") + 1]) || Infinity;
const CONCURRENCY = Number(args[args.indexOf("--concurrency") + 1]) || 12;
const TIMEOUT_MS = 6000;
const REPORT = new URL("../live-vs-records-report.json", import.meta.url);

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
const env = loadEnvLocal();

const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
  global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
});

/** Read every row; `.select()` alone stops at 1000 with no warning. */
async function fetchAll(table, columns, filter) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    let q = supabase.from(table).select(columns).range(from, from + 999);
    if (filter) q = filter(q);
    const { data, error } = await q;
    if (error) throw new Error(`${table}: ${error.message}`);
    out.push(...(data ?? []));
    if ((data ?? []).length < 1000) break;
  }
  return out;
}

function certOf(host) {
  return new Promise((resolve) => {
    const socket = tlsConnect(
      { host, port: 443, servername: host, rejectUnauthorized: false },
      () => {
        const c = socket.getPeerCertificate();
        socket.end();
        resolve(c?.valid_to ? { validTo: new Date(c.valid_to) } : null);
      }
    );
    socket.on("error", () => resolve(null));
    socket.setTimeout(TIMEOUT_MS, () => {
      socket.destroy();
      resolve(null);
    });
  });
}

/**
 * Is the site up? — which is NOT the same question as "is its certificate
 * valid", and conflating them produced a badly wrong number on the first run.
 *
 * The first version did a single `fetch("https://…")` and called any failure
 * "down". Spot-checking the results showed that was wrong three ways:
 *
 *   flyoverhorizon.sg  https threw CERT_HAS_EXPIRED — but http returned 200.
 *                      The site is LIVE. The expired certificate is the real
 *                      finding, and it is already reported separately.
 *   vs.com.sg          self-signed certificate, site responds fine.
 *   al-tech.com.sg     returned 429. My own sweep rate-limited it.
 *
 * Reporting those as "client site down" would have sent someone chasing
 * outages that do not exist, and — worse — buried the ones that do.
 *
 * So: a TLS failure means reachable-with-a-bad-certificate, not unreachable.
 * 429 means we hit them too hard and know nothing. And a site is only "down"
 * once https, http and www have all failed to answer.
 */
const TLS_ERRORS = new Set([
  "CERT_HAS_EXPIRED",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "CERT_NOT_YET_VALID",
]);

async function tryUrl(url) {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    const res = await fetch(url, {
      redirect: "follow",
      signal: ctrl.signal,
      // A real browser UA: several hosts refuse or throttle unknown agents, and
      // a 403 from a bot filter is not a site being down.
      headers: { "User-Agent": "Mozilla/5.0 (compatible; VerzCompanyBrain/1.0; +record reconciliation)" },
    });
    clearTimeout(t);
    return { status: res.status, code: null };
  } catch (e) {
    return { status: null, code: e?.cause?.code ?? e?.code ?? e?.name ?? "unknown" };
  }
}

/** @returns {{status: number|null, verdict: 'up'|'down'|'bad_cert'|'unknown'}} */
async function reachable(host) {
  // DNS FIRST, and short-circuit when it fails.
  //
  // 391 of 2,179 domains have no A record. Each was previously costing three
  // HTTP attempts plus a TLS handshake — all of them waiting out a 6-second
  // timeout against a host that cannot exist — before we got round to asking
  // the question that settles it in milliseconds.
  //
  // That is most of why the first nightly run took the full 40 minutes and was
  // killed by its own timeout immediately after finishing. Nothing to connect
  // to is not a slow answer; it is an instant one, asked in the wrong order.
  let resolves = false;
  try {
    resolves = (await dnsResolve4(host)).length > 0;
  } catch {
    resolves = false;
  }
  if (!resolves) return { status: null, verdict: "down_no_dns", dnsResolves: false };

  const https = await tryUrl(`https://${host}`);
  if (https.status !== null) {
    if (https.status === 429) return { status: 429, verdict: "unknown" };
    return { status: https.status, verdict: https.status < 400 ? "up" : "up" };
  }
  if (TLS_ERRORS.has(https.code)) {
    // The handshake got far enough to read a certificate, so something is
    // listening. Confirm over plain http, but either way this is a certificate
    // problem, not an outage.
    const plain = await tryUrl(`http://${host}`);
    return { status: plain.status, verdict: "bad_cert" };
  }

  const plain = await tryUrl(`http://${host}`);
  if (plain.status !== null) {
    if (plain.status === 429) return { status: 429, verdict: "unknown" };
    return { status: plain.status, verdict: "up" };
  }

  // Some hosts only answer on www. Last resort, so it costs nothing on the
  // 95% that answered already.
  const www = await tryUrl(`https://www.${host}`);
  if (www.status !== null) return { status: www.status, verdict: www.status === 429 ? "unknown" : "up" };

  // It resolves and still would not answer over https, http or www.
  //
  // This is the WEAK verdict, and the weakness is measured rather than assumed.
  // The same 2,179 domains checked minutes apart gave 509 of these from a
  // laptop and 92 from a GitHub runner — a 5× difference that says far more
  // about the network doing the asking than about the sites being asked.
  //
  // DNS is the honest dividing line above: whether a domain resolves is not
  // something our own network conditions can fake.
  return { status: null, verdict: "down_no_response", dnsResolves: true };
}

// --- gather -----------------------------------------------------------------

console.log("Reading recorded service lines...");
const lines = await fetchAll(
  "service_lines",
  "id, client_id, line_type, description, domain_linked, expires_at, status",
  (q) => q.not("expires_at", "is", null)
);
console.log(`  ${lines.length} lines with an expiry date`);

// One check per DOMAIN, not per line. A client with domain + hosting + SSL on
// one host would otherwise be probed three times for the same answer.
const byDomain = new Map();
for (const l of lines) {
  const raw = (l.domain_linked ?? "").toLowerCase().trim();
  const domain = raw
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/[/?#\s].*$/, "")
    .replace(/:\d+$/, "");
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) continue;
  if (!byDomain.has(domain)) byDomain.set(domain, []);
  byDomain.get(domain).push(l);
}

const domains = [...byDomain.keys()].slice(0, LIMIT);
console.log(`  ${byDomain.size} distinct domains, checking ${domains.length}\n`);

// --- check ------------------------------------------------------------------

const findings = { liveButExpired: [], downButActive: [], certExpiringSoon: [], unreachable: [], rateLimited: [] };
const results = [];
let done = 0;

// Read when each currently-down domain FIRST went down, before overwriting it.
// Without this the duration resets on every run and everything reads "down
// since today", which is exactly the fact that decides whether to worry.
const { data: priorDown } = await supabase
  .from("site_checks")
  .select("domain, first_seen_down")
  .not("first_seen_down", "is", null);
const existingDown = new Map((priorDown ?? []).map((r) => [r.domain, r.first_seen_down]));

async function worker(queue) {
  for (;;) {
    const domain = queue.shift();
    if (!domain) return;
    const [reach, cert] = await Promise.all([reachable(domain), certOf(domain)]);
    const { status, verdict } = reach;
    const rows = byDomain.get(domain);
    const today = new Date();

    const anyActive = rows.some((r) => (r.status ?? "").toLowerCase() === "active");
    const allExpired = rows.every((r) => (r.status ?? "").toLowerCase() === "expired");
    // "Up" now means something answered — over https, http, or www, and
    // regardless of whether the certificate was any good. Certificate problems
    // are their own finding, not a reason to call a live site dead.
    const up = verdict === "up" || verdict === "bad_cert";
    const isDown = verdict === "down_no_dns" || verdict === "down_no_response";

    if (up && allExpired) {
      findings.liveButExpired.push({
        domain,
        httpStatus: status,
        certValidTo: cert ? cert.validTo.toISOString().slice(0, 10) : null,
        recorded: rows.map((r) => ({ type: r.line_type, expires: r.expires_at, status: r.status })),
      });
    }
    if (isDown && anyActive) {
      findings.downButActive.push({
        domain,
        httpStatus: status,
        recorded: rows.map((r) => ({ type: r.line_type, expires: r.expires_at, status: r.status })),
      });
    }
    if (verdict === "unknown") {
      // Rate-limited by our own sweep. Recording this as an outage would be
      // reporting our own behaviour back as the client's problem.
      findings.rateLimited.push({ domain });
    }
    if (cert) {
      const days = Math.ceil((cert.validTo.getTime() - today.getTime()) / 86_400_000);
      if (days <= 21) {
        findings.certExpiringSoon.push({ domain, daysRemaining: days, validTo: cert.validTo.toISOString().slice(0, 10) });
      }
    } else if (up) {
      findings.unreachable.push({ domain, note: "site loads but no certificate could be read" });
    }

    // Classify once, so the stored finding and the printed one cannot disagree.
    const certDays = cert ? Math.ceil((cert.validTo.getTime() - today.getTime()) / 86_400_000) : null;
    const finding =
      isDown && anyActive ? (verdict === "down_no_dns" ? "no_dns_but_active" : "down_but_active")
      : certDays !== null && certDays < 0 ? "cert_expired"
      : up && allExpired ? "live_but_expired"
      : certDays !== null && certDays <= 21 ? "cert_expiring"
      : "ok";

    results.push({
      domain,
      last_checked_at: new Date().toISOString(),
      reachable: up,
      verdict,
      http_status: status,
      cert_valid_to: cert ? cert.validTo.toISOString().slice(0, 10) : null,
      cert_days_remaining: certDays,
      recorded_status: rows[0]?.status ?? null,
      recorded_expiry: rows[0]?.expires_at ?? null,
      finding,
      // Set on the way down, cleared on the way back up — that is what makes
      // "down for three weeks" distinguishable from "down since this morning".
      first_seen_down: isDown ? (existingDown.get(domain) ?? new Date().toISOString()) : null,
      dns_resolves: reach.dnsResolves ?? (verdict !== "down_no_dns"),
    });

    if (++done % 25 === 0) console.log(`  ${done}/${domains.length}`);
  }
}

const queue = [...domains];
await Promise.all(Array.from({ length: CONCURRENCY }, () => worker(queue)));

// --- report -----------------------------------------------------------------

console.log(`\nChecked ${done} domains.\n`);
const show = (label, rows, fmt) => {
  console.log(`${label}: ${rows.length}`);
  for (const r of rows.slice(0, 12)) console.log(`   ${fmt(r)}`);
  if (rows.length > 12) console.log(`   … and ${rows.length - 12} more, see the report file`);
  console.log();
};

show("DOWN, but our records say active — the ones that matter", findings.downButActive,
  (r) => `${r.domain} (no response) — recorded: ${r.recorded.map((x) => `${x.type} ${x.status} to ${x.expires}`).join("; ")}`);
show("LIVE, but every record says expired — probably renewed without updating", findings.liveButExpired,
  (r) => `${r.domain} HTTP ${r.httpStatus}${r.certValidTo ? `, cert to ${r.certValidTo}` : ""}`);
show("SSL expiring within 21 days", findings.certExpiringSoon,
  (r) => `${r.domain} — ${r.daysRemaining} days (${r.validTo})`);

writeFileSync(REPORT, JSON.stringify({ checkedAt: new Date().toISOString(), checked: done, findings }, null, 2));
console.log(`Full report written to live-vs-records-report.json (git-ignored).`);

// Persist so the console can show it and so "how long has this been down"
// survives the run. Upsert in chunks — 2,179 rows in one statement is a large
// request body for no benefit.
console.log("\nSaving to site_checks...");
let saved = 0;
for (let i = 0; i < results.length; i += 500) {
  const chunk = results.slice(i, i + 500);
  const { error } = await supabase.from("site_checks").upsert(chunk, { onConflict: "domain" });
  if (error) {
    console.error(`  chunk ${i / 500 + 1} failed: ${error.message}`);
    process.exitCode = 1;
  } else {
    saved += chunk.length;
  }
}
console.log(`  ${saved} domains saved.`);

await recordRun("live_checks", {
  status: findings.downButActive.length ? "degraded" : "ok",
  summary:
    `${done} domains checked: ${findings.downButActive.length} DOWN while recorded active, ` +
    `${findings.liveButExpired.length} live while recorded expired, ` +
    `${findings.certExpiringSoon.length} certificates expiring or expired.`,
});
