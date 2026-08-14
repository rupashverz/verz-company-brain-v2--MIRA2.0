import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * The "client 360" read — everything hanging off one client in one call.
 * Shared by GET /api/brain/client/:id and the client_360 tool the reasoner
 * calls, so there's exactly one place that knows the query shape.
 */
export async function getClient360(supabase: SupabaseClient, id: string) {
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

  // Non-uuid falls back to an exact (case-insensitive) name match. It used
  // to look up `laravel_client_id`, which could never match anything —
  // Laravel has no clients table and no client id to sync, so that column
  // was always null and was dropped in migration 0010. A name match is at
  // least reachable; for anything fuzzier the caller should use
  // search_clients first and pass back a real uuid.
  const { data: client, error: clientError } = isUuid
    ? await supabase.from("clients").select("*").eq("id", id).maybeSingle()
    : await supabase.from("clients").select("*").ilike("name", id).limit(1).maybeSingle();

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
    // Embed maintenance_types so the plan's type name is resolved through
    // the FK (laravel_type_id) rather than read from the denormalized
    // plan_type text. Both are kept in step by the sync, but only the
    // lookup is authoritative: if Laravel renames a type, any plan row that
    // isn't re-upserted on the next run keeps a stale plan_type string,
    // while the join always returns the current title. sync-verify.mjs
    // check 4 fails loudly if the two ever disagree.
    supabase.from("maintenance_plans").select("*, maintenance_types(id, title)").eq("client_id", client.id),
    supabase
      .from("tickets")
      .select("*")
      .eq("client_id", client.id)
      .order("created_at", { ascending: false })
      .limit(5),
  ]);

  const [{ data: serviceLines }, { data: projectTypes }, { data: hostingTypes }] = await Promise.all([
    supabase
      .from("service_lines")
      .select("*")
      .eq("client_id", client.id)
      .order("expires_at", { ascending: true }),
    // Fetched separately rather than embedded: there is deliberately no FK
    // from maintenance_plans.project_type_raw to project_types (see
    // migration 0013 — the lookup isn't synced from Laravel, so an FK would
    // let an unexpected new Laravel value break the sync), and PostgREST
    // can only auto-embed across a real FK. Seven rows, so the extra round
    // trip costs nothing.
    supabase.from("project_types").select("id, title"),
    supabase.from("hosting_types").select("id, title, provider, is_verz_hosting"),
  ]);
  const projectTypeById = new Map((projectTypes ?? []).map((t) => [t.id, t.title]));
  const hostingTypeById = new Map((hostingTypes ?? []).map((t) => [t.id, t]));

  const lines = serviceLines ?? [];
  const byType = (t: string) => lines.filter((l) => l.line_type === t);

  // Resolve plan_type from the joined lookup, falling back to the
  // denormalized column only when a plan has no laravel_type_id at all
  // (the seed fixture). The embedded object itself is dropped from the
  // response — callers get one authoritative plan_type string, not two
  // fields that could disagree.
  const plans = (maintenancePlans ?? []).map((plan) => {
    const { maintenance_types: type, ...rest } = plan as typeof plan & {
      maintenance_types?: { id: number; title: string } | null;
    };
    return {
      ...rest,
      plan_type: type?.title ?? rest.plan_type,
      // Readable labels alongside the raw ints, so the reasoner can say
      // "Shopify" and "Business 40 (GCE)" rather than "3" and "4".
      project_type: rest.project_type_raw != null ? projectTypeById.get(rest.project_type_raw) ?? null : null,
      hosting_type: rest.hosting_type_raw != null ? hostingTypeById.get(rest.hosting_type_raw)?.title ?? null : null,
      hosting_provider: rest.hosting_type_raw != null ? hostingTypeById.get(rest.hosting_type_raw)?.provider ?? null : null,
      // Several hosting values mean "we do NOT host this" — Client's Own
      // Hosting, Not Available, No Hosting Records. Surfacing that as a
      // boolean stops the reasoner reading those as a hosting plan Verz
      // needs to renew.
      hosted_by_verz:
        rest.hosting_type_raw != null ? hostingTypeById.get(rest.hosting_type_raw)?.is_verz_hosting ?? null : null,
    };
  });

  return {
    client,
    contacts: contacts ?? [],
    websites: websites ?? [],
    domains: byType("domain"),
    hosting: byType("hosting"),
    ssl: byType("ssl"),
    cdn: byType("cdn"),
    service_lines: lines,
    maintenance_plans: plans,
    recent_tickets: tickets ?? [],
  };
}
