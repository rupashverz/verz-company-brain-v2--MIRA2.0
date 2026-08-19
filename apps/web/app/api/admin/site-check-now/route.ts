import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { requireAdminApi, actorId } from "@/lib/admin/guard";
import { fullCheck, siteKeyOf, hostOf } from "@/lib/site-health/full-check.mjs";
import { recordRunHistory, recordFormRuns } from "@/lib/site-health/record-run.mjs";

export const dynamic = "force-dynamic";
// DNS, three HTTP attempts, a TLS handshake and any forms. Comfortably inside
// this, and comfortably outside the platform default.
export const maxDuration = 60;

/**
 * POST /api/admin/site-check-now — run the full check against one address, now.
 *
 * Rupash asked for this alongside the watchlist: *"in case we wanted to run a
 * manual site health check then we can have a text box where we will put the
 * website url"*. It is the same check the nightly run performs, through the
 * same function — a manual check that used its own logic could say a site was
 * fine while the nightly one flagged it, with no way to tell which was lying.
 *
 * THE SITE DOES NOT HAVE TO BE ON THE WATCHLIST OR IN THE DATABASE. Checking an
 * address somebody has just been sent is most of the point: a client rings to
 * say their site is down, and the question is answered before the call ends.
 *
 * THE RESULT IS STORED, tagged `checked_scope = 'manual'`. A one-off check and
 * a nightly result are different evidence — one says "somebody was worried
 * about this at 11:04", the other says "the sweep found it" — and they were
 * about to be written into the same row with nothing to tell them apart.
 *
 * NO STEP-UP AND NO THROTTLE, unlike export, and the difference is worth
 * stating: this reads a public website and writes one row about it. It moves no
 * client data anywhere. The cost of abuse is our own outbound requests, which
 * the 60-second ceiling bounds, not a copy of the client list.
 */
