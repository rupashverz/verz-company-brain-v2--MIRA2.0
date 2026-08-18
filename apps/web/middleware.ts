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

  // ---- Second factor, for those who have one (roadmap §2.12.1) -----------
  //
  // ENFORCEMENT FOLLOWS ENROLMENT, and never the other way round. Supabase
  // reports two levels: what this session HAS reached, and what it COULD reach
  // given the factors on the account. Requiring the challenge only when those
  // differ means a person with no factor is untouched, so turning this on could
  // not lock out 126 people and could not lock out the administrator who would
  // have to undo it.
  //
  // The call is local — it reads the level out of the session's own token
  // rather than asking the server — so this costs nothing per request, which is
  // what makes it affordable on the Edge at all.
  //
  // FAILS OPEN, like the session stamps below and for the same reason: if this
  // throws, the worst case is a session that skipped a challenge it should have
  // had, against a best case of nobody being able to sign in at all.
  try {
    const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (aal && aal.currentLevel === "aal1" && aal.nextLevel === "aal2") {
      if (pathname.startsWith("/api/")) {
        return NextResponse.json({ error: "Two-factor check required" }, { status: 401 });
      }
      const mfaUrl = new URL("/auth/mfa", request.url);
      mfaUrl.searchParams.set("redirect", pathname);
      return NextResponse.redirect(mfaUrl);
    }
  } catch (err) {
    console.error("[middleware] MFA level check failed, letting the request through", err);
  }

  // ---- Session policy (roadmap §2.12.1) ----------------------------------
  //
  // A session lived exactly as long as its cookie, which is to say until the
  // browser or Supabase decided otherwise. For a console that can export the
  // client list, an unattended laptop was an open one.
  //
  // TWO LIMITS, doing different jobs. IDLE catches the walked-away-from
  // machine. ABSOLUTE catches the session that stays alive forever because
  // somebody uses it every day — the one an idle timeout never expires.
  //
  // KEPT IN COOKIES, NOT THE DATABASE, and that is forced rather than chosen:
  // this runs on the Edge on every request, so a lookup per request is not
  // affordable. It is the same constraint that keeps the admin capability
  // check and BRAIN_ALLOWED_EMAIL_DOMAINS out of here.
  //
  // FAILS OPEN ON ANYTHING IT CANNOT READ. A malformed or missing stamp is
  // treated as "now" rather than as expired. Getting this backwards would sign
  // 126 people out on a parsing bug, which is a worse failure than a session
  // living an hour longer than it should — and the cookies are attacker-
  // controlled only in the sense that clearing them costs the attacker a fresh
  // login, which is exactly what the timeout is for.
  const now = Date.now();
  const num = (name: string, fallbackMinutes: number) => {
    const raw = Number(process.env[name]);
    return Number.isFinite(raw) && raw > 0 ? raw : fallbackMinutes;
  };
  const idleLimitMs = num("BRAIN_IDLE_TIMEOUT_MINUTES", 240) * 60_000;
  const absoluteLimitMs = num("BRAIN_SESSION_MAX_MINUTES", 7 * 24 * 60) * 60_000;

  const readStamp = (name: string): number | null => {
    const raw = request.cookies.get(name)?.value;
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 && n <= now + 60_000 ? n : null;
  };

  const lastSeen = readStamp("brain-last-seen");
  const startedAt = readStamp("brain-session-started");

  const idleExpired = lastSeen !== null && now - lastSeen > idleLimitMs;
  const absoluteExpired = startedAt !== null && now - startedAt > absoluteLimitMs;

  if (idleExpired || absoluteExpired) {
    const reason = idleExpired ? "idle" : "expired";
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: `Session ${reason}` }, { status: 401 });
    }
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("redirect", pathname);
    loginUrl.searchParams.set("reason", reason);
    const out = NextResponse.redirect(loginUrl);
    // Clear our own stamps AND Supabase's session cookies, so the next request
    // is a genuine sign-in rather than a still-valid session that merely got
    // redirected once.
    out.cookies.delete("brain-last-seen");
    out.cookies.delete("brain-session-started");
    for (const c of request.cookies.getAll()) {
      if (c.name.startsWith("sb-")) out.cookies.delete(c.name);
    }
    return out;
  }

  // Slide the idle window forward, and start the absolute clock the first time
  // an authenticated request is seen.
  const cookieOptions = {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: request.nextUrl.protocol === "https:",
    path: "/",
    maxAge: Math.floor(absoluteLimitMs / 1000),
  };
  response.cookies.set("brain-last-seen", String(now), cookieOptions);
  if (startedAt === null) {
    response.cookies.set("brain-session-started", String(now), cookieOptions);
  }

  return response;
}

export const config = {
  matcher: ["/", "/admin/:path*", "/api/brain/:path*", "/api/admin/:path*"],
};
