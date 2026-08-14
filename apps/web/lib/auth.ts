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
