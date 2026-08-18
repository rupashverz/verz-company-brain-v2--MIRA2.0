"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabase";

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

  return (
    <main style={{ maxWidth: 420, margin: "96px auto", padding: "0 16px" }}>
      <h1 style={{ fontSize: 20 }}>MIRA-Web</h1>
      <p style={{ color: "#555" }}>Sign in with your @verzdesign.com email.</p>

      {reason === "idle" && (
        <p style={{ color: "#555" }}>
          You were signed out after a spell of inactivity. Sign in again to carry on.
        </p>
      )}
      {reason === "expired" && (
        <p style={{ color: "#555" }}>
          Your session reached its maximum age and was ended. Sign in again to carry on.
        </p>
      )}

      {domainError && (
        <p style={{ color: "crimson" }}>
          That email isn&apos;t on the Verz Design domain. Ask an admin if you
          think this is wrong.
        </p>
      )}

      {sent ? (
        <p>Check your inbox for a sign-in link.</p>
      ) : (
        <div style={{ display: "flex", gap: 8 }}>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@verzdesign.com"
            style={{ flex: 1, padding: 8, fontSize: 14 }}
          />
          <button onClick={sendLink} disabled={loading || !email} style={{ padding: "8px 16px" }}>
            {loading ? "Sending…" : "Send link"}
          </button>
        </div>
      )}
      {error && <p style={{ color: "crimson" }}>{error}</p>}
    </main>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
