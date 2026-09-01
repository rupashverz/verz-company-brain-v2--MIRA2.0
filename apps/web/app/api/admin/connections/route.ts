import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { requireAdminApi } from "@/lib/admin/guard";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/connections — ask a connection whether its credentials work.
 *
 * Roadmap 2.5.1.2 / 2.10.4.2, the "it reports, it does not control" list. The
 * console has always shown how a connection's last run went and has never been
 * able to ask the question itself.
 *
 * ── IT ENQUEUES A JOB, IT DOES NOT RUN THE TEST ────────────────────────────
 *
 * This route writes a row to `jobs` and returns. The VPS worker claims it.
 * That is not indirection for its own sake — it is the only arrangement that
 * can test the connection that matters most.
 *
 * **Laravel's MySQL host whitelists source IPs.** Vercel's egress is not on
 * that list and cannot be, since it has no stable address. So a route that
 * connected directly would work for Freshdesk and Lark and fail for Laravel,
 * which is the one credential nobody can otherwise check without an SSH
 * session — and a test screen that silently cannot test the hardest case is
 * worse than none, because it is the case you would trust it about.
 *
 * The queue already existed for exactly this (16.D.5) and had never carried a
 * real workload. Its own header said the first one should be something less
 * important than a production sync; a read-only credential probe is that.
 *
 * ── AND SINCE 2026-09-01 IT CAN ALSO RUN ONE (2.4.5.3 / 2.5.1.3 / 2.10.4.1) ─
 *
 * This header used to explain why there was no "run the sync now" button: the
 * syncs work on cron, and moving a working production path onto newer
 * infrastructure buys tidiness at the cost of two things that can break
 * instead of one. That argument was about TIDINESS, and what changed is that
 * there is now a reason beyond it — a nightly sync that fails is re-runnable
 * only over SSH, by somebody other than the person looking at the screen that
 * says it failed.
 *
 * The blast radius the old note worried about is real and is answered by
 * migration 0196 rather than by avoidance: the console and the crontab now
 * take the same per-connection lock, taken inside the sync script itself,
 * because the script is the one thing both callers run. Two Laravel syncs at
 * once would race on the read-then-write client resolution that this project
 * has already fixed once — see 0029's header and 0196's.
 */
export async function POST(req: NextRequest) {
  const guard = await requireAdminApi(req);
  if ("response" in guard) return guard.response;
  const { session } = guard;

  const body = (await req.json()) as { action?: string; key?: string };
  const supabase = supabaseService();
  const actorId = session.identity.employee?.id ?? session.email ?? "unknown-admin";

  // Two actions, one shape. `run_sync` differs from `test_connection` only in
  // the job kind and the dedupe window, so they share the lookup, the dedupe
  // and the error handling below rather than being two near-identical routes
  // that drift.
  const KINDS: Record<string, string> = {
    test_connection: "connection:test",
    run_sync: "sync:run",
  };
  const kind = KINDS[body.action ?? ""];
  if (!kind) {
    return NextResponse.json({ error: `Unknown action "${body.action}"` }, { status: 400 });
  }
  if (!body.key) {
    return NextResponse.json({ error: "key is required" }, { status: 400 });
  }

  // The connection must exist. Enqueuing a probe for a name nobody has
  // registered would sit in the queue and dead-letter with a message about a
  // missing probe, which reads like a broken worker rather than a typo.
  const { data: connection, error: lookupError } = await supabase
    .from("connections")
    .select("key, name")
    .eq("key", body.key)
    .maybeSingle();
  if (lookupError) {
    return NextResponse.json({ error: `Could not read connections: ${lookupError.message}` }, { status: 500 });
  }
  if (!connection) {
    return NextResponse.json({ error: `No connection named "${body.key}"` }, { status: 404 });
  }

  /**
   * DEDUPED PER CONNECTION PER MINUTE.
   *
   * The button is clickable as fast as somebody can click it, and each press
   * would otherwise be a job — a queue of forty identical probes, each opening
   * a real MySQL connection to a production host. `dedupe_key` makes repeat
   * presses inside the same minute collapse onto the first, which is what a
   * person pressing twice actually means.
   *
   * The minute is in the key rather than being a time window in a query,
   * because the uniqueness then lives in the database rather than in a check
   * this route performs and a second caller could race.
   */
  const minute = new Date().toISOString().slice(0, 16);
  const { data: job, error } = await supabase
    .from("jobs")
    .insert({
      kind,
      payload: { key: connection.key, requested_by: actorId },
      dedupe_key: `${kind}:${connection.key}:${minute}`,
      // ONE ATTEMPT, for both kinds, and for the same reason. A retry here
      // would re-run a sync that has already written most of what it was going
      // to write, against a lock its own first attempt may still hold. Whoever
      // pressed the button is watching the result and can press it again;
      // an automatic retry is a second production sync nobody asked for.
      max_attempts: 1,
    })
    .select("id")
    .maybeSingle();

  // 23505 is the dedupe key colliding, which is success from the caller's
  // point of view: a probe for this connection is already queued for this
  // minute. Reported as such rather than as an error, because "it is already
  // doing what you asked" is not a failure.
  if (error && error.code === "23505") {
    return NextResponse.json({
      ok: true,
      deduped: true,
      message:
        kind === "sync:run"
          ? "A run for this connection is already queued."
          : "A test for this connection is already queued.",
    });
  }
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }

  return NextResponse.json({ ok: true, jobId: job?.id ?? null });
}

/**
 * GET /api/admin/connections?key=…&kind=… — the most recent job of that kind.
 *
 * Polled by the buttons while a job is in flight. Returns the newest job for
 * that key whatever its state, so the UI can say "queued", "running" or the
 * actual verdict rather than only rendering a result that may never arrive.
 *
 * `kind` DEFAULTS TO the credential probe rather than to "any kind". Two
 * buttons now write jobs against the same connection, and a poll that took
 * whichever was newest would have the test button reporting a sync's verdict —
 * the shape where a screen answers a question nobody asked and is believed.
 */
export async function GET(req: NextRequest) {
  const guard = await requireAdminApi(req);
  if ("response" in guard) return guard.response;

  const key = req.nextUrl.searchParams.get("key");
  if (!key) return NextResponse.json({ error: "key is required" }, { status: 400 });

  // Allowlisted, not passed through: `kind` reaches an equality filter, and
  // the set of kinds this route may report on is fixed and small.
  const kindParam = req.nextUrl.searchParams.get("kind");
  const kind = kindParam === "sync:run" ? "sync:run" : "connection:test";

  const { data, error } = await supabaseService()
    .from("jobs")
    .select("id, status, result, last_error, attempts, created_at, finished_at")
    .eq("kind", kind)
    .eq("payload->>key", key)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ job: data ?? null });
}
