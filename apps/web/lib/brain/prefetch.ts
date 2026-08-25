/**
 * 16.A.7 — PRE-EMPTIVE FIRST LOOKUP, the cache half.
 *
 * Plain types, no path aliases, nothing non-erasable — raw Node loads this
 * file directly from the eval runner, same discipline as
 * lib/brain/prefetch-candidates.ts and lib/brain/eval-suite.ts.
 *
 * ── DELIBERATELY GENERIC ─────────────────────────────────────────────────
 *
 * This module knows nothing about `search_clients`, `executeBrainTool`, or
 * Supabase — the caller supplies the runner (a zero-argument function
 * returning a promise) and the key it will look the result up under later.
 * That is not abstraction for its own sake: `tools.ts` needs to CONSUME a
 * prefetch from inside `executeBrainTool`'s own "search_clients" case, and
 * route.ts needs to FIRE one using `executeBrainTool` as the runner. If this
 * file imported `executeBrainTool` to build that runner itself, tools.ts's
 * existing import of this module (to consume) would close a cycle. Handing
 * the runner in from outside avoids that entirely, and happens to make this
 * file trivial to unit-test without a database.
 *
 * ── THE SAFETY PROPERTIES THIS MUST HOLD, AND HOW ───────────────────────────
 *
 * 1. NEVER BLOCKS THE CALLER. `firePrefetch` calls `runner()` and returns
 *    immediately — it does not `await` the result. The caller (route.ts)
 *    fires this, then goes on to run `routeQuestion()` and the rest of
 *    request setup on the same tick; the speculative Postgres work happens
 *    concurrently with that, not before it.
 *
 * 2. NEVER THROWS, NEVER PRODUCES AN UNHANDLED REJECTION. `runner()`'s
 *    promise is immediately `.then()`-wrapped into one that always resolves
 *    — to `{ok:true, result}` or `{ok:false}` — so nothing downstream ever
 *    awaits a rejected promise, regardless of whether anyone ever calls
 *    `consumePrefetch` for this entry at all.
 *
 * 3. A WRONG GUESS DEGRADES TO EXACTLY TODAY'S BEHAVIOUR. `consumePrefetch`
 *    returns `{hit:false}` for a miss, a stale entry, or a failed runner —
 *    the caller's only correct response to any of those is "run the tool for
 *    real", which is what happens when execution falls through the case body
 *    unchanged. There is no path from a wrong prefetch to a wrong ANSWER.
 *
 * 4. NAMESPACED SO TWO REQUESTS CAN NEVER COLLIDE. Every key is prefixed by
 *    `conversationId`, minted fresh (`crypto.randomUUID()`) before any of
 *    this runs (see route.ts) — so this module-level store surviving across
 *    warm serverless invocations is fine: two different questions asking
 *    about the same client still get two different keys.
 *
 * 5. BOUNDED MEMORY EVEN IF CLEANUP NEVER RUNS. route.ts calls
 *    `clearPrefetch(conversationId)` on every exit path it can reach, but a
 *    platform-level kill (Vercel's hard timeout — see reasoner.ts's
 *    WALL_CLOCK_BUDGET_MS header for the 2026-08-20 incident this describes)
 *    means NOTHING in the function runs afterward, cleanup included. MAX_AGE_MS
 *    is the backstop: `sweep()` runs on every `firePrefetch` call and drops
 *    anything older than that, so an orphaned entry outlives its request by
 *    at most two minutes, not forever.
 */

interface Entry {
  /** Always resolves — never rejects. See safety property 2 above. */
  settled: Promise<{ ok: true; result: unknown } | { ok: false }>;
  startedAt: number;
}

// Module-level by design (safety property 4). Not per-request: there is no
// per-request object to hang this off before the request itself has decided
// what a "request" even means (channel resolution, identity, etc. all still
// need to run first).
const store = new Map<string, Entry>();

// Generous relative to a request's own lifecycle: reasoner.ts's own
// WALL_CLOCK_BUDGET_MS is 100s (16.A.13.3 raised it from 85s AND re-based it
// onto the request's own clock, so it now bounds the same span this TTL does)
// and Vercel's maxDuration on this route is 120s.
// This only ever needs to outlive ONE request; it is not a cross-request
// cache (see safety property 4), so a longer TTL buys nothing and a shorter
// one risks expiring a genuinely slow request's own prefetch out from under
// it.
export const MAX_AGE_MS = 120_000;

function normalise(query: string): string {
  return query.trim().toLowerCase();
}

function makeKey(conversationId: string, query: string): string {
  return `${conversationId}::${normalise(query)}`;
}

/** Drop anything older than MAX_AGE_MS. Runs on every fire, so the store cannot grow past what a handful of concurrent requests actually produced. */
function sweep(now: number): void {
  for (const [k, e] of store) {
    if (now - e.startedAt > MAX_AGE_MS) store.delete(k);
  }
}

/**
 * Fire a speculative call, keyed to (conversationId, query). Fire-and-forget
 * by design — see safety property 1. Call this BEFORE anything the caller
 * wants to run concurrently with it, not after.
 *
 * A blank conversationId or query is refused rather than silently namespaced
 * under an empty string, which could otherwise let two different callers
 * that both forgot to pass one collide.
 */
export function firePrefetch(conversationId: string, query: string, runner: () => Promise<unknown>): void {
  if (!conversationId || !query.trim()) return;
  const now = Date.now();
  sweep(now);

  const settled = runner().then(
    (result) => ({ ok: true as const, result }),
    (err) => {
      // Logged here, once, because this is the only place that will ever see
      // this specific rejection — a caller that never consumes this entry
      // would otherwise lose the failure entirely, and one that does consume
      // it only sees {hit:false}, which correctly says nothing about WHY.
      console.warn(
        `[prefetch] speculative call failed, degrading to no-op — ${err instanceof Error ? err.message : String(err)}`
      );
      return { ok: false as const };
    }
  );

  store.set(makeKey(conversationId, query), { settled, startedAt: now });
}

/**
 * Look up a still-fresh prefetch for this exact (conversationId, query).
 *
 * Matching is EXACT (after trim+lowercase), deliberately — see
 * prefetch-candidates.ts's header for why the candidates fired are chosen so
 * that the model's own later query is likely to equal one of them verbatim,
 * rather than trying to fuzzy-match here. A looser match here could not fix a
 * candidate that was wrong to begin with; it could only make a coincidental
 * one-word overlap look like a real hit.
 */
export async function consumePrefetch(
  conversationId: string | null | undefined,
  query: string
): Promise<{ hit: true; result: unknown } | { hit: false }> {
  if (!conversationId || !query.trim()) return { hit: false };
  const k = makeKey(conversationId, query);
  const entry = store.get(k);
  if (!entry) return { hit: false };
  if (Date.now() - entry.startedAt > MAX_AGE_MS) {
    store.delete(k);
    return { hit: false };
  }

  const settled = await entry.settled;
  return settled.ok ? { hit: true, result: settled.result } : { hit: false };
}

/** Drop every entry for one finished request. See safety property 5 for why this is best-effort, not the only guard. */
export function clearPrefetch(conversationId: string | null | undefined): void {
  if (!conversationId) return;
  const prefix = `${conversationId}::`;
  for (const k of store.keys()) {
    if (k.startsWith(prefix)) store.delete(k);
  }
}

/** Test-only: how many entries are live right now, so an eval can assert the sweep and clearPrefetch actually shrink the store rather than merely returning without checking. */
export function _debugStoreSize(): number {
  return store.size;
}
