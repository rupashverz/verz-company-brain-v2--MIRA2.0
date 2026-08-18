import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { requireAdminApi, actorId } from "@/lib/admin/guard";
import { writeAuditLog } from "@/lib/audit";
import { hostOf } from "@/lib/site-health/full-check.mjs";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/site-watchlist — decide which sites are actually watched.
 *
 * Rupash's instruction, 2026-08-18: the nightly check should run against a list
 * he supplies rather than every domain in the database. The sweep checked 2,179
 * and produced 520 findings nobody could work through; this checks the sites
 * that matter, properly.
 *
 * THE DOMAIN IS CANONICALISED ON THE WAY IN, through the same helper the
 * checker uses. Somebody pasting `https://www.example.com/contact` means
 * `example.com`, and storing the URL as typed would produce a second row for
 * the same site the next time it was pasted differently — the exact duplication
 * `canonical_domain()` exists to prevent on `websites`.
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
  const domain = hostOf(body.domain ?? "");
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

    const { error } = await supabase.from("site_watchlist").delete().eq("domain", domain);
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });

    await writeAuditLog({
      actorType: "employee",
      actorId: actorId(session),
      entityTable: "site_watchlist",
      action: "delete",
      before: { domain, label: existing.label },
      after: { domain, watched: false },
    });
    return NextResponse.json({ ok: true, domain, watched: false });
  }

  // ---- add / update -------------------------------------------------------
  //
  // FORMS: null and [] mean different things and both are accepted. null is
  // "use the default", which the checker reads as the site's own contact page;
  // [] is "check no forms", which is a real answer for a site that has none.
  // Helpfully turning [] into the default would override a decision somebody
  // made on purpose.
  let forms: Array<{ url: string; label: string | null }> | null = null;
  if (Array.isArray(body.forms)) {
    forms = body.forms
      .map((f) => {
        if (typeof f === "string") return { url: f.trim(), label: null };
        const o = f as { url?: string; label?: string };
        return { url: (o?.url ?? "").trim(), label: o?.label?.trim() || null };
      })
      .filter((f) => f.url.length > 0);
  }

  // The client this domain belongs to, if we hold one. Looked up rather than
  // asked for: the person adding a site knows the address, not our uuid.
  const { data: site } = await supabase
    .from("websites")
    .select("client_id")
    .eq("domain", domain)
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

  const { error } = await supabase.from("site_watchlist").upsert(row, { onConflict: "domain" });
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });

  await writeAuditLog({
    actorType: "employee",
    actorId: actorId(session),
    entityTable: "site_watchlist",
    action: existing ? "update" : "create",
    before: existing ? { ...existing } : null,
    after: { domain, label: row.label, active: row.active, forms: row.forms, watched: true },
  });

  return NextResponse.json({ ok: true, domain, watched: row.active, linkedClient: !!site?.client_id });
}
