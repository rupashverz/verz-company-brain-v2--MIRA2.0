/**
 * Domain allowlist for interactive (human) sign-in. Supabase's own magic-link
 * flow will happily send an OTP to any address — this is the actual
 * enforcement point, checked both when a session is minted (auth/callback)
 * and on every protected request (middleware), so a stale/forged session
 * can't outlive a policy change.
 */
export function isAllowedEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const domains = (process.env.BRAIN_ALLOWED_EMAIL_DOMAINS ?? "verzdesign.com")
    .split(",")
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
  const emailDomain = email.split("@")[1]?.toLowerCase();
  return !!emailDomain && domains.includes(emailDomain);
}

/**
 * Where a sign-in is allowed to land.
 *
 * `app/auth/callback/route.ts` used to redirect to `` `${origin}${redirect}` ``
 * over a raw query parameter, and **that is an open redirect**, reproduced
 * 2026-08-17 rather than suspected. The concatenation defends most shapes by
 * accident, which is what made it look safe:
 *
 *   ?redirect=/admin            -> host verz-company-brain.vercel.app   ok
 *   ?redirect=//evil.com        -> host verz-company-brain.vercel.app   ok
 *   ?redirect=https://evil.com  -> throws                               ok
 *   ?redirect=@evil.com         -> host EVIL.COM                        <-- escapes
 *
 * An `@` turns everything before it into a userinfo segment, so the origin we
 * pasted on the front becomes a username and the attacker's domain becomes the
 * host. The victim signs in for real and lands on someone else's page in the
 * one moment they have most reason to trust the site.
 *
 * ALLOWLIST THE SHAPE, do not blocklist the characters. A path we accept must
 * start with a single `/`, and that single rule covers `@`, `\`, protocol-
 * relative `//`, absolute URLs, and whatever encoding trick comes next.
 * Anything else falls back to the home page rather than being repaired, because
 * a redirect we cannot read is not one we should be guessing at.
 */
export function safeRedirectPath(value: string | null | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return "/";
  // A backslash is a path separator to the URL parser but not to a reader, so
  // `/\evil.com` looks relative and does not stay that way everywhere.
  if (value.includes("\\")) return "/";
  return value;
}

/**
 * Constant-time secret comparison, built on Web Crypto (`crypto.subtle`)
 * rather than Node's `crypto.timingSafeEqual` — this file is imported by
 * middleware.ts, which runs on the Edge Runtime and has no Node `crypto`
 * module. Web Crypto is available as a global in both the Edge Runtime and
 * Node 19+, so one implementation covers every caller (middleware.ts and the
 * Freshdesk/Laravel webhook routes, which run in the Node.js runtime).
 *
 * Hashing both sides to a fixed-length digest first means the comparison
 * never has to branch on mismatched input lengths (which would otherwise
 * leak timing on its own) — the loop below always walks the same 32 bytes
 * regardless of where a/b first differ.
 */
async function sha256(input: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return new Uint8Array(digest);
}

export async function safeCompare(a: string, b: string): Promise<boolean> {
  const [bufA, bufB] = await Promise.all([sha256(a), sha256(b)]);
  let diff = 0;
  for (let i = 0; i < bufA.length; i++) {
    diff |= bufA[i] ^ bufB[i];
  }
  return diff === 0;
}

/**
 * Shared-secret bypass for server-to-server callers (n8n, Dify, future
 * scheduled jobs) that have no human session to present. Checked ahead of
 * the Supabase session on /api/brain/* in middleware.ts.
 */
export async function hasValidServiceToken(headerValue: string | null): Promise<boolean> {
  const expected = process.env.BRAIN_SERVICE_TOKEN;
  if (!expected || !headerValue) return false;
  return safeCompare(headerValue, expected);
}
