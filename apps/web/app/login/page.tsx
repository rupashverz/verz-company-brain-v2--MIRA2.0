"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { MailCheck } from "lucide-react";
import { supabaseBrowser } from "@/lib/supabase";
import { AuthShell, AuthNote } from "@/components/auth/auth-shell";
import { Button } from "@/components/ui/button";

function LoginForm() {
  const searchParams = useSearchParams();
  const redirect = searchParams.get("redirect") ?? "/";
  const domainError = searchParams.get("error") === "domain";
  // Why they are here. A console that signs somebody out without saying why is
  // indistinguishable from one that is broken, and that is what gets reported.
  const reason = searchParams.get("reason");

  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function sendLink() {
    setLoading(true);
    setError(null);
    try {
      // Constructed HERE and not in the component body. A client component's
      // body still runs during prerendering, so building the Supabase client
      // there executes at BUILD time and throws when CI builds without
      // credentials — which is exactly how /auth/mfa broke the build.
      const supabase = supabaseBrowser();
      const { error: otpError } = await supabase.auth.signInWithOtp({
        email,
        options: {
          emailRedirectTo: `${window.location.origin}/auth/callback?redirect=${encodeURIComponent(redirect)}`,
        },
      });
      if (otpError) throw otpError;
      setSent(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  if (sent) {
    return (
      <AuthShell
        title="Check your inbox"
        subtitle={
          <>
            A sign-in link is on its way to <span className="font-medium text-foreground">{email}</span>.
            It expires shortly, so use it soon.
          </>
        }
        footer="Didn't arrive? Check spam, then try again."
      >
        <div className="flex flex-col gap-4">
          <div className="flex items-center gap-3 rounded-lg border bg-muted/50 px-3.5 py-3">
            <MailCheck className="size-5 shrink-0 text-brand" aria-hidden />
            <p className="text-sm leading-relaxed text-muted-foreground">
              Open the link on this device, so the session lands in this browser.
            </p>
          </div>
          <Button
            variant="secondary"
            onClick={() => {
              setSent(false);
              setError(null);
            }}
          >
            Use a different email
          </Button>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Sign in"
      subtitle="Company Brain is restricted to Verz Design staff. We'll email you a link — there's no password to remember."
      footer={
        <>
          Trouble signing in? Ask an administrator to check you&apos;re on the staff list.
        </>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (email && !loading) void sendLink();
        }}
      >
        <div className="flex flex-col gap-1.5">
          <label htmlFor="email" className="text-xs font-medium text-muted-foreground">
            Work email
          </label>
          <input
            id="email"
            type="email"
            autoComplete="email"
            autoFocus
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@verzdesign.com"
            className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-brand/25"
          />
        </div>

        <Button type="submit" disabled={loading || !email}>
          {loading ? "Sending…" : "Email me a sign-in link"}
        </Button>

        {/* Ordered by how much the reader needs it: what went wrong first, then
            why they are here at all. */}
        {domainError && (
          <AuthNote tone="danger">
            That address isn&apos;t on the Verz Design domain. Ask an
            administrator if you think that&apos;s wrong.
          </AuthNote>
        )}
        {error && <AuthNote tone="danger">{error}</AuthNote>}
        {reason === "idle" && (
          <AuthNote>You were signed out after a spell of inactivity. Sign in again to carry on.</AuthNote>
        )}
        {reason === "expired" && (
          <AuthNote>Your session reached its maximum age and was ended. Sign in again to carry on.</AuthNote>
        )}
      </form>
    </AuthShell>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
