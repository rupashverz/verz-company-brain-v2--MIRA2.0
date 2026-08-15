"use client";

import { createBrowserClient } from "@supabase/ssr";

/**
 * Sign out. A client component because the page around it is now server
 * rendered — the session lives in a cookie the browser must clear.
 */
export function SignOut() {
  async function signOut() {
    const supabase = createBrowserClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
    );
    await supabase.auth.signOut();
    window.location.href = "/login";
  }

  return (
    <button
      onClick={signOut}
      style={{
        marginLeft: 8,
        border: "none",
        background: "none",
        color: "#888",
        cursor: "pointer",
        fontSize: 12,
        padding: 0,
      }}
    >
      Sign out
    </button>
  );
}
