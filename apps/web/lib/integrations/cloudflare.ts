/**
 * Cloudflare, read-only — roadmap 6.2.4.
 *
 * ── WHAT THIS IS FOR, AND HOW BIG IT ACTUALLY IS ──────────────────────────
 *
 * §6.2 checks a client's site as it really is rather than as a Lark row claims:
 * reachability, the redirect chain, the live certificate. Cloudflare is the one
 * layer a probe from outside cannot see through — a 200 with a good cert says
 * nothing about whether the zone is in Development Mode, whether Always Use
 * HTTPS is off, or whether SSL is set to Flexible (which serves the browser a
 * padlock over an unencrypted origin hop, and looks perfect from a probe).
 *
 * **MEASURED BEFORE ASKING FOR A CREDENTIAL, 2026-09-01: 12 of 147 live client
 * domains resolve to Cloudflare nameservers — 8%.** Lark independently records
 * 11 `CloudFlare Pro` service lines, which corroborates it from the other side.
 * So this covers roughly a dozen zones, not the estate, and that is written
 * here so nobody later reads a thin result as a broken integration.
 *
 * ── IT IS INERT WITHOUT A TOKEN, AND SAYS SO ──────────────────────────────
 *
 * No `CLOUDFLARE_API_TOKEN`, no calls: every function returns a `configured:
 * false` result rather than throwing or returning an empty one. **An empty
 * result and an unconfigured integration are different facts** — the same rule
 * `client_360` follows for null-vs-empty and `connection:test` follows for
 * `ok: null`. Nothing here is registered as a MIRA tool yet, deliberately: a
 * tool that answers "not configured" is a control that looks configured and is
 * not, which this console has shipped once already.
 *
 * ── READ-ONLY BY CONSTRUCTION, NOT BY CONVENTION ──────────────────────────
 *
 * Only GET is ever issued. CLAUDE.md's standing rule is that nothing is written
 * back to a source system, and Cloudflare is a source system for DNS and edge
 * configuration — a purge or a settings change from here would be the first
 * exception in the project, and it is not being made by accident.
 */

const API = "https://api.cloudflare.com/client/v4";

export type CfUnconfigured = { configured: false; reason: string };
export type CfResult<T> = ({ configured: true } & T) | CfUnconfigured;

function token(): string | null {
  const t = process.env.CLOUDFLARE_API_TOKEN?.trim();
  return t ? t : null;
}

async function cfGet<T>(path: string): Promise<{ ok: true; result: T } | { ok: false; error: string }> {
  const t = token();
  if (!t) return { ok: false, error: "CLOUDFLARE_API_TOKEN is not set" };
  try {
    const r = await fetch(`${API}${path}`, {
      headers: { authorization: `Bearer ${t}` },
      cache: "no-store",
    });
    const j = (await r.json()) as { success?: boolean; result?: T; errors?: Array<{ message?: string; code?: number }> };
    if (!r.ok || j.success === false) {
      // Cloudflare's own message, not a paraphrase: the two failures that
      // matter here — a token missing a scope and a token that cannot see a
      // zone — are told apart only by what it says.
      const msg = j.errors?.map((e) => `${e.code ?? ""} ${e.message ?? ""}`.trim()).join("; ") || `HTTP ${r.status}`;
      return { ok: false, error: msg };
    }
    return { ok: true, result: j.result as T };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Confirm the token works and say what it can see.
 *
 * `/user/tokens/verify` is deliberately NOT the whole check. It answers "is
 * this token valid", which a token with zero zone permissions also passes —
 * the same shape as the provider probe that answered a two-token prompt and
 * reported health production did not have. So this also lists zones, because
 * "valid" and "useful" are different claims.
 */
export async function verifyCloudflare(): Promise<
  CfResult<{ valid: boolean; zones: number; detail: string }>
> {
  if (!token()) return { configured: false, reason: "CLOUDFLARE_API_TOKEN is not set" };

  const v = await cfGet<{ status?: string }>("/user/tokens/verify");
  if (!v.ok) return { configured: true, valid: false, zones: 0, detail: v.error };

  const z = await cfGet<Array<{ id: string }>>("/zones?per_page=50");
  if (!z.ok) {
    return {
      configured: true,
      valid: true,
      zones: 0,
      detail: `token is valid and cannot list zones: ${z.error} — it is missing Zone:Read`,
    };
  }
  return {
    configured: true,
    valid: true,
    zones: z.result.length,
    detail: `token active, ${z.result.length} zone(s) visible`,
  };
}

export type CfZone = {
  id: string;
  name: string;
  status: string;
  plan: string | null;
  paused: boolean;
};

/** Every zone the token can see, paginated. */
export async function listZones(): Promise<CfResult<{ zones: CfZone[] }>> {
  if (!token()) return { configured: false, reason: "CLOUDFLARE_API_TOKEN is not set" };
  const zones: CfZone[] = [];
  for (let page = 1; page <= 10; page++) {
    const r = await cfGet<Array<{ id: string; name: string; status: string; paused?: boolean; plan?: { name?: string } }>>(
      `/zones?per_page=50&page=${page}`
    );
    if (!r.ok) return { configured: true, zones };
    for (const z of r.result) {
      zones.push({ id: z.id, name: z.name, status: z.status, plan: z.plan?.name ?? null, paused: Boolean(z.paused) });
    }
    if (r.result.length < 50) break;
  }
  return { configured: true, zones };
}

/**
 * The settings that change what a visitor actually gets — roadmap 6.2.4.
 *
 * Chosen because each one is invisible to an outside probe AND capable of
 * making a healthy-looking site wrong:
 *
 *   development_mode   caching bypassed; left on, the site is slow and the
 *                      origin takes every hit. It expires by itself, which is
 *                      exactly why nobody notices it is on
 *   ssl                `flexible` serves the BROWSER a padlock over an
 *                      unencrypted origin hop. A probe sees a valid cert
 *   always_use_https   off means http:// stays http://
 *   min_tls_version    an old floor is a compliance answer, not a warning
 *   browser_cache_ttl  a stale figure explains "why is my change not live"
 */
const WATCHED = ["development_mode", "ssl", "always_use_https", "min_tls_version", "browser_cache_ttl"] as const;

export async function zoneSettings(zoneId: string): Promise<CfResult<{ settings: Record<string, unknown> }>> {
  if (!token()) return { configured: false, reason: "CLOUDFLARE_API_TOKEN is not set" };
  const r = await cfGet<Array<{ id: string; value: unknown }>>(`/zones/${encodeURIComponent(zoneId)}/settings`);
  if (!r.ok) return { configured: true, settings: { error: r.error } };
  const out: Record<string, unknown> = {};
  for (const s of r.result) {
    if ((WATCHED as readonly string[]).includes(s.id)) out[s.id] = s.value;
  }
  return { configured: true, settings: out };
}
