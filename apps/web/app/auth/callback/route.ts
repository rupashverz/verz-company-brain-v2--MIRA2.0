import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { isAllowedEmail, safeRedirectPath } from "@/lib/auth";

/**
 * Exchanges the magic-link code for a session, writing the Supabase auth
 * cookies via the Route Handler's mutable cookie store. Domain is
 * re-checked here (not just at signInWithOtp time in the login page) since
 * that check is client-side and only a UX nicety — this is the real gate.
 */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  // Never concatenate a raw query parameter onto the origin — see
  // safeRedirectPath, where the `@evil.com` escape is written out in full.
  const redirect = safeRedirectPath(searchParams.get("redirect"));

  if (code) {
    const cookieStore = cookies();
    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll() {
            return cookieStore.getAll();
          },
          setAll(cookiesToSet) {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            );
          },
        },
      }
    );

    const { data, error } = await supabase.auth.exchangeCodeForSession(code);

    if (!error && data.user) {
      if (!isAllowedEmail(data.user.email)) {
        await supabase.auth.signOut();
        return NextResponse.redirect(`${origin}/login?error=domain`);
      }
      return NextResponse.redirect(`${origin}${redirect}`);
    }
  }

  return NextResponse.redirect(`${origin}/login?error=exchange_failed`);
}
