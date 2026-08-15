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
import { createClient } from "@supabase/supabase-js";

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

async function reachable(host) {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    const res = await fetch(`https://${host}`, {
      redirect: "follow",
      signal: ctrl.signal,
      headers: { "User-Agent": "VerzCompanyBrain/1.0 (+record reconciliation)" },
    });
    clearTimeout(t);
    return res.status;
  } catch {
    return null;
  }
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

const findings = { liveButExpired: [], downButActive: [], certExpiringSoon: [], unreachable: [] };
let done = 0;

async function worker(queue) {
  for (;;) {
    const domain = queue.shift();
    if (!domain) return;
    const [status, cert] = await Promise.all([reachable(domain), certOf(domain)]);
    const rows = byDomain.get(domain);
    const today = new Date();

    const anyActive = rows.some((r) => (r.status ?? "").toLowerCase() === "active");
    const allExpired = rows.every((r) => (r.status ?? "").toLowerCase() === "expired");
    const up = status !== null && status < 400;

    if (up && allExpired) {
      findings.liveButExpired.push({
        domain,
        httpStatus: status,
        certValidTo: cert ? cert.validTo.toISOString().slice(0, 10) : null,
        recorded: rows.map((r) => ({ type: r.line_type, expires: r.expires_at, status: r.status })),
      });
    }
    if (!up && anyActive) {
      findings.downButActive.push({
        domain,
        httpStatus: status,
        recorded: rows.map((r) => ({ type: r.line_type, expires: r.expires_at, status: r.status })),
      });
    }
    if (cert) {
      const days = Math.ceil((cert.validTo.getTime() - today.getTime()) / 86_400_000);
      if (days <= 21) {
        findings.certExpiringSoon.push({ domain, daysRemaining: days, validTo: cert.validTo.toISOString().slice(0, 10) });
      }
    } else if (up) {
      findings.unreachable.push({ domain, note: "site loads but no certificate could be read" });
    }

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
