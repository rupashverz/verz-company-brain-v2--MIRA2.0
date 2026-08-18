import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

/**
 * Was the second factor entered RECENTLY, not merely at some point?
 * Roadmap §2.12.1.
 *
 * Export is the one endpoint whose whole purpose is moving client names,
 * emails, phone numbers and contract values out of this system. It is
 * throttled and it is announced, both of which are detection. This is the
 * control: a borrowed session, an unlocked laptop or a stolen cookie can do
 * everything else in the console, and cannot take the client list without the
 * authenticator in somebody's pocket.
 *
 * "RECENTLY" IS THE WHOLE POINT. A session that passed a challenge seven days
 * ago is aal2 for those seven days, which is right for reading and useless as a
 * gate on bulk extraction — the attacker inherits the challenge along with the
 * cookie. Fifteen minutes means the person is at the keyboard now.
 *
 * IT ONLY APPLIES TO PEOPLE WHO HAVE A FACTOR, exactly like the middleware
 * check, and for the same reason: enforcement follows enrolment, so this cannot
 * lock out an administrator who has not enrolled and would have to undo it.
 * Somebody without TOTP still gets the throttle and the alert, and the console
 * says plainly that enrolling upgrades this from detection to a control.
 *
 * THE TOKEN IS DECODED, NOT VERIFIED, and that is safe here rather than lazy:
 * `getUser()` has already validated this session against the auth server on the
 * way in, so the claims are being read from something already proven genuine.
 * Verifying the signature again would need the JWT secret in this process for
 * no additional guarantee.
 */
export type StepUpResult =
  | { ok: true; reason: "verified_recently" | "no_factor_enrolled" }
  | { ok: false; reason: "challenge_required"; message: string };

interface AmrEntry {
  method?: string;
  timestamp?: number;
}

function decodeClaims(accessToken: string): { aal?: string; amr?: AmrEntry[] } | null {
  try {
    const payload = accessToken.split(".")[1];
    if (!payload) return null;
    const json = Buffer.from(payload.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    return JSON.parse(json);
  } catch {
    return null;
  }
}

export async function requireRecentMfa(maxAgeMinutes = 15): Promise<StepUpResult> {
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

  // No verified factor means there is nothing to step up to. Passing here is
  // deliberate: refusing would make export impossible for an administrator who
  // has not enrolled, which is every administrator on the day this ships.
  const { data: factors } = await ssr.auth.mfa.listFactors();
  const enrolled = (factors?.totp ?? []).some((f) => f.status === "verified");
  if (!enrolled) return { ok: true, reason: "no_factor_enrolled" };

  const { data } = await ssr.auth.getSession();
  const token = data.session?.access_token;
  const claims = token ? decodeClaims(token) : null;

  if (claims?.aal !== "aal2") {
    return {
      ok: false,
      reason: "challenge_required",
      message:
        "Exporting client data needs your authenticator code. Open the console, complete the two-factor check, and try again.",
    };
  }

  // `amr` records how and WHEN each factor was satisfied. The most recent
  // second-factor entry is the one that matters; a missing timestamp is treated
  // as too old rather than as fine, because an unreadable claim is not evidence
  // that somebody just authenticated.
  const secondFactor = (claims.amr ?? [])
    .filter((e) => e.method && e.method !== "password" && e.method !== "otp" && e.method !== "magiclink")
    .map((e) => e.timestamp ?? 0)
    .sort((a, b) => b - a)[0];

  const ageMinutes = secondFactor ? (Date.now() / 1000 - secondFactor) / 60 : Infinity;
  if (ageMinutes > maxAgeMinutes) {
    return {
      ok: false,
      reason: "challenge_required",
      message: `Your two-factor check was ${Number.isFinite(ageMinutes) ? `${Math.round(ageMinutes)} minutes` : "some time"} ago. Exporting client data needs one from the last ${maxAgeMinutes} minutes — sign out and back in, or complete the check again.`,
    };
  }

  return { ok: true, reason: "verified_recently" };
}
