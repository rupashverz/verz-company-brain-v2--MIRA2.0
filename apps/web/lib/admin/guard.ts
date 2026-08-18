import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { NextResponse, type NextRequest } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { resolveIdentity, type BrainIdentity } from "@/lib/brain/access";
import { refreshSettings, setting } from "@/lib/settings";

/**
 * Who is signed in to the admin console, and may they be here?
 *
 * Two distinct clients, deliberately:
 *
 *   the SSR client reads the browser's session cookie to find out WHO the
 *   visitor is — it must run under the anon key and the visitor's own session,
 *   or it would happily report whoever asked;
 *
 *   the service client then resolves their capabilities, because
 *   `employee_capabilities()` and the tables behind it are not readable under
 *   a browser session and should not be.
 *
 * Collapsing those into one client is the mistake that turns an admin console
 * into a public one.
 */
export interface AdminSession {
  email: string | null;
  identity: BrainIdentity;
  isAdmin: boolean;
}

export async function getAdminSession(): Promise<AdminSession> {
  const cookieStore = cookies();
  const ssr = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        // Server components cannot set cookies; the middleware already
        // refreshes the session on every request, so there is nothing to do
        // here and throwing would break rendering.
        setAll() {},
      },
    }
  );

  const {
    data: { user },
  } = await ssr.auth.getUser();

  const identity = await resolveIdentity(supabaseService(), {
    email: user?.email ?? null,
    channelKey: "mira-web",
  });

  return {
    email: user?.email ?? null,
    identity,
    // The `admin` capability, not "is_super_admin" — so a role can be created
    // that administers people without holding every other capability, which is
    // the point of having roles at all.
    isAdmin: identity.capabilities.has("admin"),
  };
}

/**
 * Call this at the top of EVERY page under /admin. Roadmap §2.10.1.3.
 *
 * The console was guarded in exactly one place, `app/admin/layout.tsx`, and no
 * page checked for itself. Two things are wrong with that, and the second is
 * the one that bites:
 *
 *   Next does not re-render a shared layout on client-side navigation, so a
 *   check that lives only in the layout is a check that runs on the first load
 *   and then stops running. Someone whose Administration capability is removed
 *   mid-session keeps moving between admin screens until they hard-refresh.
 *
 *   And middleware only asks "signed in on an allowed domain", which is every
 *   @verzdesign.com address. So the distance between ~50 staff mailboxes and
 *   the client database was one function call in one file, and the eighth admin
 *   page somebody adds later is unprotected by FORGETTING rather than by
 *   decision. That is the failure mode this repo keeps meeting: the service
 *   token exemption, the decorative money capability, the super admin that
 *   three places had to refuse before it was actually refused.
 *
 * `notFound()` rather than a message, because a page you may not open should
 * not confirm that it exists. The friendly explanation still lives in the
 * layout, which is what somebody following a link from the app will hit.
 */
/**
 * Is two-factor compulsory, and has this person got one?
 *
 * Returns true only when the answer is "compulsory, and no". Everything else —
 * the setting off, a factor already enrolled, an unreadable setting, a failed
 * lookup — returns false.
 *
 * FAILS OPEN, on purpose and consistently with the middleware block it sits
 * beside. If this throws, the worst case is a session that skipped an
 * enrolment it should have been pushed into. The alternative is nobody being
 * able to open the console because a settings read timed out, and that is a
 * worse day than a delayed enrolment.
 */
async function mustEnrolFirst(): Promise<boolean> {
  try {
    await refreshSettings();
    if (setting("BRAIN_MFA_REQUIRED") !== "admins") return false;

    const cookieStore = cookies();
    const ssr = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll() {
            return cookieStore.getAll();
          },
          setAll() {},
        },
      }
    );
    const { data, error } = await ssr.auth.mfa.listFactors();
    // An error is NOT "no factors". PostgREST taught this project the same
    // lesson four times in one day: a failed read and an empty result look
    // identical if nobody checks, and here the difference is whether somebody
    // gets sent to an enrolment page they do not need.
    if (error) return false;
    return !(data?.totp ?? []).some((f) => f.status === "verified");
  } catch {
    return false;
  }
}

export async function requireAdmin(): Promise<AdminSession> {
  const session = await getAdminSession();
  if (!session.isAdmin) notFound();

  // Mandatory two-factor, when it is switched on (0066). The Security screen
  // is exempt for the obvious reason: it is where you enrol, so gating it on
  // having enrolled is a closed loop with the person on the outside. Same
  // shape as /auth/mfa sitting outside the middleware matcher.
  if (await mustEnrolFirst()) redirect("/admin/security?enrol=required");

  return session;
}

/**
 * The Security page's own guard: admin, but never redirected away for not
 * having the thing this page exists to give you.
 */
export async function requireAdminAllowingEnrolment(): Promise<AdminSession> {
  const session = await getAdminSession();
  if (!session.isAdmin) notFound();
  return session;
}

/**
 * The same gate for a route handler, plus the cross-site check the console
 * never had.
 *
 * Every mutating admin route accepts a cookie-authenticated POST and nothing
 * looks at where the request came from. That is safe today only because
 * Supabase's session cookie is `SameSite=Lax` by default and Lax blocks a
 * cross-site POST — protection this application inherits rather than chose, and
 * inherited protection disappears in a library upgrade with no test failing.
 *
 * Same-origin is asserted against the `host` header, which Vercel sets from the
 * request line, not from anything the caller can invent independently of it.
 * A missing Origin is allowed through: `fetch` from our own pages sends one,
 * but curl and the eval suite do not, and refusing them would break machine
 * callers to defend against a browser-only attack.
 */
export async function requireAdminApi(
  req: NextRequest
): Promise<{ session: AdminSession } | { response: NextResponse }> {
  const origin = req.headers.get("origin");
  if (origin && req.method !== "GET" && req.method !== "HEAD") {
    const host = req.headers.get("host");
    let originHost: string | null = null;
    try {
      originHost = new URL(origin).host;
    } catch {
      originHost = null;
    }
    if (!host || originHost !== host) {
      return {
        response: NextResponse.json(
          { error: "Cross-site request refused" },
          { status: 403 }
        ),
      };
    }
  }

  const session = await getAdminSession();
  if (!session.isAdmin) {
    return {
      response: NextResponse.json(
        { error: "Administration capability required" },
        { status: 403 }
      ),
    };
  }
  return { session };
}

/**
 * Who to record an admin action against.
 *
 * Every route wrote this expression out by hand, and one of them writing it
 * differently is how an audit trail acquires two spellings of the same person.
 */
export function actorId(session: AdminSession): string {
  return session.identity.employee?.id ?? session.email ?? "unknown-admin";
}
