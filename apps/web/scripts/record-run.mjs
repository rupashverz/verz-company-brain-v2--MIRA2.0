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
 * SINCE 0065 IT ALSO KEEPS THE HISTORY. The three `last_run_*` columns are
 * overwritten every run, so they can only ever say what is true now — which is
 * the one thing already visible. "Has this been failing all week or once
 * tonight?" needs the previous runs, and they were being discarded twice a day.
 * Both writes happen in this one call, so the row and the history cannot
 * disagree.
 *
 * THE INSERT COMES FIRST, deliberately. If only one of the two writes can
 * land, the durable append-only record is the one worth keeping: the summary
 * columns are rebuildable from it, and it is not rebuildable from them.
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

export async function recordRun(connectionKey, { status, summary, details, durationMs } = {}) {
  try {
    const supabase = clientFromEnv();
    if (!supabase) return;
    const now = new Date().toISOString();
    const finalStatus = status ?? "ok";

    // The history first — see the header. A summary object is stored whole in
    // `details`; a summary string is the human line and stays in `summary`.
    const { error: histError } = await supabase.from("connection_runs").insert({
      connection_key: connectionKey,
      status: finalStatus,
      summary: typeof summary === "string" ? summary.slice(0, 500) : null,
      details: summary && typeof summary === "object" ? { ...summary, ...(details ?? {}) } : (details ?? null),
      // Nobody has to pass this and nobody has to remember to start a timer:
      // recordRun() is called at the end of the script, so the process's own
      // uptime IS the run duration. A sync that starts taking four times as
      // long is a problem well before it is a failure, and nothing was
      // measuring it. Falls back to an explicit value if a caller has one.
      duration_ms: Number.isFinite(durationMs) ? Math.round(durationMs) : Math.round(process.uptime() * 1000),
      created_at: now,
    });

    // Reported, never thrown, and NOT allowed to skip the update below. A sync
    // that ran correctly must not look failed because its bookkeeping did not
    // land, and losing one of the two writes is better than losing both.
    if (histError) {
      const missing = /relation .* does not exist|schema cache/i.test(histError.message ?? "");
      console.warn(
        missing
          ? `  (no run history recorded: migration 0065 has not been applied yet — the connection row is still up to date)`
          : `  (could not record run history for "${connectionKey}": ${histError.message})`
      );
    }

    const { error } = await supabase
      .from("connections")
      .update({
        last_run_at: now,
        last_run_status: finalStatus,
        last_run_summary: typeof summary === "string" ? summary.slice(0, 500) : summary ?? null,
        updated_at: now,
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

/**
 * ── ONE RUN OF A SYNC AT A TIME (0196, roadmap 2.4.5.3) ────────────────────
 *
 * These two live here rather than in a file of their own for one reason:
 * every sync script already imports `recordRun` from this module, so taking
 * the lock costs an existing import and one line at the top of main(). A new
 * module would be a fifth thing each script has to remember, and the scripts
 * that forgot would be exactly the ones that could still collide.
 *
 * **The collision this prevents is the console button against the crontab**,
 * not two button presses — the route already dedupes those. Cron runs
 * `docker compose run --rm brain-sync node scripts/sync-laravel.mjs`, a
 * different container with no row in `jobs`, so the queue cannot see it and
 * only a lock both paths take can. Which is why this is called from the SCRIPT
 * and not from the worker handler: the script is the one thing both paths run.
 *
 * ── FAILING OPEN IS THE DECISION, NOT AN OVERSIGHT ─────────────────────────
 *
 * An error reaching Supabase, an unapplied 0196, a renamed function — all of
 * them return `true` and let the sync proceed. A sync that silently stops
 * running because its bookkeeping was unreachable is worse than a rare
 * double-run: the double-run leaves evidence in the data and is repairable,
 * and the silence is neither. Only a genuine `acquired: false` — somebody
 * else's live lease — stops a run.
 */
const SYNC_HOLDER =
  process.env.SYNC_HOLDER ||
  process.env.WORKER_ID ||
  `${process.env.HOSTNAME || "host"}:${process.pid}`;

/**
 * Take the lock for `connectionKey`, or report who has it.
 *
 * Returns { ok, holder, since, reason }. `ok: false` is the only answer a
 * caller should stop on.
 */
export async function acquireSyncSlot(connectionKey, { leaseSeconds = 1800, holder = SYNC_HOLDER } = {}) {
  try {
    const supabase = clientFromEnv();
    if (!supabase) return { ok: true, holder, reason: "no credentials to check the lock with" };

    const { data, error } = await supabase.rpc("acquire_sync_lock", {
      p_key: connectionKey,
      p_holder: holder,
      p_lease_seconds: leaseSeconds,
    });

    if (error) {
      // Named rather than swallowed: a missing function is a migration nobody
      // applied, and that is worth one line of output on every run until
      // somebody applies it.
      console.warn(`  (sync lock unavailable for "${connectionKey}": ${error.message} — proceeding without it)`);
      return { ok: true, holder, reason: error.message };
    }
    if (data?.acquired) return { ok: true, holder, since: data.since };
    return {
      ok: false,
      holder: data?.holder ?? "another process",
      since: data?.since ?? null,
      reason: `"${connectionKey}" is already being synced by ${data?.holder ?? "another process"}`,
    };
  } catch (err) {
    console.warn(`  (sync lock unavailable for "${connectionKey}": ${err.message ?? err} — proceeding without it)`);
    return { ok: true, holder, reason: String(err?.message ?? err) };
  }
}

/**
 * Give the lock back. Never throws, for the same reason `recordRun` does not:
 * a sync that finished correctly must not report a failure because its
 * bookkeeping could not be cleared. The lease expiry is the backstop if this
 * never runs at all.
 */
export async function releaseSyncSlot(connectionKey, { holder = SYNC_HOLDER } = {}) {
  try {
    const supabase = clientFromEnv();
    if (!supabase) return;
    await supabase.rpc("release_sync_lock", { p_key: connectionKey, p_holder: holder });
  } catch {
    /* the lease expires on its own — see 0196 */
  }
}

/**
 * The one-line form for a sync script: take the lock or leave.
 *
 * EXIT 3, not 0 and not 1. Zero would tell cron the sync ran when it did not,
 * which is the "status column that is always wrong" this file's header
 * already argues against. One is indistinguishable from a real failure. Three
 * says something specific happened, and the line above it says what.
 */
export async function claimSyncOrExit(connectionKey, options) {
  const slot = await acquireSyncSlot(connectionKey, options);
  if (slot.ok) return slot;
  console.error(`SKIPPED: ${slot.reason}${slot.since ? ` (since ${slot.since})` : ""}.`);
  console.error("Nothing was written. Re-run once that finishes, or wait for the lease to expire.");
  process.exit(3);
}
