/**
 * Cached access tokens with refresh-ahead.
 *
 * Three integrations need the same thing with different numbers:
 *   Lark    tenant_access_token   7200s  (2h)
 *   Xero    access token          1800s  (30m, with a rotating refresh token)
 *   Google  service-account JWT   3600s  (1h)
 *
 * Written once so there is one place where expiry is handled, rather than three
 * copies of the same off-by-one. `automation/n8n/workflows/01-morning-expiry-check.json`
 * is what happens without this: it reads LARK_TENANT_ACCESS_TOKEN as a static
 * env var, so it works for two hours and then silently stops.
 *
 * Cache is per-process and in-memory. On serverless that means each warm
 * instance holds its own, which is correct: tokens are cheap to fetch, and a
 * shared store would add a dependency for no benefit. Lark additionally caches
 * server-side and hands back the *same* token when more than 30 minutes remain,
 * so duplicate fetches across instances are not wasteful either.
 */

export interface TokenResult {
  token: string;
  /** Lifetime as reported by the provider, in seconds. */
  expiresInSeconds: number;
}

interface CacheEntry {
  token: string;
  /** Epoch ms after which this token must not be used. */
  expiresAtMs: number;
}

export interface TokenCache {
  /** Returns a valid token, fetching or refreshing only when needed. */
  get(): Promise<string>;
  /** Drop the cached token. Call this after a 401 so the next get() refetches. */
  invalidate(): void;
}

/**
 * @param name              Used in error messages, e.g. "lark".
 * @param fetcher           Performs the actual token request.
 * @param refreshAheadSeconds
 *        Treat the token as expired this long before it really expires, so a
 *        request in flight cannot outlive it. 600s suits Lark and Google; Xero's
 *        30-minute token wants something smaller, around 120s.
 */
export function createTokenCache(
  name: string,
  fetcher: () => Promise<TokenResult>,
  refreshAheadSeconds = 600
): TokenCache {
  let entry: CacheEntry | null = null;

  // Concurrent callers during a refresh share one in-flight request rather than
  // each firing their own. Without this, a cold start handling several requests
  // at once produces a thundering herd against the token endpoint.
  let inFlight: Promise<string> | null = null;

  async function refresh(): Promise<string> {
    const result = await fetcher();

    if (!result.token) {
      throw new Error(`[${name}] token endpoint returned an empty token`);
    }

    // Guard against a provider reporting a lifetime shorter than our refresh
    // window, which would otherwise mark every token expired on arrival.
    const lifetime = Math.max(result.expiresInSeconds, refreshAheadSeconds + 60);

    entry = {
      token: result.token,
      expiresAtMs: Date.now() + (lifetime - refreshAheadSeconds) * 1000,
    };

    return entry.token;
  }

  return {
    async get(): Promise<string> {
      if (entry && Date.now() < entry.expiresAtMs) {
        return entry.token;
      }

      if (inFlight) return inFlight;

      inFlight = refresh().finally(() => {
        inFlight = null;
      });

      return inFlight;
    },

    invalidate(): void {
      entry = null;
    },
  };
}
