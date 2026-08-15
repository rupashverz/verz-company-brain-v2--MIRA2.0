import { connect as tlsConnect } from "node:tls";
import { resolve4, resolveCname } from "node:dns/promises";

/**
 * What a site looks like RIGHT NOW, as opposed to what our records say.
 *
 * WHY THIS EXISTS
 *
 * Every expiry answer MIRA gives comes from a recorded date — a Lark Base row
 * a human typed, or a Laravel field. That is fine until the record and reality
 * disagree, and they disagree in both directions:
 *
 *   - a certificate was renewed and nobody updated the row, so MIRA warns
 *     about an expiry that already happened harmlessly
 *   - a row says renewed and the certificate was NOT, so MIRA reassures
 *     somebody about a site that is days from a browser warning
 *
 * The second is the one that costs Verz a client conversation, and no amount of
 * checking our own database can catch it, because our database is the thing
 * that is wrong. The certificate itself is the only authority on when the
 * certificate expires.
 *
 * DELIBERATELY READ-ONLY AND OUTBOUND-ONLY. It opens a TLS connection, reads
 * the certificate the server presents, resolves DNS, and asks for the page
 * head. It changes nothing, anywhere — this is the same posture as every other
 * integration in the Brain.
 *
 * TIMEOUTS ARE SHORT AND FAILURES ARE DATA. A site that does not respond is an
 * answer ("we could not reach it"), not an error to propagate. A dead site is
 * precisely what somebody asking about it needs to hear, and a check that
 * throws would turn that into "MIRA is broken".
 */

const TIMEOUT_MS = 6000;

export interface LiveCheck {
  domain: string;
  reachable: boolean;
  /** HTTP status of the final response, after redirects. */
  httpStatus?: number;
  /** Where it ended up, when that differs from where we started. */
  finalUrl?: string;
  ssl?: {
    validFrom: string;
    validTo: string;
    daysRemaining: number;
    issuer: string;
    /** The names the certificate actually covers. */
    subject: string;
    /** True when the presented certificate does not cover the domain asked for. */
    hostnameMismatch?: boolean;
  };
  dns?: { a: string[]; cname?: string[] };
  /** Populated instead of throwing. A dead site is an answer. */
  problems: string[];
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)),
  ]);
}

/** The certificate the server actually presents, read straight off the socket. */
function readCertificate(host: string): Promise<LiveCheck["ssl"]> {
  return new Promise((resolve, reject) => {
    const socket = tlsConnect(
      {
        host,
        port: 443,
        servername: host, // SNI — without it a shared host serves the wrong cert
        // We want to INSPECT the certificate, including a broken one. Rejecting
        // unauthorised connections here would throw on exactly the sites worth
        // reporting on: expired, self-signed, or wrong-hostname.
        rejectUnauthorized: false,
      },
      () => {
        const cert = socket.getPeerCertificate();
        socket.end();
        if (!cert || !cert.valid_to) return reject(new Error("no certificate presented"));

        const validTo = new Date(cert.valid_to);
        // Node types these as string | string[] because a DN can repeat an
        // attribute (two OUs, say). Flatten rather than cast — a certificate
        // with two organisation values should read "A, B", not be truncated to
        // whichever came first.
        const flat = (v: string | string[] | undefined) =>
          Array.isArray(v) ? v.join(", ") : (v ?? "");

        resolve({
          validFrom: new Date(cert.valid_from).toISOString().slice(0, 10),
          validTo: validTo.toISOString().slice(0, 10),
          // Ceil, so "expires in a few hours" reads as 1 day rather than 0 —
          // 0 would be indistinguishable from already expired, and those need
          // different responses.
          daysRemaining: Math.ceil((validTo.getTime() - Date.now()) / 86_400_000),
          issuer: flat(cert.issuer?.O) || flat(cert.issuer?.CN) || "unknown",
          subject: flat(cert.subject?.CN) || "unknown",
          // `authorizationError` is typed as Error but carries Node's string
          // code at runtime, so compare through String() rather than casting
          // away the mismatch.
          hostnameMismatch: String(socket.authorizationError ?? "") === "ERR_TLS_CERT_ALTNAME_INVALID",
        });
      }
    );
    socket.on("error", reject);
    socket.setTimeout(TIMEOUT_MS, () => {
      socket.destroy();
      reject(new Error("TLS connection timed out"));
    });
  });
}

