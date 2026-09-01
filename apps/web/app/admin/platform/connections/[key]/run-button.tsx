"use client";

import { useState } from "react";
import { Play, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useConnectionJob } from "./use-job";

/**
 * "Run now" — roadmap 2.4.5.3 / 2.5.1.3 / 2.10.4.1.
 *
 * The screen this sits on can say a sync failed last night and, until now, the
 * only way to run it again was an SSH session. The person who sees the failure
 * and the person with a shell are not the same person, and the gap between
 * them is measured in hours.
 *
 * ── IT ASKS FIRST, AND THAT IS NOT DECORATION ──────────────────────────────
 *
 * The test button next to it is read-only — `SELECT 1`, a token mint — so it
 * can be pressed idly. This one writes to production tables from a script that
 * takes minutes. A press with no confirmation would eventually be an accident,
 * and the second press of an accident is what turns one into two concurrent
 * syncs. The lock in 0196 stops that being harmful; the dialog stops it being
 * common.
 *
 * ── FOUR OUTCOMES, BECAUSE "SKIPPED" IS NOT A FAILURE ──────────────────────
 *
 * `skipped` means the connection's lock is held — almost always by the
 * crontab, which is the lock doing its job. Rendering it as an error would
 * teach whoever reads this screen that a correct outcome is a red one, and
 * that is how a real failure stops being noticed.
 */
export function RunSyncButton({ connectionKey, name }: { connectionKey: string; name: string }) {
  const { job, busy, error, inFlight, start } = useConnectionJob(connectionKey, "sync:run", "run_sync");
  const [confirming, setConfirming] = useState(false);

  return (
    <div className="flex flex-col gap-2">
      {confirming ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm">
            Run the {name} sync now? It writes to live tables and takes a few minutes.
          </span>
          <Button
            size="sm"
            onClick={() => {
              setConfirming(false);
              void start();
            }}
          >
            Run it
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
        </div>
      ) : (
        <div>
          <Button size="sm" variant="outline" onClick={() => setConfirming(true)} disabled={busy || inFlight}>
            {busy || inFlight ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />}
            {inFlight ? (job?.status === "running" ? "Running…" : "Queued…") : "Run now"}
          </Button>
        </div>
      )}

      {error && <p className="text-sm text-destructive">{error}</p>}

      {inFlight && (
        <p className="text-xs text-muted-foreground">
          {job?.status === "running"
            ? "Running on the VPS worker. It keeps going if you leave this page — the result lands on this connection's history either way."
            : "Waiting for the VPS worker to claim it — it polls every 10 seconds."}
        </p>
      )}

      {job?.status === "succeeded" && job.result && (
        <p className="text-sm">
          {job.result.skipped ? (
            <>
              <span className="font-medium text-warning-foreground">Skipped — already running.</span>{" "}
              <span className="text-muted-foreground">
                Another run holds this connection, most likely the nightly one. Nothing was written.
              </span>
            </>
          ) : (
            <>
              <span className="font-medium text-success">Finished.</span>{" "}
              <span className="text-muted-foreground">
                {job.result.ms != null ? `${Math.round(job.result.ms / 1000)}s` : ""}
                {job.result.by ? ` · via ${job.result.by}` : ""} — the run and its integrity checks are in the history
                below.
              </span>
            </>
          )}
        </p>
      )}

      {job?.status === "dead" && (
        <p className="text-sm">
          <span className="font-medium text-destructive">The sync failed.</span>{" "}
          {/* The tail of the script's own output, not a paraphrase. A sync
              fails for reasons only its own output names, and a summary here
              would be a second, worse account of what went wrong. */}
          <span className="whitespace-pre-wrap font-mono text-xs text-muted-foreground">
            {job.last_error ?? "no reason recorded"}
          </span>
        </p>
      )}
    </div>
  );
}
