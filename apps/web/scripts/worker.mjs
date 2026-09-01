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
 * THE SYNCS USED TO BE DELIBERATELY ABSENT HERE, and the condition that kept
 * them out has been met rather than waived. The original note read: *"It
 * becomes a job kind when there is a reason beyond tidiness — wanting its
 * attempts and errors as rows rather than as a log file is a real reason, and
 * it can wait for the queue to have run something less important first."*
 * `connection:test` was that something less important and has run in
 * production; the reason beyond tidiness is that a failed nightly sync is
 * currently re-runnable only over SSH, by somebody other than the person who
 * can see it failed. `sync:run` below, and it spawns the same file cron does
 * rather than importing it.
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

  /**
   * ── connection:test — roadmap 2.5.1.2 / 2.10.4.2 ─────────────────────────
   *
   * "Test a connection's credentials", from the console rather than from an
   * SSH session. The console has always REPORTED how the last run went and
   * been unable to ask the question itself.
   *
   * THIS IS THE FIRST JOB KIND WITH A REASON TO EXIST ON THIS BOX RATHER THAN
   * ANYWHERE ELSE, and that reason is Laravel: its MySQL host whitelists
   * source IPs, so the credentials cannot be verified from Vercel, from a
   * laptop, or from CI. Only from here. The other connections could be tested
   * from anywhere; they are handled together because a screen that can check
   * one credential and not the others teaches you to check elsewhere anyway.
   *
   * READ-ONLY, ALWAYS. `SELECT 1`, a one-row agent list, a token mint. A test
   * that could change anything would be a test nobody dares run, which is the
   * same as not having one.
   *
   * AND IT NEVER REPORTS "ok" FOR SOMETHING IT DID NOT TEST. Two of the seven
   * connections — `live_checks` and `ticket_synthesis` — are internal jobs
   * with no external credential to verify. They return `untestable` with the
   * reason, not `ok`. A green tick for a check that did not happen is the
   * defect this repository has recorded four times, and it would be
   * particularly cruel on a screen whose whole purpose is to tell you whether
   * a credential still works.
   */
  "connection:test": {
    // Generous: a MySQL connect against an unreachable host waits for the TCP
    // timeout, and that slow case is exactly the one worth reporting rather
    // than abandoning. Each probe carries its own shorter timeout below.
    leaseSeconds: 120,
    async run(job) {
      const key = job.payload?.key;
      if (!key) throw new Error("connection:test needs a payload key naming the connection");

      const started = Date.now();
      const result = await testConnection(key);
      return { ...result, key, by: WORKER_ID, ms: Date.now() - started, at: new Date().toISOString() };
    },
  },

  /**
   * ── sync:run — roadmap 2.4.5.3 / 2.5.1.3 / 2.10.4.1 ─────────────────────
   *
   * "Run a sync from the UI." The header of this registry used to say the
   * Laravel sync was deliberately NOT here, and the condition it set has now
   * been met, so the reasoning is worth restating rather than deleted:
   *
   *   "It becomes a job kind when there is a reason beyond tidiness — wanting
   *    its attempts and errors as rows rather than as a log file is a real
   *    reason, and it can wait for the queue to have run something less
   *    important first."
   *
   * `connection:test` was that something less important, and it has run in
   * production. The reason beyond tidiness is that a sync is currently
   * re-runnable only over SSH: when a nightly run fails, the person who can
   * see the failure on `/admin/platform/connections` is not the person with a
   * shell, and the gap between those two is measured in hours.
   *
   * ── IT RUNS THE SAME FILE CRON RUNS, AS A CHILD PROCESS ─────────────────
   *
   * Not an import. Three reasons, and the first is the load-bearing one:
   *
   *   1. **The sync scripts call `process.exit()`.** Importing one into this
   *      long-running worker would take the worker down with it on any exit
   *      path — including the ordinary "another run holds the lock" one.
   *   2. A crashed sync cannot corrupt the worker's own state or leak a MySQL
   *      connection into a process that lives for weeks.
   *   3. It is provably the same code path as the crontab, so a sync that
   *      works at 02:15 works from the button, and a fix to one is a fix to
   *      both. The image already carries `scripts/` — the worker and
   *      brain-sync are built from one Dockerfile precisely so this is true.
   *
   * ── THE SCRIPT NAME IS NEVER TAKEN FROM THE PAYLOAD ─────────────────────
   *
   * `RUNNABLE_SYNCS` maps a connection KEY to a fixed argv. A payload that
   * could name a file would make this an arbitrary-command endpoint behind an
   * admin session, and "the admin console is authenticated" is not an argument
   * for handing it a shell. An unknown key throws before anything spawns.
   *
   * ── EXIT 3 IS NOT A FAILURE ─────────────────────────────────────────────
   *
   * `claimSyncOrExit` (0196) exits 3 when another run holds the connection's
   * lock — the crontab's run, most likely. That is the lock working, so it is
   * reported as `skipped` and the job SUCCEEDS. Failing it would fill the dead
   * queue with rows describing correct behaviour, and teach whoever reads that
   * screen to skim it.
   */
  "sync:run": {
    // Must exceed the worst real run, not the typical one — a short lease
    // hands the job to a second worker while the first is still running it,
    // which is the double-delivery `claim_job` exists to prevent, and here it
    // would mean two syncs. MEASURED from `connection_runs`, 80 runs:
    // freshdesk max 452s, lark 67s, lark_directory 64s, laravel 15s. 1800s is
    // four times the worst observed and matches 0196's lease, so the queue and
    // the lock give up at the same moment rather than one covering for the
    // other.
    leaseSeconds: 1800,
    async run(job) {
      const key = job.payload?.key;
      const spec = RUNNABLE_SYNCS[key];
      if (!spec) {
        throw new Error(
          `sync:run has no script for connection '${key}' — add it to RUNNABLE_SYNCS rather than passing a path`
        );
      }

      const started = Date.now();
      const { code, tail } = await runScript(spec.argv, spec.timeoutMs ?? 1_500_000);
      const ms = Date.now() - started;

      // 3 is the lock refusing, and that is the lock working. See the header.
      if (code === 3) {
        return { ok: null, key, skipped: true, detail: tail || "another run holds this connection", ms, by: WORKER_ID };
      }
      if (code !== 0) {
        // Thrown, so the job's own retry and dead-letter handling applies and
        // the error text lands in `last_error` where the console reads it.
        throw new Error(`${spec.argv.join(" ")} exited ${code}\n${tail}`);
      }
      return { ok: true, key, detail: tail, ms, by: WORKER_ID, at: new Date().toISOString() };
    },
  },
};

