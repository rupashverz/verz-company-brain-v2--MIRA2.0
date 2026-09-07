import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { requireAdminApi, actorId } from "@/lib/admin/guard";
import { siteKeyOf, hostOf } from "@/lib/site-health/full-check.mjs";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/site-watchlist — decide which sites are actually watched.
 *
 * Rupash's instruction, 2026-08-18: the nightly check should run against a list
 * he supplies rather than every domain in the database. The sweep checked 2,179
 * and produced 520 findings nobody could work through; this checks the sites
 * that matter, properly.
 *
 * THE ADDRESS IS CANONICALISED ON THE WAY IN, through the same helper the
 * checker uses, so the same site typed three ways is one row rather than three
 * — the duplication `canonical_domain()` exists to prevent on `websites`.
 *
 * IT KEEPS THE PATH, and that is not a detail. A WordPress install often lives
 * in a subdirectory (`wp.verzinc.com/live_beacons`), and a host like that
 * usually carries several. Reducing each to its bare host — which this route
 * used to do — made them the SAME PRIMARY KEY: adding the second silently
 * overwrote the first, the check tested the parent directory instead of the
 * site, and the plugin's REST endpoint was looked for at the origin, where a
 * subdirectory install does not serve it.
 *
 * ADDING AND REMOVING ARE BOTH AUDITED. "Why did nobody notice that site was
 * down for a week" has one plausible answer — somebody took it off the list —
 * and that needs to be visible.
 */
export async function POST(req: NextRequest) {
  const guard = await requireAdminApi(req);
  if ("response" in guard) return guard.response;
  const { session } = guard;

  let body: {
    action?: string;
    domain?: string;
    label?: string | null;
    note?: string | null;
    active?: boolean;
    forms?: unknown;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }

  const action = (body.action ?? "add").trim();
  const domain = siteKeyOf(body.domain ?? "");
  if (!domain) {
    return NextResponse.json(
      { error: "That does not look like a domain. Paste the site address, e.g. example.com" },
      { status: 400 }
    );
  }

  const supabase = supabaseService();

  if (action === "remove") {
    const { data: existing } = await supabase
      .from("site_watchlist")
      .select("domain, label")
      .eq("domain", domain)
      .maybeSingle();
    if (!existing) return NextResponse.json({ error: `${domain} is not on the list` }, { status: 404 });

    const { error } = await supabase.rpc("admin_audited_write", {
      p_action: "delete",
      p_table: "site_watchlist",
      p_where: { domain },
      p_set: {},
      p_actor_type: "employee",
      p_actor_id: actorId(session),
      p_entity_table: "site_watchlist",
      p_entity_id: domain,
      p_audit_action: "delete",
      p_before: { domain, label: existing.label },
      p_after: { domain, watched: false },
    });
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ ok: true, domain, watched: false });
  }

  // ---- add / update -------------------------------------------------------
  //
  // FORMS: null and [] mean different things and both are accepted. null is
  // "use the default", which the checker reads as the site's own contact page;
  // [] is "check no forms", which is a real answer for a site that has none.
  // Helpfully turning [] into the default would override a decision somebody
  // made on purpose.
  //
  // `submit` IS PRESERVED, not just `url`/`label`. It used to be dropped here
  // silently — full-check.mjs requires `f.submit === true` on the form's own
  // entry before it will ever POST to it (on top of the two site-wide
  // settings), and this was the only write path into `site_watchlist.forms`,
  // so no form could ever be marked for submission testing through the API,
  // even by a caller who explicitly asked for it.
  // `method` picks HOW a marked form is submitted: 'post' straight to the
  // handler (runs anywhere) or 'browser' through real Chromium (catches
  // front-end breakage, needs the VPS). Anything unrecognised falls back to
  // 'post' rather than being stored verbatim — an unknown value would read as
  // configured while doing nothing.
  // `ref` IS PRESERVED FOR THE SAME REASON `submit` HAD TO BE. This mapper
  // rebuilds each entry field by field, so anything not named here is dropped
  // silently -- which is exactly how `submit` came to be unsettable through
  // the only write path into this column. `ref` names WHICH form on a page
  // the check should target, and a page here can carry three.
  let forms: Array<{
    url: string;
    label: string | null;
    submit: boolean;
    method: "post" | "browser";
    ref: string | null;
  }> | null = null;
  if (Array.isArray(body.forms)) {
    forms = body.forms
      .map((f) => {
        if (typeof f === "string")
          return { url: f.trim(), label: null, submit: false, method: "post" as const, ref: null };
        const o = f as { url?: string; label?: string; submit?: boolean; method?: string; ref?: string };
        return {
          url: (o?.url ?? "").trim(),
          label: o?.label?.trim() || null,
          submit: o?.submit === true,
          method: o?.method === "browser" ? ("browser" as const) : ("post" as const),
          // Empty string means "choose automatically" and is stored as null,
          // so the two are one state rather than two that behave the same and
          // read differently.
          ref: o?.ref?.trim() || null,
        };
      })
      .filter((f) => f.url.length > 0);
  }

  // The client this domain belongs to, if we hold one. Looked up rather than
  // asked for: the person adding a site knows the address, not our uuid.
  //
  // Matched on the HOST, not the site key: `websites.domain` is a bare
  // canonical domain, so a subdirectory install would match nothing and lose
  // its client link. Every install under one host belongs to whoever owns that
  // host, which is the right answer here even when it is imprecise.
  const { data: site } = await supabase
    .from("websites")
    .select("client_id")
    .eq("domain", hostOf(domain))
    .not("client_id", "is", null)
    .limit(1)
    .maybeSingle();

  const { data: existing } = await supabase
    .from("site_watchlist")
    .select("domain, label, active, forms")
    .eq("domain", domain)
    .maybeSingle();

  const row = {
    domain,
    client_id: site?.client_id ?? null,
    label: body.label?.trim() || existing?.label || null,
    note: body.note?.trim() || null,
    active: body.active !== false,
    forms: forms ?? existing?.forms ?? null,
    added_by: session.identity.employee?.id ?? null,
  };

  // Insert or update, branched on the same `existing` check the audit action
  // already needed — no upsert mode required in admin_audited_write (0078),
  // since the route already knows which shape applies.
  const { error } = existing
    ? await supabase.rpc("admin_audited_write", {
        p_action: "update",
        p_table: "site_watchlist",
        p_where: { domain },
        p_set: row,
        p_actor_type: "employee",
        p_actor_id: actorId(session),
        p_entity_table: "site_watchlist",
        p_entity_id: domain,
        p_audit_action: "update",
        p_before: { ...existing },
        p_after: { domain, label: row.label, active: row.active, forms: row.forms, watched: true },
      })
    : await supabase.rpc("admin_audited_write", {
        p_action: "insert",
        p_table: "site_watchlist",
        p_where: {},
        p_set: row,
        p_actor_type: "employee",
        p_actor_id: actorId(session),
        p_entity_table: "site_watchlist",
        p_entity_id: domain,
        p_audit_action: "create",
        p_after: { domain, label: row.label, active: row.active, forms: row.forms, watched: true },
      });
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });

  return NextResponse.json({ ok: true, domain, watched: row.active, linkedClient: !!site?.client_id });
}