export async function checkSite(rawDomain: string): Promise<LiveCheck> {
  // Accept whatever a human or the database hands over — a bare domain, a full
  // URL, with or without www or a trailing slash. Same permissiveness as
  // search_clients, for the same reason.
  const domain = rawDomain
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/:\d+$/, "");

  const result: LiveCheck = { domain, reachable: false, problems: [] };

  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) {
    result.problems.push(`"${rawDomain}" does not look like a domain`);
    return result;
  }

  // All three run together — a slow DNS lookup should not delay the TLS read,
  // and each failing independently is more informative than the first one
  // aborting the rest.
  const [http, ssl, dns] = await Promise.allSettled([
    withTimeout(
      fetch(`https://${domain}`, { redirect: "follow", headers: { "User-Agent": "VerzCompanyBrain/1.0 (+site check)" } }),
      TIMEOUT_MS,
      "HTTP request"
    ),
    withTimeout(readCertificate(domain), TIMEOUT_MS, "TLS handshake"),
    withTimeout(
      (async () => ({
        a: await resolve4(domain).catch(() => [] as string[]),
        cname: await resolveCname(domain).catch(() => undefined),
      }))(),
      TIMEOUT_MS,
      "DNS lookup"
    ),
  ]);

  if (http.status === "fulfilled") {
    result.reachable = true;
    result.httpStatus = http.value.status;
    if (http.value.url && http.value.url.replace(/\/$/, "") !== `https://${domain}`) {
      result.finalUrl = http.value.url;
    }
    if (http.value.status >= 400) result.problems.push(`the site returns HTTP ${http.value.status}`);
  } else {
    result.problems.push(`could not load https://${domain} — ${http.reason?.message ?? http.reason}`);
  }

  if (ssl.status === "fulfilled" && ssl.value) {
    result.ssl = ssl.value;
    if (ssl.value.daysRemaining < 0) {
      result.problems.push(`the SSL certificate EXPIRED ${Math.abs(ssl.value.daysRemaining)} days ago`);
    } else if (ssl.value.daysRemaining <= 30) {
      result.problems.push(`the SSL certificate expires in ${ssl.value.daysRemaining} days`);
    }
    if (ssl.value.hostnameMismatch) {
      result.problems.push(`the certificate does not cover ${domain} — it is issued to ${ssl.value.subject}`);
    }
  } else if (ssl.status === "rejected") {
    result.problems.push(`could not read the SSL certificate — ${ssl.reason?.message ?? ssl.reason}`);
  }

  if (dns.status === "fulfilled") {
    result.dns = dns.value;
    if (!dns.value.a.length && !dns.value.cname?.length) {
      result.problems.push("the domain does not resolve — no A or CNAME record");
    }
  }

  return result;
}

/**
 * Does the live certificate agree with what we recorded?
 *
 * This comparison is the point of the whole file. Either direction is worth
 * saying out loud, and only one of them is visible from our own database:
 * a record that says "renewed" over a certificate that was not is a client
 * conversation waiting to happen.
 */
export function compareWithRecord(
  live: LiveCheck,
  recordedExpiry: string | null | undefined
): string | null {
  if (!live.ssl || !recordedExpiry) return null;

  const recorded = new Date(recordedExpiry);
  if (Number.isNaN(recorded.getTime())) return null;

  const actual = new Date(live.ssl.validTo);
  const driftDays = Math.round((actual.getTime() - recorded.getTime()) / 86_400_000);

  // A few days either way is renewal timing, not a discrepancy worth raising.
  if (Math.abs(driftDays) <= 3) return null;

  return driftDays > 0
    ? `Our record says the SSL expires ${recordedExpiry}, but the live certificate runs to ${live.ssl.validTo} — ${driftDays} days later. The record looks stale; it was probably renewed without being updated.`
    : `Our record says the SSL expires ${recordedExpiry}, but the live certificate expires ${live.ssl.validTo} — ${Math.abs(driftDays)} days EARLIER. Trust the certificate, not the record.`;
}