/**
 * Which connections can be run from the console, and with what.
 *
 * A FIXED ARGV PER KEY. See the handler header — the payload names a
 * connection, never a file.
 *
 * `live_checks` and `ticket_synthesis` are absent for the same reason
 * `connection:test` reports them `untestable`: they have no sync script of
 * their own. `lark_directory` is absent because two scripts write it
 * (`sync-lark-users` and `sync-lark-group-members`) and running one of them
 * from a button labelled with the connection's name would do half of what the
 * label says. That is a UI question, not a queue one, and it is left open
 * rather than answered wrongly.
 */
const RUNNABLE_SYNCS = {
  laravel: { argv: ["scripts/sync-laravel.mjs"] },
  lark: { argv: ["scripts/sync-lark.mjs"] },
  freshdesk: { argv: ["scripts/sync-freshdesk.mjs"] },
  lark_wiki: { argv: ["scripts/sync-lark-wiki.mjs"] },
};

/**
 * Spawn one of the sync scripts and wait for it.
 *
 * KEEPS THE TAIL, NOT THE WHOLE LOG. A sync prints thousands of lines and the
 * result column is read on a web page; the last 4,000 characters carry the
 * summary and the error, which is what anybody reading this actually wants.
 * The full output is still in `docker logs`, because stdout is echoed through
 * rather than swallowed — a job kind whose progress is invisible from the host
 * is one nobody can debug when the row says only "exited 1".
 */
