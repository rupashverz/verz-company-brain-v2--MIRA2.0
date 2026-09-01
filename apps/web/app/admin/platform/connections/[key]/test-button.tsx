"use client";

import { useEffect, useRef, useState } from "react";
import { Plug, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * "Test connection" — roadmap 2.5.1.2 / 2.10.4.2.
 *
 * The console has always reported how a connection's LAST RUN went and never
 * been able to ask the credential a question. This asks.
 *
 * ── IT SHOWS THE QUEUE, RATHER THAN PRETENDING TO BE SYNCHRONOUS ───────────
 *
 * The probe runs on the VPS worker, not in this request, because Laravel's
 * MySQL host whitelists source IPs and Vercel is not on the list. So there is
 * a real gap between pressing and knowing, and the honest thing is to show it:
 * "queued", then "running", then the verdict. A spinner that hides the queue
 * would make a worker outage look like a slow connection — two very different
 * problems that would then need the same investigation to tell apart.
 *
 * ── THREE OUTCOMES, NOT TWO ────────────────────────────────────────────────
 *
 * `ok: null` is a real answer and is rendered as its own state. Two of the
 * seven connections have no external credential to test, and reporting them
 * green would be a tick for a check that never happened — the failure mode
 * this console has recorded four times, and a particularly bad one on the
 * screen whose whole job is telling you whether a credential still works.
 */
type Job = {
  id: string;
  status: "pending" | "running" | "succeeded" | "dead";
  result: { ok: boolean | null; detail?: string; ms?: number; by?: string } | null;
  last_error: string | null;
  finished_at: string | null;
};

export function TestConnectionButton({ connectionKey }: { connectionKey: string }) {
  const [job, setJob] = useState<Job | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Held in a ref so the cleanup can always clear the live timer, including
  // when the component unmounts mid-poll — otherwise navigating away leaves an
  // interval calling setState on nothing.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const inFlight = job?.status === "pending" || job?.status === "running";

  useEffect(() => {
    if (!inFlight) return;
    let cancelled = false;

    const poll = async () => {
      try {
        const r = await fetch(`/api/admin/connections?key=${encodeURIComponent(connectionKey)}`);
        const j = await r.json();
        if (cancelled) return;
        if (j.job) setJob(j.job as Job);
      } catch {
        // A failed poll is not a failed test. Stay quiet and try again — the
        // job is running on another machine regardless of whether this tab
        // can reach the API for two seconds.
      }
      if (!cancelled) timer.current = setTimeout(poll, 2000);
    };

    timer.current = setTimeout(poll, 1500);
    return () => {
      cancelled = true;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [inFlight, connectionKey]);

  async function run() {
    setBusy(true);
    setError(null);
    setJob(null);
    try {
      const r = await fetch("/api/admin/connections", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "test_connection", key: connectionKey }),
      });
      const j = await r.json();
      if (!r.ok) {
        setError(j.error ?? `HTTP ${r.status}`);
        return;
      }
      // Optimistically show "queued" so the button reacts immediately; the
      // poll replaces this with the real row within two seconds.
      setJob({ id: j.jobId ?? "queued", status: "pending", result: null, last_error: null, finished_at: null });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div>
        <Button size="sm" variant="outline" onClick={run} disabled={busy || inFlight}>
          {busy || inFlight ? <Loader2 className="size-4 animate-spin" /> : <Plug className="size-4" />}
          {inFlight ? (job?.status === "running" ? "Testing…" : "Queued…") : "Test connection"}
        </Button>
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}

      {inFlight && (
        <p className="text-xs text-muted-foreground">
          {job?.status === "running"
            ? "The worker has picked it up."
            : "Waiting for the VPS worker to claim it — it polls every 10 seconds."}
        </p>
      )}

      {job?.status === "succeeded" && job.result && (
        <p className="text-sm">
          {job.result.ok === true && <span className="font-medium text-success">Credentials work.</span>}
          {job.result.ok === false && <span className="font-medium text-destructive">Refused.</span>}
          {job.result.ok === null && (
            <span className="font-medium text-warning-foreground">Nothing to test.</span>
          )}{" "}
          <span className="text-muted-foreground">
            {job.result.detail}
            {job.result.ms != null && job.result.ok !== null ? ` · ${job.result.ms}ms` : ""}
            {job.result.by ? ` · via ${job.result.by}` : ""}
          </span>
        </p>
      )}

      {job?.status === "dead" && (
        <p className="text-sm">
          <span className="font-medium text-destructive">The test failed.</span>{" "}
          <span className="text-muted-foreground">{job.last_error ?? "no reason recorded"}</span>
        </p>
      )}
    </div>
  );
}
