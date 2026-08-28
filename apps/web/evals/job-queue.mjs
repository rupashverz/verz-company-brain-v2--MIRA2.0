/**
 * 16.D.5 — the async queue's claim semantics, against the real database.
 *
 * WHAT THIS SUITE IS ACTUALLY FOR. Everything else in the queue is ordinary
 * CRUD; the one part that is easy to get subtly wrong, and silently, is "two
 * workers must never take the same job". A queue that double-delivers does not
 * error — it runs the work twice, and for the Laravel sync that means two
 * concurrent writes against a MySQL host we do not control.
 *
 * PROVE-IT-CAN-FAIL IS THE POINT OF SECTION 3. A concurrency assertion that
 * passes is worthless unless the harness can detect the failure it claims to
 * rule out. So this file implements the NAIVE claim — SELECT a pending row,
 * then UPDATE it, the two-round-trip version anyone would write first — and
 * runs it under the same concurrency, expecting it to double-claim. If the
 * naive version ALSO comes out clean, the test is not exercising concurrency
 * at all and section 2's pass means nothing. Same discipline as
 * reasoner-conformance.mjs's seeded-bad-input section (16.C.2.4).
 *
 * LIVE, AND THEREFORE SKIPPED IN CI AND IN gate:push. It needs the service
 * role. `loadEnvLocal()` returns no credentials under GATE_OFFLINE=1 or where
 * there is no .env.local, and this file prints SKIPPED and exits 0 — the same
 * contract every other live suite here follows (16.C.5).
 *
 * IT CLEANS UP AFTER ITSELF. Every row it writes carries a `kind` prefixed
 * with EVAL_KIND_PREFIX and is deleted at the end, pass or fail. A test suite
 * that leaves rows in a queue a worker is watching would eventually have the
 * worker run them.
 */
import { loadEnvLocal, v2Client } from "../scripts/corpus-measure.mjs";

let pass = 0;
let fail = 0;
function ok(name, cond, detail = "") {
  if (cond) {
    pass++;
    console.log(`  PASS  ${name}${detail ? `  — ${detail}` : ""}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}${detail ? `  — ${detail}` : ""}`);
  }
}
function section(title) {
  console.log(`\n${title}`);
  console.log("─".repeat(78));
}

const EVAL_KIND_PREFIX = "eval:job-queue:";

const env = (() => {
  try {
    return loadEnvLocal();
  } catch {
    return null;
  }
})();
const hasCreds = Boolean(env?.NEXT_PUBLIC_SUPABASE_URL && env?.SUPABASE_SERVICE_ROLE_KEY);

