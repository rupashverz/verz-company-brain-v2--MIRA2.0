"use client";

import { useEffect, useRef, useState } from "react";

/**
 * The queue-backed button, as a hook — shared by "Test connection" (2.5.1.2)
 * and "Run now" (2.4.5.3).
 *
 * ── WHY THIS IS ONE IMPLEMENTATION AND NOT TWO ─────────────────────────────
 *
 * Both buttons do exactly the same thing: POST an action, get a job id back,
 * and poll until the row on another machine reaches a terminal state. Written
 * twice, the two would drift — and the half that drifts silently is the
 * polling, where a bug looks like a slow worker rather than a broken screen.
 * This repository already carries the cost of that shape (`readFixtureDates`,
 * the Freshdesk resolution logic), so the second caller extracts rather than
 * copies.
 *
 * ── IT SHOWS THE QUEUE RATHER THAN PRETENDING TO BE SYNCHRONOUS ────────────
 *
 * The work runs on the VPS worker, not in the request, because Laravel's MySQL
 * host whitelists source IPs and Vercel is not on the list. So there is a real
 * gap between pressing and knowing, and the honest thing is to show it:
 * queued, then running, then the verdict. A spinner that hid the queue would
 * make a worker outage look like a slow connection — two very different
 * problems that would then need the same investigation to tell apart.
 */
export type Job = {
  id: string;
  status: "pending" | "running" | "succeeded" | "dead";
  result: { ok: boolean | null; detail?: string; ms?: number; by?: string; skipped?: boolean } | null;
  last_error: string | null;
  finished_at: string | null;
};

export function useConnectionJob(connectionKey: string, kind: "connection:test" | "sync:run", action: string) {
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
        const r = await fetch(
          `/api/admin/connections?key=${encodeURIComponent(connectionKey)}&kind=${encodeURIComponent(kind)}`
        );
        const j = await r.json();
        if (cancelled) return;
        if (j.job) setJob(j.job as Job);
      } catch {
        // A failed poll is not a failed job. Stay quiet and try again — the
        // work is running on another machine regardless of whether this tab
        // can reach the API for two seconds.
      }
      if (!cancelled) timer.current = setTimeout(poll, 2000);
    };

    timer.current = setTimeout(poll, 1500);
    return () => {
      cancelled = true;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [inFlight, connectionKey, kind]);

  async function start() {
    setBusy(true);
    setError(null);
    setJob(null);
    try {
      const r = await fetch("/api/admin/connections", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, key: connectionKey }),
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

  return { job, busy, error, inFlight, start };
}
