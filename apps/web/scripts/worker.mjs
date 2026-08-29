#!/usr/bin/env node
/**
 * 16.D.5.7 — the always-on worker.
 *
 * Claims jobs from the `jobs` table (0167/0168), runs them, reports the
 * outcome, and returns abandoned ones to the queue. It is the consumer half
 * of "jobs are rows; the consumer is small".
 *
 * ── WHAT THIS MAY AND MAY NOT RUN ───────────────────────────────────────────
 *
 * TASK LANE ONLY. ADR §15.2 rejected "everything on one VPS" because it would
 * put the ~95% of traffic that is questions behind a single point of failure.
 * If this process or its host dies, queued work stalls and MIRA keeps
 * answering from Vercel. That property is what makes it acceptable to run this
 * on a box shared with an unrelated project, so it is a rule about what may be
 * enqueued rather than an observation about today's handlers.
 *
 * ── ONE JOB AT A TIME, ON PURPOSE ───────────────────────────────────────────
 *
 * No internal concurrency. The host is shared with somebody else's project, and
 * the failure this avoids is not a slow queue — it is N jobs deciding together
 * that they need memory. Throughput, if it is ever the constraint, is a second
 * container with its own `WORKER_ID`, which the claim function already supports
 * correctly: `for update skip locked` is exactly what makes two workers safe.
 * Adding threads here would make that harder, not easier.
 *
 * ── AN UNKNOWN KIND GOES DEAD, IT DOES NOT RETRY ────────────────────────────
 *
 * A job whose `kind` has no handler cannot succeed on the fifth attempt any
 * more than the first. Retrying it burns the queue's attention and writes four
 * more identical errors. It is failed straight to `dead` with `max_attempts`
 * worth of attempts consumed, so it is visible as a dead row rather than as a
 * log line nobody greps.
 *
 * ── THE LEASE IS SIZED PER KIND, AND THAT IS THE ONE THING TO GET RIGHT ─────
 *
 * A lease shorter than the work means the reaper hands the job to a second
 * worker while the first is still running it — the double-delivery the claim
 * function exists to prevent, reintroduced from above. Each handler therefore
 * declares `leaseSeconds`, and it must exceed that handler's worst case, not
 * its typical one.
 *
 * ── SHUTDOWN FINISHES THE JOB IN HAND ───────────────────────────────────────
 *
 * On SIGTERM the loop stops taking new work and waits for the current job.
 * Docker sends SIGTERM then SIGKILL after a grace period; being killed
 * mid-job is survivable — that is what the lease is for — but finishing
 * cleanly means no spurious attempt and no reaper delay on every deploy.
 */
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";

const WORKER_ID = process.env.WORKER_ID || `worker-${process.pid}`;
const IDLE_MS = Number(process.env.WORKER_IDLE_MS || 5000);
const IDLE_MAX_MS = Number(process.env.WORKER_IDLE_MAX_MS || 30_000);
const REAP_EVERY_MS = Number(process.env.WORKER_REAP_MS || 60_000);
const ONCE = process.argv.includes("--once");

/**
 * The handler registry.
 *
 * `leaseSeconds` must exceed the handler's WORST case. See the header.
 *
 * Deliberately NOT here: the Laravel sync. It runs on cron from this same box
 * and works (exit 0, 19 integrity checks). Moving a working production path
 * onto new infrastructure on the day that infrastructure is born is how you
 * lose both. It becomes a job kind when there is a reason beyond tidiness —
 * wanting its attempts and errors as rows rather than as a log file is a real
 * reason, and it can wait for the queue to have run something less important
 * first.
 */
const HANDLERS = {
  /**
   * The liveness kind. Its whole job is to prove the loop end to end —
   * enqueue from anywhere, watch a worker on the VPS claim it, run it, and
   * write a result — without needing a real workload to exist first.
   *
   * It is not a placeholder for a real handler and should not grow into one.
   */
  "worker:echo": {
    leaseSeconds: 30,
    async run(job) {
      return { echoed: job.payload ?? null, by: WORKER_ID, at: new Date().toISOString() };
    },
  },
};

const env = loadEnvLocal();
const sb = v2Client(env); // exits 2 if this is not v2's project ref

let stopping = false;
let running = false;

/** Current idle interval, doubling toward IDLE_MAX_MS and reset by any work. */
let idleMs = IDLE_MS;
let lastLoggedIdle = 0;

/** Sub-second values round to "0s", which reads as a broken worker rather than
 *  a fast one. Only the tests use them, but a log line that looks wrong gets
 *  investigated, and that costs somebody an afternoon. */
const humanMs = (ms) => (ms >= 1000 ? `${Math.round(ms / 1000)}s` : `${ms}ms`);

const log = (...a) => console.log(new Date().toISOString(), `[${WORKER_ID}]`, ...a);

async function claim(kinds) {
  const { data, error } = await sb.rpc("claim_job", {
    p_worker: WORKER_ID,
    p_lease_seconds: 300,
    p_kinds: kinds,
  });
  if (error) throw new Error(`claim_job: ${error.message}`);
  return Array.isArray(data) ? (data[0] ?? null) : (data ?? null);
}

/**
 * Claim with the lease the KIND wants, not a fixed one.
 *
 * Two round trips rather than one: claim to find out what the job is, then
 * extend the lease to suit it. The alternative — a single lease long enough
 * for the slowest possible handler — would leave a crashed short job
 * unreclaimable for that whole period. `claim_job` cannot size the lease
 * itself because the handler table lives here, not in the database, and
 * putting it in both is the two-places-that-disagree failure this repo keeps
 * re-learning.
 */
