import { NextRequest, NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin/guard";
import { describeForms } from "@/lib/site-health/form-ref.mjs";

export const dynamic = "force-dynamic";
// One outbound request to somebody else's server, with room for a slow one.
export const maxDuration = 30;

const UA = "VerzCompanyBrain-HealthCheck/1.0 (+admin console)";

/**
 * POST /api/admin/site-forms — what forms are on this page, and which would
 * the checker pick?
 *
 * ── WHY THIS EXISTS ───────────────────────────────────────────────────────
 *
 * The nightly check already RECORDS which form it submitted, which answers
 * "what did you do" and leaves the harder half to a conversation: somebody
 * had to open wp-admin, find the Contact Form 7 ids, and say which one is the
 * enquiry form. Rupash's correction, 2026-09-07: *"system should check and
 * show the Form ID which Admin can select if the page has more than one
 * form"*. The system finds them; the person chooses; the choice is stored
 * where the check reads it.
 *
 * That matters because the pages this runs against are not simple. On
 * `seo.verzdesign.com` the homepage carries TWO Contact Form 7 forms and
 * `/contact-us/` carries THREE, and on 2026-09-03 two check methods returned
 * opposite verdicts for the same URL because nothing said which form either
 * of them had filled.
 *
 * ── IT REPORTS THE AUTOMATIC CHOICE RATHER THAN HIDING IT ─────────────────
 *
 * "Choose automatically" is only an informed option if the screen can say
 * which form that means today. So one entry comes back marked `isAutoChoice`,
 * from the SAME picker the checker uses — not a second copy of the rules,
 * which is the duplication this feature exists downstream of.
 *
 * NOT AUDITED, on the same reasoning as site-inspect: this mutates nothing and
 * fetches a public page the way any browser would. Auditing every read buries
 * the writes that matter.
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

  const raw = (body.url ?? "").trim();
  if (!raw) return NextResponse.json({ error: "A page URL is required" }, { status: 400 });

  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return NextResponse.json({ error: "That is not a URL" }, { status: 400 });
  }
  // http and https only. This fetches whatever it is handed, from a server
  // holding service-role credentials, so the scheme is an allowlist rather
  // than a denylist.
  if (!/^https?:$/.test(url.protocol)) {
    return NextResponse.json({ error: "Only http and https pages can be scanned" }, { status: 400 });
  }

  let html: string;
  try {
    const res = await fetch(url.toString(), {
      headers: { "user-agent": UA },
      signal: AbortSignal.timeout(20_000),
      redirect: "follow",
    });
    if (!res.ok) {
      return NextResponse.json(
        { error: `The page answered HTTP ${res.status}`, status: res.status, forms: [] },
        { status: 200 }
      );
    }
    html = await res.text();
  } catch (err) {
    return NextResponse.json(
      { error: `Could not load the page: ${err instanceof Error ? err.message : String(err)}`, forms: [] },
      { status: 200 }
    );
  }

  const forms = describeForms(html);

  // THE SAME INTERSTITIAL TEST THE NIGHTLY CHECK USES, for the same reason.
  // On 2026-09-06 the runner was served 12 KB stripped pages and two client
  // sites were reported as having broken forms. A scan that returned "no
  // forms on this page" from a throttled response would be that mistake
  // again, with somebody about to save the answer into the watchlist.
  const looksBlocked =
    forms.length === 0 && (html.length < 25_000 || !/wp-content|wp-includes|wp-json/i.test(html));

  return NextResponse.json({
    url: url.toString(),
    bytes: html.length,
    forms,
    blocked: looksBlocked,
    error: looksBlocked
      ? `The page answered 200 with only ${html.length} bytes and no forms — this is probably a block or cached page rather than the real one. Try again in a few minutes.`
      : null,
  });
}
