"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabase";
import { AuthShell, AuthNote } from "@/components/auth/auth-shell";
import { Button } from "@/components/ui/button";

/**
 * The second factor, asked for after a magic link has been accepted.
 *
 * OUTSIDE THE MIDDLEWARE MATCHER, deliberately and load-bearingly. This page is
 * the way out of the state the middleware creates, so if it were itself gated
 * on having completed the challenge, a person with a factor would be redirected
 * here, redirected away, and never able to finish. The matcher covers `/`,
 * `/admin`, `/api/brain` and `/api/admin`; `/auth/*` is not in it.
 *
 * THERE IS ALWAYS A WAY OUT. Sign out is on this page, so a lost authenticator
 * ends in a normal signed-out state rather than a loop, and the person can be
 * helped from the Supabase dashboard rather than being stuck in a browser.
 */
function MfaChallenge() {
  // Constructed lazily, never in the component body. A client component's
  // body still runs during prerendering, so building this page without
  // credentials — which is what CI does deliberately — would throw. See the
  // comment in .github/workflows/ci.yml: "anything that reads Supabase config
  // has to do it at request time, not at module load".
  const client = () => supabaseBrowser();
  const router = useRouter();
  const params = useSearchParams();
  const redirect = params.get("redirect") ?? "/admin";

  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [factorId, setFactorId] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    (async () => {
      const { data, error: e } = await client().auth.mfa.listFactors();
      if (e) {
        setError(e.message);
        setChecking(false);
        return;
      }
      const verified = (data?.totp ?? []).find((f) => f.status === "verified");
      if (!verified) {
        // Nothing to challenge. Rather than showing a code box that can never
        // be satisfied, send them where they were going.
        router.replace(redirect);
        return;
      }
      setFactorId(verified.id);
      setChecking(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!factorId) return;
    setBusy(true);
    setError(null);
    try {
      const { data: challenge, error: cErr } = await client().auth.mfa.challenge({ factorId });
      if (cErr) throw new Error(cErr.message);
      const { error: vErr } = await client().auth.mfa.verify({
        factorId,
        challengeId: challenge.id,
        code: code.trim(),
      });
      if (vErr) throw new Error(vErr.message);
      // The session is now aal2. A full navigation rather than a client push,
      // so the middleware re-reads the upgraded session rather than trusting a
      // cached router state.
      window.location.href = redirect;
    } catch (e2) {
      setError(e2 instanceof Error ? e2.message : String(e2));
      setBusy(false);
    }
  }

  return (
    <AuthShell
      title="Two-factor check"
      subtitle="Enter the six-digit code from your authenticator app."
      footer="Lost your authenticator? An administrator can reset it for you."
    >
      {checking ? (
        <p className="text-sm text-muted-foreground">Checking…</p>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-4">
          {/* Full width and large, unlike the 32-unit box this replaced. A
              six-digit code is the whole task on this screen; sizing it as a
              minor field made it look optional. */}
          <input
            autoFocus
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="000000"
            inputMode="numeric"
            maxLength={6}
            autoComplete="one-time-code"
            aria-label="Six-digit code"
            className="h-14 w-full rounded-md border border-input bg-background text-center font-display text-2xl tracking-[0.4em] outline-none transition-colors placeholder:text-muted-foreground/40 focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-brand/25"
          />
          <Button type="submit" disabled={busy || code.trim().length < 6}>
            {busy ? "Checking…" : "Continue"}
          </Button>
          <button
            type="button"
            onClick={async () => {
              await client().auth.signOut();
              window.location.href = "/login";
            }}
            className="text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
          >
            Sign out instead
          </button>

          {error && <AuthNote tone="danger">{error}</AuthNote>}
        </form>
      )}
    </AuthShell>
  );
}

export default function MfaPage() {
  return (
    <Suspense>
      <MfaChallenge />
    </Suspense>
  );
}
