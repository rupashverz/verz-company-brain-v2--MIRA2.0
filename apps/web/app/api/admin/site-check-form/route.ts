import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { requireAdminApi } from "@/lib/admin/guard";
import { checkForm, submitForm, siteKeyOf, urlOf } from "@/lib/site-health/full-check.mjs";
import { recordFormRuns } from "@/lib/site-health/record-run.mjs";

export const dynamic = "force-dynamic";
// One page load and one submission against somebody else's server.
export const maxDuration = 60;

/**
 * POST /api/admin/site-check-form — test ONE form, on its own.
 *
 * Rupash, 2026-08-19: *"I can manually test each form one by one if I want"*.
 * The whole-site button re-runs DNS, MX, TLS and every other form to answer a
 * question about one of them — slow, and it posts test messages through forms
 * nobody asked about. A client's inbox is on the other end of each of those,
 * which makes "check everything" the wrong default for a button somebody
 * presses while fixing one thing.
 *
 * IT REUSES THE SAME TWO FUNCTIONS the nightly run uses — `checkForm` and
 * `submitForm` — rather than a lighter reimplementation. A manual test that
 * could pass while the nightly run failed, or the reverse, would leave nobody
 * able to say which was telling the truth. That is this repo's most expensive
 * recurring failure and it is not worth re-earning for a convenience button.
 *
 * THE FORM MUST ALREADY BE ON THE WATCHLIST. This is not a free-text form
 * tester: it posts a real message to a real business, so the address has to be
 * one somebody deliberately configured rather than one typed into a box.
 */
export async function POST(req: NextRequest) {
  const guard = await requireAdminApi(req);
  if ("response" in guard) return guard.response;

  let body: { domain?: string; formUrl?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }

  const domain = siteKeyOf(body.domain ?? "");
  const formUrl = (body.formUrl ?? "").trim();
  if (!domain || !formUrl) {
    return NextResponse.json({ error: "domain and formUrl are required" }, { status: 400 });
  }

  const supabase = supabaseService();

  const { data: site, error: readError } = await supabase
    .from("site_watchlist")
    .select("domain, forms")
    .eq("domain", domain)
    .maybeSingle();
  if (readError) return NextResponse.json({ error: readError.message }, { status: 400 });
  if (!site) return NextResponse.json({ error: `${domain} is not on the watchlist` }, { status: 404 });

  const forms = (Array.isArray(site.forms) ? site.forms : []) as Array<{
    url?: string;
    label?: string | null;
    submit?: boolean;
    method?: string;
  }>;
  const form = forms.find((f) => f?.url === formUrl);
  if (!form) {
    return NextResponse.json(
      { error: "That form is not configured on this site. Add it first, then test it." },
      { status: 404 }
    );
  }

  // Same three gates as every other submission path, read the same way: the
  // master switch, a test address, and this form's own marking. A convenience
  // button must not be a way around a control.
  const { data: settingRows } = await supabase
    .from("settings")
    .select("key, value")
    .in("key", ["SITE_CHECK_SUBMIT_FORMS", "SITE_CHECK_TEST_EMAIL", "SITE_CHECK_TEST_MESSAGE"]);
  const setting = new Map((settingRows ?? []).map((r) => [r.key as string, (r.value ?? "").trim()]));

  const { data: keyRow } = await supabase
    .from("site_monitor_keys")
    .select("secret")
    .eq("domain", domain)
    .maybeSingle();

  const submitOn = setting.get("SITE_CHECK_SUBMIT_FORMS") === "on";
  const testEmail = setting.get("SITE_CHECK_TEST_EMAIL") || "";

  const rendered = await checkForm(formUrl);
  const entry: Record<string, unknown> = { ...rendered, label: form.label ?? null, method: form.method ?? "post" };

  if (form.submit === true && submitOn && testEmail && rendered.loaded) {
    entry.submission = await submitForm(formUrl, {
      email: testEmail,
      message:
        setting.get("SITE_CHECK_TEST_MESSAGE") ||
        "Automated health check from Verz Design. Please ignore this message - no reply is needed.",
      secret: keyRow?.secret || (process.env.SITE_CHECK_FORM_SECRET || "").trim() || null,
      wpRoot: urlOf(domain),
    });
  } else if (form.submit !== true) {
    entry.submission = { attempted: false, reason: "this form is not marked for submission testing" };
  } else if (!submitOn || !testEmail) {
    entry.submission = { attempted: false, reason: "submission testing is off, or no test address is set" };
  }

  // Recorded through the same helper as every other path, scoped 'form' so a
  // history can tell a single deliberate test apart from the nightly sweep.
  await recordFormRuns(
    supabase,
    { domain, checked_at: new Date().toISOString(), form_results: [entry] },
    "form"
  );

  return NextResponse.json({ ok: true, result: entry });
}
