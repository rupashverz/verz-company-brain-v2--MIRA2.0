/**
 * Record what a sync did, onto its `connections` row.
 *
 * WHY THIS EXISTS
 *
 * The admin console's per-assistant Data sources table reads
 * `connections.last_run_at` / `last_run_status`. Nothing wrote them, so it
 * said "never run" about the Freshdesk sync — which runs every night at 02:00
 * SGT and has done for days.
 *
 * A status column that is always wrong is worse than no column. It teaches
 * whoever reads the console to distrust it, and the next genuinely-stale sync
 * gets ignored along with the false one.
 *
 * THE PART THAT ACTUALLY MATTERS: RECORD FAILURES TOO.
 *
 * The obvious implementation writes `ok` at the end of a successful run. That
 * leaves a crashed sync showing its last SUCCESS — so a sync that has been
 * broken for a week is indistinguishable from one that simply ran a week ago,
 * which is precisely the confusion this is meant to end. So `main().catch()`
 * records `failed` with the error, and integrity-check failures record
 * `degraded` rather than `ok`: the data landed, but something about it did not
 * reconcile, and that is neither success nor failure.
 *
 * Never throws. A sync that completed correctly must not be reported as failed
 * because its own bookkeeping row could not be written — the bookkeeping is the
 * least important thing this script does.
 *
 * MAKES ITS OWN CLIENT rather than taking one. Every sync builds its client
 * inside main(), so a crash handler outside main() has none in scope — and the
 * crash handler is exactly where this must still work. Taking a client would
 * mean each script hoisting its own to module scope: four edits, four chances
 * to get it wrong, for a row that is written twice a day.
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";

function clientFromEnv() {
  const env = { ...process.env };
  // Same .env.local convention as every other script here; process.env wins so
  // GitHub Actions (which has no .env.local) works unchanged.
  try {
    for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m && !env[m[1]]) env[m[1]] = m[2].trim();
    }
  } catch {
    /* no .env.local in CI — process.env is the source there */
  }
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return null;
  return createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
  });
}

export async function recordRun(connectionKey, { status, summary } = {}) {
  try {
    const supabase = clientFromEnv();
    if (!supabase) return;
    const { error } = await supabase
      .from("connections")
      .update({
        last_run_at: new Date().toISOString(),
        last_run_status: status ?? "ok",
        last_run_summary: typeof summary === "string" ? summary.slice(0, 500) : summary ?? null,
        updated_at: new Date().toISOString(),
      })
      .eq("key", connectionKey);

    if (error) {
      console.warn(`  (could not record the run against connection "${connectionKey}": ${error.message})`);
    }
  } catch (err) {
    console.warn(`  (could not record the run against connection "${connectionKey}": ${err.message ?? err})`);
  }
}

/**
 * Turn a verifySync() verdict into a status.
 *
 * 'degraded' is deliberately its own state. The rows were written, so calling
 * it 'failed' would send someone hunting for a sync that never happened; the
 * checks did not pass, so calling it 'ok' hides the thing the checks exist to
 * surface.
 */
export function statusFromVerdict(verdict) {
  if (!verdict) return "ok";
  return verdict.failed > 0 ? "degraded" : "ok";
}
