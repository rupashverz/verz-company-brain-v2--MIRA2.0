import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { hasValidServiceToken, isAllowedEmail } from "@/lib/auth";

/**
 * Gates the dev UI (/) and the reasoning/data API (/api/brain/*) behind a
 * Supabase session restricted to @verzdesign.com, per the rule in CLAUDE.md:
 * auth lands before any real client data is synced in.
 *
 * /api/integrations/* is deliberately NOT covered here — those routes are
 * server-to-server (Freshdesk, Laravel) and already gate on their own shared
 * secret, checked with lib/auth.ts's safeCompare. /api/brain/* additionally
 * accepts BRAIN_SERVICE_TOKEN for future machine callers (n8n, Dify) that
 * have no human session to present.
 *
 * /api/knowledge/retrieval is likewise not covered, and for a reason that
 * is easy to get wrong: Dify's External Knowledge contract fixes the header
 * as `Authorization: Bearer <key>`, which is not a header this middleware
 * understands and not one it could be taught without weakening the session
 * check. That route authenticates itself against DIFY_KNOWLEDGE_API_KEY with
 * the same safeCompare, and denies everything when the variable is unset.
 * Adding it to the matcher below would break Dify, not harden anything.
 */
export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname.startsWith("/api/brain")) {
    const serviceToken = request.headers.get("x-brain-service-token");
    if (await hasValidServiceToken(serviceToken)) {
      return NextResponse.next();
    }
  }

  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user || !isAllowedEmail(user.email)) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("redirect", pathname);
    return NextResponse.redirect(loginUrl);
  }

  return response;
}

export const config = {
  matcher: ["/", "/admin/:path*", "/api/brain/:path*", "/api/admin/:path*"],
};