if (!hasCreds) {
  console.log("16.D.5 — job queue claim semantics");
  console.log("  SKIPPED — no Supabase service credentials (expected in CI / gate:push).");
  process.exitCode = 0;
} else {
  const sb = v2Client(env);

  /** Enqueue directly. The worker will get a helper; the queue's contract is the table. */
  const enqueue = async (kind, extra = {}) => {
    const { data, error } = await sb
      .from("jobs")
      .insert({ kind: EVAL_KIND_PREFIX + kind, ...extra })
      .select()
      .single();
    if (error) throw new Error(`enqueue(${kind}): ${error.message}`);
    return data;
  };

  const claim = async (worker, leaseSeconds = 300, kinds = null) => {
    const { data, error } = await sb.rpc("claim_job", {
      p_worker: worker,
      p_lease_seconds: leaseSeconds,
      p_kinds: kinds,
    });
    if (error) throw new Error(`claim_job: ${error.message}`);
    // A set-returning-shaped RPC can come back as [] or null for "nothing due".
    return Array.isArray(data) ? (data[0] ?? null) : data;
  };

  const getJob = async (id) => {
    const { data, error } = await sb.from("jobs").select("*").eq("id", id).single();
    if (error) throw new Error(`getJob: ${error.message}`);
    return data;
  };

  const cleanup = async () => {
    const { error } = await sb.from("jobs").delete().like("kind", `${EVAL_KIND_PREFIX}%`);
    if (error) console.log(`  (cleanup failed: ${error.message})`);
  };

  try {
    await cleanup(); // any wreckage from a previous interrupted run

    // ── 1 ────────────────────────────────────────────────────────────────────
    section("1. A claim takes the job, and says so on the row");
    {
      const job = await enqueue("basic");
      ok("a new job starts pending with zero attempts", job.status === "pending" && job.attempts === 0, `${job.status}/${job.attempts}`);

      const claimed = await claim("worker-a", 300);
      ok("claim_job returns the pending job", claimed?.id === job.id, `${claimed?.id === job.id}`);
      ok("...marked running, attempted once, leased to the caller", claimed?.status === "running" && claimed?.attempts === 1 && claimed?.locked_by === "worker-a", `${claimed?.status}/${claimed?.attempts}/${claimed?.locked_by}`);
      ok("...carrying a lease expiry, which is what makes a dead worker recoverable", Boolean(claimed?.lease_expires_at), String(claimed?.lease_expires_at));

      const empty = await claim("worker-b", 300, [EVAL_KIND_PREFIX + "basic"]);
      ok("a second worker finds nothing — the row is no longer claimable", empty === null, JSON.stringify(empty));

      const done = await sb.rpc("complete_job", { p_id: job.id, p_result: { ok: true } });
      ok("complete_job succeeds and clears the lease", !done.error && (Array.isArray(done.data) ? done.data[0] : done.data)?.status === "succeeded", done.error?.message ?? "succeeded");

      const after = await getJob(job.id);
      ok("...and a finished row records when, holding no lease", after.finished_at !== null && after.locked_by === null && after.lease_expires_at === null, `finished_at=${Boolean(after.finished_at)} lease=${after.locked_by}`);
    }

    // ── 2 ────────────────────────────────────────────────────────────────────
    section("2. THE ONE THAT MATTERS — N concurrent claims, one job, one winner");
    let realWinners = 0;
    {
      const job = await enqueue("race");
      const CONCURRENCY = 8;
      const results = await Promise.all(
        Array.from({ length: CONCURRENCY }, (_, i) => claim(`racer-${i}`, 300, [EVAL_KIND_PREFIX + "race"]))
      );
      const winners = results.filter((r) => r && r.id === job.id);
      realWinners = winners.length;
      ok(`exactly one of ${CONCURRENCY} concurrent claims took the job`, winners.length === 1, `${winners.length} winner(s): ${winners.map((w) => w.locked_by).join(", ")}`);

      const row = await getJob(job.id);
      ok("...and the row was attempted exactly once, not once per racer", row.attempts === 1, `attempts=${row.attempts}`);
    }

    // ── 3 ────────────────────────────────────────────────────────────────────
    section("3. PROVE IT CAN FAIL — the naive claim double-delivers under the same load");
    {
      // SELECT then UPDATE: two round trips, with a window in between that
      // every concurrent caller reads the same row in. This is what section 2
      // is asserting the real claim does NOT do.
      const naiveClaim = async (worker, kind) => {
        const { data: found } = await sb
          .from("jobs")
          .select("id")
          .eq("kind", EVAL_KIND_PREFIX + kind)
          .eq("status", "pending")
          .order("run_after", { ascending: true })
          .limit(1);
        const target = found?.[0];
        if (!target) return null;
        // A COMPLETE, VALID lease — the constraint is satisfied, so nothing
        // here is caught by the schema. What is missing is the only thing that
        // matters: no `.eq("status", "pending")` guard on the update, and no
        // lock held across the two round trips. Every caller that read the row
        // in the window writes its own lease over the last one.
        const now = new Date();
        const { data: updated } = await sb
          .from("jobs")
          .update({
            status: "running",
            locked_by: worker,
            locked_at: now.toISOString(),
            lease_expires_at: new Date(now.getTime() + 300_000).toISOString(),
          })
          .eq("id", target.id)
          .select("id, locked_by");
        return updated?.[0] ?? null;
      };

      const job = await enqueue("naive-race");
      const CONCURRENCY = 8;
      const results = await Promise.all(
        Array.from({ length: CONCURRENCY }, (_, i) => naiveClaim(`naive-${i}`, "naive-race"))
      );
      const naiveWinners = results.filter((r) => r && r.id === job.id).length;

      ok(
        `the naive select-then-update claim DID double-deliver (${naiveWinners} of ${CONCURRENCY} took the same job)`,
        naiveWinners > 1,
        `naive winners=${naiveWinners}, real winners=${realWinners} — if this says 1, section 2 is not exercising concurrency and its pass means nothing`
      );
    }

    // ── 4 ────────────────────────────────────────────────────────────────────
    section("4. SKIP LOCKED skips rather than blocks — two jobs, two workers, both served");
    {
      const a = await enqueue("parallel");
      const b = await enqueue("parallel");
      const [c1, c2] = await Promise.all([
        claim("par-1", 300, [EVAL_KIND_PREFIX + "parallel"]),
        claim("par-2", 300, [EVAL_KIND_PREFIX + "parallel"]),
      ]);
      const got = [c1?.id, c2?.id].filter(Boolean);
      ok("both workers got a job", got.length === 2, JSON.stringify(got));
      ok("...and they were different jobs", got.length === 2 && got[0] !== got[1], `${got[0]} vs ${got[1]}`);
      ok("...covering exactly the two enqueued", new Set(got).size === 2 && got.every((id) => id === a.id || id === b.id), JSON.stringify(got));
    }

    // ── 5 ────────────────────────────────────────────────────────────────────
    section("5. A dead worker's job comes back — the lease, and the reaper");
    {
      const job = await enqueue("lease");
      const claimed = await claim("doomed-worker", 1, [EVAL_KIND_PREFIX + "lease"]);
      ok("claimed with a 1-second lease", claimed?.id === job.id, String(claimed?.id === job.id));

      // The worker "dies" here: it reports nothing, ever.
      await new Promise((r) => setTimeout(r, 1500));

      const { data: reaped, error: reapErr } = await sb.rpc("reap_expired_jobs");
      const reapedIds = (reaped ?? []).map((r) => r.id);
      ok("reap_expired_jobs returned the abandoned job", !reapErr && reapedIds.includes(job.id), reapErr?.message ?? JSON.stringify(reapedIds));

      const row = await getJob(job.id);
      ok("...it is claimable again", row.status === "pending" && row.locked_by === null, `${row.status}/${row.locked_by}`);
      ok("...its attempt still counted, so a worker-killing job cannot loop forever", row.attempts === 1, `attempts=${row.attempts}`);
      ok("...and the row says WHY, so an expired lease is not mistaken for a reported failure", /lease expired/.test(row.last_error ?? ""), row.last_error ?? "(null)");
    }

    // ── 6 ────────────────────────────────────────────────────────────────────
    section("6. Retries back off, then the job goes dead — never a fifth silent retry");
    {
      const job = await enqueue("retry", { max_attempts: 2 });

      const c1 = await claim("retry-worker", 300, [EVAL_KIND_PREFIX + "retry"]);
      const f1 = await sb.rpc("fail_job", { p_id: c1.id, p_error: "first failure", p_retry_in_seconds: 0 });
      const r1 = Array.isArray(f1.data) ? f1.data[0] : f1.data;
      ok("first failure returns the job to pending", !f1.error && r1?.status === "pending", f1.error?.message ?? r1?.status);
      ok("...recording the error", r1?.last_error === "first failure", String(r1?.last_error));

      const c2 = await claim("retry-worker", 300, [EVAL_KIND_PREFIX + "retry"]);
      ok("it is claimable again immediately with a zero backoff", c2?.id === job.id && c2?.attempts === 2, `${c2?.id === job.id}/${c2?.attempts}`);

      const f2 = await sb.rpc("fail_job", { p_id: c2.id, p_error: "second failure", p_retry_in_seconds: 0 });
      const r2 = Array.isArray(f2.data) ? f2.data[0] : f2.data;
      ok("at max_attempts the job goes dead, not back to pending", !f2.error && r2?.status === "dead", f2.error?.message ?? r2?.status);

      const c3 = await claim("retry-worker", 300, [EVAL_KIND_PREFIX + "retry"]);
      ok("...and a dead job is never handed out again", c3 === null, JSON.stringify(c3));
    }

    // ── 7 ────────────────────────────────────────────────────────────────────
    section("7. Backoff is real — a retry is not due before its time");
    {
      const job = await enqueue("backoff");
      const c = await claim("backoff-worker", 300, [EVAL_KIND_PREFIX + "backoff"]);
      await sb.rpc("fail_job", { p_id: c.id, p_error: "transient", p_retry_in_seconds: 3600 });
      const again = await claim("backoff-worker", 300, [EVAL_KIND_PREFIX + "backoff"]);
      ok("a job backed off by an hour is not claimable now", again === null, JSON.stringify(again));
      const row = await getJob(job.id);
      ok("...it is pending, just not yet due", row.status === "pending" && new Date(row.run_after) > new Date(), `${row.status}, run_after=${row.run_after}`);
    }

    // ── 8 ────────────────────────────────────────────────────────────────────
    section("8. The same work is not queued twice while one is outstanding");
    {
      const key = `${EVAL_KIND_PREFIX}dedupe-${Date.now()}`;
      const first = await enqueue("dedupe", { dedupe_key: key });
      let secondFailed = false;
      try {
        await enqueue("dedupe", { dedupe_key: key });
      } catch {
        secondFailed = true;
      }
      ok("a second enqueue with the same dedupe_key is refused while the first is pending", secondFailed, String(secondFailed));

      // Finish the first, and the key frees up — the point of scoping the
      // index to outstanding rows rather than to the whole table.
      const c = await claim("dedupe-worker", 300, [EVAL_KIND_PREFIX + "dedupe"]);
      await sb.rpc("complete_job", { p_id: c.id, p_result: null });
      let thirdOk = true;
      try {
        await enqueue("dedupe", { dedupe_key: key });
      } catch {
        thirdOk = false;
      }
      ok("...but the same work CAN be queued again once the first has finished", thirdOk, String(thirdOk));
      ok("...and the finished original is still on the record", (await getJob(first.id)).status === "succeeded", "succeeded");
    }

    // ── 9 ────────────────────────────────────────────────────────────────────
    section("9. Reporting on a job you no longer hold is refused, not silently ignored");
    {
      const job = await enqueue("stale");
      const c = await claim("stale-worker", 1, [EVAL_KIND_PREFIX + "stale"]);
      await new Promise((r) => setTimeout(r, 1500));
      await sb.rpc("reap_expired_jobs"); // someone else may now be running it

      const late = await sb.rpc("complete_job", { p_id: c.id, p_result: { ok: true } });
      ok("complete_job on a reaped job raises rather than reporting success", Boolean(late.error), late.error?.message ?? "NO ERROR — a lost lease looked like success");

      const row = await getJob(job.id);
      ok("...and the job is still pending for whoever holds it now", row.status === "pending", row.status);
    }

    // ── 10 ───────────────────────────────────────────────────────────────────
    section("10. The queue refuses a lease it could never reap");
    {
      const bad = await sb.rpc("claim_job", { p_worker: "", p_lease_seconds: 300, p_kinds: null });
      ok("an empty worker id is refused — an unattributed lease cannot be debugged", Boolean(bad.error), bad.error?.message ?? "NO ERROR");

      const badLease = await sb.rpc("claim_job", { p_worker: "w", p_lease_seconds: 0, p_kinds: null });
      ok("a zero-second lease is refused", Boolean(badLease.error), badLease.error?.message ?? "NO ERROR");
    }
  } catch (e) {
    ok("the suite ran to completion", false, String(e));
  } finally {
    await cleanup();
    const { count } = await sb
      .from("jobs")
      .select("id", { count: "exact", head: true })
      .like("kind", `${EVAL_KIND_PREFIX}%`);
    ok("every row this suite created was removed", count === 0, `${count} left`);
  }

  console.log(`\n${pass} passed, ${fail} failed\n`);
  process.exitCode = fail === 0 ? 0 : 1;
}