async function runScript(argv, timeoutMs) {
  const { spawn } = await import("node:child_process");
  return await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, argv, { cwd: process.cwd(), env: process.env });
    let buf = "";
    const keep = (chunk) => {
      const s = chunk.toString();
      process.stdout.write(s);
      buf = (buf + s).slice(-4000);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);

    // A hung sync would otherwise hold the lease until the reaper takes it and
    // hands the same job to another worker — two syncs, which is the one
    // outcome all of this exists to prevent. Killed well inside the lease.
    const killer = setTimeout(() => {
      buf += `\n[worker] killed after ${Math.round(timeoutMs / 1000)}s`;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.on("error", (err) => {
      clearTimeout(killer);
      reject(err);
    });
    child.on("close", (code, signal) => {
      clearTimeout(killer);
      resolve({ code: code ?? (signal ? 137 : 1), tail: buf.trim() });
    });
  });
}

/**
 * Per-connection probes. Each returns { ok, detail } or throws.
 *
 * The timeouts are deliberate and short: this runs behind a button somebody is
 * watching, and "still spinning" is a worse answer than "could not reach it in
 * ten seconds". A hung probe would also hold the job lease, which is the one
 * way this could affect anything else on the queue.
 */
async function testConnection(key) {
  const timeout = (ms, what) =>
    new Promise((_, rej) => setTimeout(() => rej(new Error(`${what} timed out after ${ms}ms`)), ms));

  const larkToken = async () => {
    const r = await Promise.race([
      fetch("https://open.larksuite.com/open-apis/auth/v3/tenant_access_token/internal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ app_id: env.LARK_APP_ID, app_secret: env.LARK_APP_SECRET }),
      }),
      timeout(10_000, "Lark token"),
    ]);
    const j = await r.json();
    if (!j.tenant_access_token) throw new Error(`Lark refused: code ${j.code} ${j.msg ?? ""}`.trim());
    return { ok: true, detail: `minted a tenant token, expires in ${j.expire}s` };
  };

  switch (key) {
    case "laravel": {
      // THE ONE THAT CAN ONLY BE DONE HERE. mysql2 is already in this image
      // because sync-laravel.mjs uses it.
      const mysql = (await import("mysql2/promise")).default;
      let conn;
      try {
        conn = await Promise.race([
          mysql.createConnection({
            host: env.LARAVEL_DB_HOST,
            port: Number(env.LARAVEL_DB_PORT ?? 3306),
            user: env.LARAVEL_DB_USER,
            password: env.LARAVEL_DB_PASSWORD,
            database: env.LARAVEL_DB_NAME,
            connectTimeout: 10_000,
          }),
          timeout(12_000, "MySQL connect"),
        ]);
        // SELECT 1 proves the credential. The row count proves the GRANT still
        // covers the table the sync actually reads — a user who can connect
        // but has lost SELECT on `maintenances` would otherwise pass a
        // connection test and fail every sync.
        const [rows] = await conn.query("select count(*) as n from maintenances");
        return { ok: true, detail: `connected as ${env.LARAVEL_DB_USER}, ${rows[0].n} maintenance rows readable` };
      } finally {
        if (conn) await conn.end().catch(() => {});
      }
    }

    case "freshdesk": {
      const auth = Buffer.from(`${env.FRESHDESK_API_KEY}:X`).toString("base64");
      const r = await Promise.race([
        fetch(`https://${env.FRESHDESK_DOMAIN}/api/v2/agents?per_page=1`, {
          headers: { Authorization: `Basic ${auth}` },
        }),
        timeout(10_000, "Freshdesk"),
      ]);
      if (!r.ok) throw new Error(`Freshdesk answered HTTP ${r.status}`);
      const agents = await r.json();
      return { ok: true, detail: `authenticated against ${env.FRESHDESK_DOMAIN}, ${agents.length} agent row read` };
    }

    case "lark":
    case "lark_directory":
    case "lark_wiki":
      return await larkToken();

    case "live_checks":
    case "ticket_synthesis":
      // NOT ok. See the handler header — these have no external credential,
      // and saying so is the honest answer.
      return {
        ok: null,
        detail: "no external credential to test — this is an internal job, so its health is its last run, not a login",
      };

    default:
      throw new Error(`no probe for connection '${key}' — add one rather than reporting a pass`);
  }
}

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