export async function POST(req: NextRequest) {
  const guard = await requireAdminApi(req);
  if ("response" in guard) return guard.response;
  const { session } = guard;

  let body: { url?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }

  const domain = siteKeyOf(body.url ?? "");
  if (!domain || !domain.includes(".")) {
    return NextResponse.json(
      { error: "That does not look like a website address. Try example.com, or paste the full URL." },
      { status: 400 }
    );
  }

  const supabase = supabaseService();

  // If it is on the watchlist, check the forms that list names — so a manual
  // run of a watched site is the SAME check the nightly run does, rather than
  // a thinner one that could disagree with it.
  const { data: watched } = await supabase
    .from("site_watchlist")
    .select("forms")
    .eq("domain", domain)
    .maybeSingle();

  let result;
  try {
    // jsonb comes back as unknown; fullCheck accepts strings or {url,label}
    // and ignores anything without a url, so a malformed row degrades to
    // "no forms checked" rather than throwing mid-sweep.
    const forms = (Array.isArray(watched?.forms) ? watched.forms : []) as Array<
      string | { url?: string; label?: string }
    >;
    // The manual check submits under exactly the same conditions as the
    // nightly one — master switch on, address set, that form marked. A manual
    // check that submitted when the nightly one would not would give a
    // different answer to the same question, which is the whole failure this
    // shared module exists to prevent.
    const { data: settingRows } = await supabase
      .from("settings")
      .select("key, value")
      .in("key", ["SITE_CHECK_SUBMIT_FORMS", "SITE_CHECK_TEST_EMAIL", "SITE_CHECK_TEST_MESSAGE"]);
    const setting = new Map((settingRows ?? []).map((r) => [r.key as string, (r.value ?? "").trim()]));
    const submit =
      setting.get("SITE_CHECK_SUBMIT_FORMS") === "on" && setting.get("SITE_CHECK_TEST_EMAIL")
        ? {
            email: setting.get("SITE_CHECK_TEST_EMAIL") as string,
            message:
              setting.get("SITE_CHECK_TEST_MESSAGE") ||
              "Automated health check from Verz Design. Please ignore this message - no reply is needed.",
            // THIS SITE'S OWN KEY (0081), read from the database so the manual
            // check and the nightly run use the same value for the same site.
            // The legacy shared env var is honoured as a fallback until every
            // site has been rotated onto its own.
            secret:
              (await supabase
                .from("site_monitor_keys")
                .select("secret")
                .eq("domain", domain)
                .maybeSingle()).data?.secret ||
              (process.env.SITE_CHECK_FORM_SECRET || "").trim() ||
              null,
          }
        : null;

    result = await fullCheck(domain, { forms, submit });
  } catch (err) {
    // A crashed check is not a failed site, and saying "down" here would be a
    // lie about somebody's business.
    return NextResponse.json(
      { error: `The check itself failed: ${err instanceof Error ? err.message : String(err)}` },
      { status: 500 }
    );
  }

  // What our own records claim, captured at check time so the disagreement is
  // readable later without re-joining to service_lines, whose rows change.
  const { data: line } = await supabase
    .from("service_lines")
    .select("status, expires_at")
    .eq("domain_linked", hostOf(domain))
    .order("expires_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const row = {
    domain: result.domain,
    last_checked_at: result.checked_at,
    reachable: result.reachable,
    http_status: result.http_status,
    cert_valid_to: result.cert_valid_to,
    cert_days_remaining: result.cert_days_remaining,
    cert_issuer: result.cert_issuer,
    ns_ok: result.ns_ok,
    ns_records: result.ns_records,
    a_ok: result.a_ok,
    a_records: result.a_records,
    mx_ok: result.mx_ok,
    mx_records: result.mx_records,
    forms_ok: result.forms_ok,
    form_results: result.form_results,
    check_error: result.check_error,
    checked_scope: "manual",
    recorded_status: line?.status ?? null,
    recorded_expiry: line?.expires_at ?? null,
    finding: result.finding,
    // A manual check is somebody looking on purpose, so it clears any earlier
    // acknowledgement: the state has been re-examined and this is the current
    // answer. Leaving a stale "acknowledged" on a fresh failure is how a real
    // outage stays hidden behind last month's judgement.
    acknowledged_at: null,
    acknowledged_by: null,
  };

  // Insert or update, branched on whether a check for this domain already
  // exists — same insert-or-update shape as site-watchlist's add/update,
  // atomic with its audit row (0078).
  const { data: alreadyChecked } = await supabase
    .from("site_checks")
    .select("domain")
    .eq("domain", result.domain)
    .maybeSingle();

  const { error: writeError } = alreadyChecked
    ? await supabase.rpc("admin_audited_write", {
        p_action: "update",
        p_table: "site_checks",
        p_where: { domain: result.domain },
        p_set: row,
        p_actor_type: "employee",
        p_actor_id: actorId(session),
        p_entity_table: "site_checks",
        p_entity_id: result.domain,
        p_audit_action: "update",
        p_after: { domain: result.domain, operation: "manual check", finding: result.finding },
      })
    : await supabase.rpc("admin_audited_write", {
        p_action: "insert",
        p_table: "site_checks",
        p_where: {},
        p_set: row,
        p_actor_type: "employee",
        p_actor_id: actorId(session),
        p_entity_table: "site_checks",
        p_entity_id: result.domain,
        p_audit_action: "create",
        p_after: { domain: result.domain, operation: "manual check", finding: result.finding },
      });

  if (writeError) {
    // The check ran and its answer is worth returning even if storing it
    // failed — refusing here would throw away the thing the person asked for.
    console.error("[site-check-now] could not store the result", writeError);
    return NextResponse.json({ ok: true, stored: false, storeError: writeError.message, result });
  }

  // The history row (0084), through the same helper the nightly run uses so
  // the two cannot drift. Allowed to fail without failing the check.
  await recordRunHistory(supabase, result, "manual");
  await recordFormRuns(supabase, result, "manual");

  return NextResponse.json({ ok: true, stored: true, result });
}
