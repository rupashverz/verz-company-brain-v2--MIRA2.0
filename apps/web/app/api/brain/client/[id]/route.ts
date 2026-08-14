import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";

/**
 * GET /api/brain/client/:id
 *
 * The "client 360" endpoint — answers "give me everything about ABC before I
 * contact them" (Maintenance Brain v1, question 9). Pulls the client record
 * plus everything that hangs off it in one call, so both the UI and Dify's
 * tool-calling can use a single request instead of chaining several.
 *
 * :id may be a Supabase clients.id (uuid) or a Laravel client id — both are
 * tried so the endpoint works from either system's identifier.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  const supabase = supabaseService();
  const id = params.id;

  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

  const { data: client, error: clientError } = await supabase
    .from("clients")
    .select("*")
    .eq(isUuid ? "id" : "laravel_client_id", id)
    .maybeSingle();

  if (clientError) {
    return NextResponse.json({ error: clientError.message }, { status: 500 });
  }
  if (!client) {
    return NextResponse.json({ error: "Client not found" }, { status: 404 });
  }

  const [
    { data: contacts },
    { data: websites },
    { data: maintenancePlans },
    { data: tickets },
  ] = await Promise.all([
    supabase.from("contacts").select("*").eq("client_id", client.id),
    supabase.from("websites").select("*").eq("client_id", client.id),
    supabase.from("maintenance_plans").select("*").eq("client_id", client.id),
    supabase
      .from("tickets")
      .select("*")
      .eq("client_id", client.id)
      .order("created_at", { ascending: false })
      .limit(5),
  ]);

  const websiteIds = (websites ?? []).map((w) => w.id);
  let domains: unknown[] = [];
  let hosting: unknown[] = [];

  if (websiteIds.length > 0) {
    const [{ data: d }, { data: h }] = await Promise.all([
      supabase.from("domains").select("*").in("website_id", websiteIds),
      supabase.from("hosting_plans").select("*").in("website_id", websiteIds),
    ]);
    domains = d ?? [];
    hosting = h ?? [];
  }

  return NextResponse.json({
    client,
    contacts: contacts ?? [],
    websites: websites ?? [],
    domains,
    hosting,
    maintenance_plans: maintenancePlans ?? [],
    recent_tickets: tickets ?? [],
  });
}
