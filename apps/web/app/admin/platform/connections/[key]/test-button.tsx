"use client";

import { Plug, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useConnectionJob } from "./use-job";

/**
 * "Test connection" — roadmap 2.5.1.2 / 2.10.4.2.
 *
 * The console has always reported how a connection's LAST RUN went and never
 * been able to ask the credential a question. This asks.
 *
 * The queue plumbing — POST, poll, terminal state — moved into
 * `useConnectionJob` when "Run now" arrived beside it, because both buttons do
 * the identical thing and only the words differ. What stays here is the
 * wording, which is the part that must NOT be shared.
 *
 * ── THREE OUTCOMES, NOT TWO ────────────────────────────────────────────────
 *
 * `ok: null` is a real answer and is rendered as its own state. Two of the
 * seven connections have no external credential to test, and reporting them
 * green would be a tick for a check that never happened — the failure mode
 * this console has recorded four times, and a particularly bad one on the
 * screen whose whole job is telling you whether a credential still works.
 */
export function TestConnectionButton({ connectionKey }: { connectionKey: string }) {
  const { job, busy, error, inFlight, start } = useConnectionJob(connectionKey, "connection:test", "test_connection");

  return (
    <div className="flex flex-col gap-2">
      <div>
        <Button size="sm" variant="outline" onClick={start} disabled={busy || inFlight}>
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
          {job.result.ok === null && <span className="font-medium text-warning-foreground">Nothing to test.</span>}{" "}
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
