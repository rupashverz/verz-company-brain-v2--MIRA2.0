import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { createBrowserClient } from "@supabase/ssr";

/**
 * Browser-side Supabase client, anon key only — used by the login page to
 * call signInWithOtp(). Session cookies are handled by @supabase/ssr, kept
 * in sync with the server client in middleware.ts and auth/callback.
 */
export function supabaseBrowser(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY");
  }
  return createBrowserClient(url, anonKey);
}

/**
 * Server-side Supabase client using the service role key — bypasses RLS.
 * Only import this in server code (API routes, server components). Never
 * expose SUPABASE_SERVICE_ROLE_KEY to the browser.
 */
let _serviceClient: SupabaseClient | null = null;

export function supabaseService(): SupabaseClient {
  if (_serviceClient) return _serviceClient;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !key) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY. " +
        "Copy apps/web/.env.example to .env.local and fill in your Supabase project values."
    );
  }

  _serviceClient = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    // Belt-and-suspenders alongside `export const dynamic = "force-dynamic"`
    // on every route: that alone did not stop stale reads in production
    // (confirmed 2026-08-14 — a corrected row kept coming back with its
    // pre-migration values through several redeploys). Passing an explicit
    // no-store fetch to the client itself means every PostgREST call this
    // client makes is uncacheable regardless of how Next/Vercel's fetch
    // patching behaves for this route or deployment.
    global: {
      fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }),
    },
  });
  return _serviceClient;
}
