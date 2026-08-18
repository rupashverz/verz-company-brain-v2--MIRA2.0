"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AlertTriangle } from "lucide-react";

/**
 * What a broken screen shows. Roadmap §2.11.4.5.
 *
 * There was no error boundary anywhere in this app, so a failed query — a
 * renamed column, a dropped connection, a PostgREST error nobody destructured —
 * produced Next's generic "Application error: a client-side exception has
 * occurred". That tells the person nothing, tells whoever is fixing it nothing,
 * and looks identical whatever went wrong.
 *
 * THE DIGEST IS THE POINT. Next hashes the real server-side error and puts the
 * hash here while keeping the message and stack on the server, which is correct:
 * a database error string can carry column names and query shapes. The digest
 * is what ties this screen to the entry in the platform logs, so "it broke" can
 * become "it broke here" without exposing anything.
 */
export default function AdminError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // Logged from the browser as well, so the digest appears somewhere a
    // person can read without platform access.
    console.error("[admin] screen failed", error.digest ?? "(no digest)", error.message);
  }, [error]);

  return (
    <div className="mx-auto max-w-xl py-16">
      <div className="flex items-start gap-3 rounded-lg border border-danger/30 bg-danger-muted p-4">
        <AlertTriangle className="mt-0.5 size-5 shrink-0 text-danger" />
        <div className="min-w-0">
          <h1 className="font-display text-base font-semibold">This screen did not load</h1>
          <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
            Something failed on the server while building this page. The rest of the console is
            unaffected, and nothing you were looking at has changed.
          </p>
          {error.digest && (
            <p className="mt-2 text-xs text-muted-foreground">
              Reference <code className="select-all text-foreground">{error.digest}</code> — quote it
              and the full error can be found in the deployment logs.
            </p>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={reset}
              className="h-8 rounded-md bg-brand px-3 text-[13px] font-medium text-brand-foreground hover:bg-brand/90"
            >
              Try again
            </button>
            <Link
              href="/admin"
              className="inline-flex h-8 items-center rounded-md border px-3 text-[13px] hover:bg-muted"
            >
              Back to Overview
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
