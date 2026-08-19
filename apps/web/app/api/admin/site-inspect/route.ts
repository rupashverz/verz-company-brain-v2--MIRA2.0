import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { requireAdminApi } from "@/lib/admin/guard";
import { detectCms, verifyExemption } from "@/lib/site-health/detect-cms.mjs";
import { siteKeyOf } from "@/lib/site-health/full-check.mjs";

export const dynamic = "force-dynamic";
// Two outbound requests to somebody else's server, each with its own timeout.
export const maxDuration = 45;

/**
 * POST /api/admin/site-inspect — what is this site built on, and is our
 * monitoring exemption actually working on it?
 *
 * TWO QUESTIONS, ONE ROUND TRIP, because they are never asked separately: the
 * platform decides which exemption is even possible, and the exemption check
 * is meaningless without knowing whether the platform supports one.
 *
 * "ALL SET" MUST BE MEASURED, NOT PRINTED. Rupash, 2026-08-19: *"system says
 * all set, it should do the test and ensure it is really set and if anything
 * wrong then should say so."* Configuration screens that report their own
 * intentions are how the mention gate shipped refusing everything and looked
 * fixed, and how nine tables logged nothing for weeks while the console
 * displayed an audit page. So this asks the client site directly, with the
 * real secret, and reports which of the four things that must be true actually
 * are — rather than inferring readiness from the fact that a setting is on.
 *
 * NOT AUDITED, and that is the same call the search endpoint makes. This
 * mutates nothing and moves no client data; it fetches a public page the way
 * any browser would. Auditing every read would bury the writes that matter.
 */
export async function POST(req: NextRequest) {
  const guard = await requireAdminApi(req);
  if ("response" in guard) return guard.response;

  let body: { url?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }

  const url = (body.url ?? "").trim();
  if (!url) return NextResponse.json({ error: "url is required" }, { status: 400 });

  const detection = await detectCms(url);

  // The exemption is a WordPress mu-plugin today, so probing for it on a
  // Shopify store would report "not installed" for something that could never
  // be installed — a false problem, which is worse than no answer. Asked only
  // where the answer means something.
  // THE SITE'S OWN KEY (0081). Verifying against the wrong key would report
  // "not installed" for a site that is installed perfectly — the plugin
  // answers 404 to a key it does not recognise, and that is indistinguishable
  // from absence by design.
  const domain = siteKeyOf(url);
  const { data: keyRow } = domain
    ? await supabaseService().from("site_monitor_keys").select("secret").eq("domain", domain).maybeSingle()
    : { data: null };
  const secret = keyRow?.secret || (process.env.SITE_CHECK_FORM_SECRET || "").trim() || null;

  const exemption =
    detection.cms === "wordpress"
      ? await verifyExemption(url, secret)
      : {
          ok: false,
          stage: "not-applicable",
          detail: detection.strategy?.note ?? "No exemption applies to this platform.",
        };

  return NextResponse.json({ detection, exemption });
}
