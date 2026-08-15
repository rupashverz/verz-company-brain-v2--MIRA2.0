import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { supabaseService } from "@/lib/supabase";
import { resolveIdentity, type BrainIdentity } from "@/lib/brain/access";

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
