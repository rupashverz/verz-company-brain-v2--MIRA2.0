import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { requireAdminApi, actorId } from "@/lib/admin/guard";
import { writeAuditLog } from "@/lib/audit";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/site-checks — acknowledge a finding, or put it back.
 *
 * `acknowledged_at` has existed since migration 0040 and the Site health screen
 * has always filtered on it. Nothing ever wrote it, so a finding somebody had
 * looked at and accepted came back the next day, and the next — which is how a
 * list of 517 stays a list of 517 and stops being read at all.
 *
 * ACKNOWLEDGING IS NOT FIXING, and the wording on the screen says so. It means
 * "a person has seen this and decided it needs nothing", which is exactly the
 * state most of these are in: a hosting block that drops our probes, a domain
 * the client moved away deliberately. The nightly sweep still re-checks them;
 * what stops is the pretence that nobody has looked.
 *
 * ONE DOMAIN PER REQUEST, and audited. This is a judgement recorded against a
 * person, and a bulk "acknowledge everything" button would turn 517 individual
 * judgements into one click nobody could later account for.
 */
export async function POST(req: NextRequest) {
  const guard = await requireAdminApi(req);
  if ("response" in guard) return guard.response;
  const { session } = guard;

  const body = (await req.json()) as { domain?: string; acknowledge?: boolean; note?: string };
  const domain = (body.domain ?? "").trim();
  if (!domain) return NextResponse.json({ error: "domain is required" }, { status: 400 });

  const supabase = supabaseService();
  const { data: existing, error: readError } = await supabase
    .from("site_checks")
    .select("domain, finding, verdict, acknowledged_at")
    .eq("domain", domain)
    .maybeSingle();
  if (readError) return NextResponse.json({ error: readError.message }, { status: 400 });
  if (!existing) return NextResponse.json({ error: `No check on record for ${domain}` }, { status: 404 });

  const acknowledge = body.acknowledge !== false;
  const { error } = await supabase
    .from("site_checks")
    .update({
      acknowledged_at: acknowledge ? new Date().toISOString() : null,
      acknowledged_by: acknowledge ? session.identity.employee?.id ?? null : null,
    })
    .eq("domain", domain);
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });

  await writeAuditLog({
    actorType: "employee",
    actorId: actorId(session),
    entityTable: "site_checks",
    // site_checks is keyed by domain, not a uuid, and entity_id is a uuid
    // column — so the domain travels in the payload where the audit page
    // renders it, rather than being forced into a column that cannot hold it.
    action: "update",
    before: { domain, acknowledged_at: existing.acknowledged_at },
    after: {
      domain,
      finding: existing.finding,
      acknowledged: acknowledge,
      note: (body.note ?? "").trim() || null,
    },
  });

  return NextResponse.json({ ok: true });
}
