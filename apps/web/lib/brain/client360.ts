import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * The "client 360" read — everything hanging off one client in one call.
 * Shared by GET /api/brain/client/:id and the client_360 tool the reasoner
 * calls, so there's exactly one place that knows the query shape.
 */
export async function getClient360(supabase: SupabaseClient, id: string) {
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

  const { data: client, error: clientError } = await supabase
    .from("clients")
    .select("*")
    .eq(isUuid ? "id" : "laravel_client_id", id)
    .maybeSingle();

  if (clientError) throw new Error(clientError.message);
  if (!client) return null;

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

  const { data: serviceLines } = await supabase
    .from("service_lines")
    .select("*")
    .eq("client_id", client.id)
    .order("expires_at", { ascending: true });

  const lines = serviceLines ?? [];
  const byType = (t: string) => lines.filter((l) => l.line_type === t);

  return {
    client,
    contacts: contacts ?? [],
    websites: websites ?? [],
    domains: byType("domain"),
    hosting: byType("hosting"),
    ssl: byType("ssl"),
    cdn: byType("cdn"),
    service_lines: lines,
    maintenance_plans: maintenancePlans ?? [],
    recent_tickets: tickets ?? [],
  };
}
