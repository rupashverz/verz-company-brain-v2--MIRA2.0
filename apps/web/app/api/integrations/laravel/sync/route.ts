import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { writeAuditLog } from "@/lib/audit";
import { safeCompare } from "@/lib/auth";

// See app/api/brain/client/[id]/route.ts — this route's own client lookups
// (matching websites to their parent client) must read live, not a stale
// fetch-cached result from an earlier sync run.
export const dynamic = "force-dynamic";

/**
 * POST /api/integrations/laravel/sync
 *
 * Receives a batch of client/website/maintenance records pushed FROM Laravel
 * (Laravel stays the system of record; this is a one-way sync into the
 * Brain's read layer for Phase 1 — see integrations/laravel/README.md for
 * the Laravel-side controller that calls this).
 *
 * Auth: expects `Authorization: Bearer <LARAVEL_API_TOKEN>` matching the
 * token configured on this deployment, so only Laravel can push data.
 *
 * This upserts by laravel_client_id / laravel_project_id so re-syncing is
 * idempotent. It intentionally does NOT delete rows that disappear from the
 * payload — deletions should be reviewed, not automatic (see docs/PERMISSIONS.md).
 */
interface LaravelSyncPayload {
  clients: Array<{
    laravel_client_id: string;
    name: string;
    company_registration?: string;
    status?: string;
  }>;
  websites: Array<{
    laravel_project_id: string;
    laravel_client_id: string;
    name: string;
    primary_url: string;
    technology?: string;
    status?: string;
  }>;
}

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization") ?? "";
  const expected = `Bearer ${process.env.LARAVEL_API_TOKEN ?? ""}`;
  if (!process.env.LARAVEL_API_TOKEN || !(await safeCompare(auth, expected))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const payload = (await req.json()) as Partial<LaravelSyncPayload>;
  const supabase = supabaseService();

  let clientsUpserted = 0;
  let websitesUpserted = 0;

  for (const client of payload.clients ?? []) {
    const { error } = await supabase
      .from("clients")
      .upsert(
        {
          laravel_client_id: client.laravel_client_id,
          name: client.name,
          company_registration: client.company_registration ?? null,
          status: client.status ?? "active",
        },
        { onConflict: "laravel_client_id" }
      );
    if (!error) clientsUpserted++;
  }

  for (const website of payload.websites ?? []) {
    const { data: clientRow } = await supabase
      .from("clients")
      .select("id")
      .eq("laravel_client_id", website.laravel_client_id)
      .maybeSingle();

    if (!clientRow) continue; // client must sync before its websites

    const { error } = await supabase.from("websites").upsert(
      {
        laravel_project_id: website.laravel_project_id,
        client_id: clientRow.id,
        name: website.name,
        primary_url: website.primary_url,
        technology: website.technology ?? null,
        status: website.status ?? "live",
      },
      { onConflict: "laravel_project_id" }
    );
    if (!error) websitesUpserted++;
  }

  await writeAuditLog({
    actorType: "system",
    actorId: "laravel_sync",
    entityTable: "clients,websites",
    action: "update",
    metadata: { clientsUpserted, websitesUpserted },
  });

  return NextResponse.json({ clientsUpserted, websitesUpserted });
}