async function claimAndSize() {
  // CLAIMS EVERY KIND, not just the ones it handles. Filtering to known kinds
  // is the obvious choice and is wrong while there is one worker: a kind
  // nobody handles would sit `pending` forever, claimable by no one, visible
  // as nothing — the silent-starvation version of the row-of-nulls bug 0168
  // fixed. Claiming it and dead-lettering it makes the mistake a row.
  //
  // THIS INVERTS THE DAY A SECOND WORKER WITH A DIFFERENT HANDLER SET EXISTS.
  // Then unfiltered claiming means worker A dead-letters worker B's jobs, and
  // the fix is both halves together: pass `p_kinds` here, and move
  // dead-lettering to a separate sweeper that knows the union of all handlers.
  // Doing only the first half re-creates the silent starvation; doing only the
  // second is harmless but pointless. Named here because a future session will
  // meet this at the moment it adds the second worker, not before.
  const job = await claim(null);
  if (!job) return null;
  const handler = HANDLERS[job.kind];
  if (handler && handler.leaseSeconds > 300) {
    const { error } = await sb
      .from("jobs")
      .update({ lease_expires_at: new Date(Date.now() + handler.leaseSeconds * 1000).toISOString() })
      .eq("id", job.id)
      .eq("locked_by", WORKER_ID); // never extend a lease we no longer hold
    if (error) log("WARN could not extend lease:", error.message);
  }
  return job;
}

async function runOne(job) {
  const handler = HANDLERS[job.kind];

  if (!handler) {
    // Straight to dead — see the header. p_retry_in_seconds is irrelevant
    // because fail_job will not re-queue once attempts have reached the cap,
    // and we send the cap by exhausting it in one report.
    log(`UNKNOWN kind '${job.kind}' — failing to dead`);
    await sb
      .from("jobs")
      .update({ attempts: job.max_attempts })
      .eq("id", job.id)
      .eq("locked_by", WORKER_ID);
    const { error } = await sb.rpc("fail_job", {
      p_id: job.id,
      p_error: `no handler registered for kind '${job.kind}'`,
      p_retry_in_seconds: 0,
    });
    if (error) log("WARN fail_job:", error.message);
    return;
  }

  const started = Date.now();
  try {
    const result = await handler.run(job);
    const { error } = await sb.rpc("complete_job", { p_id: job.id, p_result: result ?? null });
    if (error) throw new Error(`complete_job: ${error.message}`);
    log(`done ${job.kind} ${job.id} in ${Date.now() - started}ms`);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    log(`FAILED ${job.kind} ${job.id} after ${Date.now() - started}ms: ${message}`);
    // Exponential-ish backoff on the attempt already recorded at claim.
    const backoff = Math.min(60 * 2 ** Math.max(0, job.attempts - 1), 3600);
    const { error } = await sb.rpc("fail_job", {
      p_id: job.id,
      p_error: message.slice(0, 2000),
      p_retry_in_seconds: backoff,
    });
    if (error) log("WARN fail_job:", error.message);
  }
}

async function reap() {
  const { data, error } = await sb.rpc("reap_expired_jobs");
  if (error) {
    log("WARN reap_expired_jobs:", error.message);
    return;
  }
  if (data?.length) log(`reaped ${data.length} abandoned job(s):`, data.map((r) => r.id).join(", "));
}

async function main() {
  log(`starting — kinds: ${Object.keys(HANDLERS).join(", ") || "(none)"}`);

  for (const sig of ["SIGTERM", "SIGINT"]) {
    process.on(sig, () => {
      if (stopping) return;
      stopping = true;
      log(`${sig} — finishing current job, then exiting`);
      if (!running) process.exit(0);
    });
  }

  let lastReap = 0;

  while (!stopping) {
    if (Date.now() - lastReap > REAP_EVERY_MS) {
      lastReap = Date.now();
      await reap().catch((e) => log("WARN reap threw:", String(e)));
    }

    let job = null;
    try {
      job = await claimAndSize();
    } catch (e) {
      // A database blip must not kill the process; the restart policy would
      // hide it as a crash loop rather than reporting it.
      log("WARN claim failed:", String(e));
      await sleep(IDLE_MS);
      continue;
    }

    if (!job) {
      if (ONCE) {
        log("--once: nothing to do");
        return;
      }
      // BACK OFF WHILE IDLE. At a flat 5s this is ~17,000 database round trips
      // a day to discover, almost every time, that a queue carrying a handful
      // of jobs is empty. Doubling to a 30s ceiling cuts that by roughly 5x and
      // costs at most 30s of latency on a job nobody is watching — this is the
      // task lane, where the design already says minutes are acceptable.
      //
      // Reset to the floor the instant work appears, so a burst is handled at
      // full speed rather than at whatever interval the last quiet hour left
      // behind. That asymmetry is the whole point: slow to give up, instant to
      // resume.
      idleMs = Math.min(idleMs * 2, IDLE_MAX_MS);
      if (idleMs !== lastLoggedIdle) {
        // Logged, because a worker that silently slows down is
        // indistinguishable from one that has stopped claiming.
        log(`idle — polling every ${humanMs(idleMs)}`);
        lastLoggedIdle = idleMs;
      }
      // Jitter, so N workers do not converge on the same poll instant.
      await sleep(idleMs + Math.floor(Math.random() * 1000));
      continue;
    }

    if (idleMs !== IDLE_MS) {
      idleMs = IDLE_MS;
      lastLoggedIdle = 0;
      log(`work found — back to ${humanMs(IDLE_MS)} polling`);
    }

    running = true;
    await runOne(job);
    running = false;

    if (ONCE) return;
    if (stopping) break;
  }

  log("stopped");
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

main().catch((e) => {
  log("FATAL", e);
  // exitCode, not process.exit — supabase-js holds an undici keep-alive socket
  // and process.exit() while it is open aborts Node on Windows (see 15.4.2.2).
  process.exitCode = 1;
});
