import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { requireAdminApi, actorId } from "@/lib/admin/guard";
import { writeAuditLog } from "@/lib/audit";

export const dynamic = "force-dynamic";

/**
 * GET/POST/DELETE /api/admin/saved-views — name a filtered list, come back
 * to it.
 *
 * THE ALLOWLIST LIVES HERE, NOT IN THE DATABASE. `saved_views.screen` is free
 * text so a screen added later never needs a migration to be allowed to have
 * views; this route is what actually decides which screen names are real,
 * because it is the one place that also knows each screen's basePath — the
 * database has no use for that mapping and should not be trusted to police
 * it either.
 *
 * PEOPLE IS NOT ON THE LIST, ON PURPOSE. Its filters are plain React state,
 * never round-tripped through the URL, so "save this view" would silently
 * capture an empty query string — a saved view that opens the unfiltered
 * list and looks like the feature is broken. Refusing it here is louder and
 * cheaper than that.
 */
const SCREENS: Record<string, string> = {
  clients: "/admin/clients",
  websites: "/admin/websites",
  knowledge: "/admin/knowledge",
  questions: "/admin/activity/questions",
  refusals: "/admin/activity/refusals",
  "site-health": "/admin/platform/site-health",
};

export async function GET(req: NextRequest) {
  const guard = await requireAdminApi(req);
  if ("response" in guard) return guard.response;

  const screen = req.nextUrl.searchParams.get("screen") ?? "";
  if (!SCREENS[screen]) {
    return NextResponse.json({ error: `Unknown screen: ${screen}` }, { status: 400 });
  }

  const { data, error } = await supabaseService()
    .from("saved_views")
    .select("id, name, params, created_at, employees(full_name)")
    .eq("screen", screen)
    .order("created_at", { ascending: false });
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });

  return NextResponse.json({
    views: (data ?? []).map((v) => {
      const emp = v.employees as { full_name?: string } | { full_name?: string }[] | null;
      const createdByName = Array.isArray(emp) ? emp[0]?.full_name ?? null : emp?.full_name ?? null;
      return {
        id: v.id,
        name: v.name,
        params: v.params,
        created_at: v.created_at,
        created_by_name: createdByName,
      };
    }),
  });
}

export async function POST(req: NextRequest) {
  const guard = await requireAdminApi(req);
  if ("response" in guard) return guard.response;
  const { session } = guard;

  let body: { screen?: string; name?: string; params?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }

  const screen = (body.screen ?? "").trim();
  const name = (body.name ?? "").trim();
  // The leading "?" is stripped if a caller sent it, so a saved row and the
  // href built from it are always the same shape regardless of which the
  // browser happened to hand back.
  const params = (body.params ?? "").trim().replace(/^\?/, "");

  if (!SCREENS[screen]) return NextResponse.json({ error: `Unknown screen: ${screen}` }, { status: 400 });
  if (!name) return NextResponse.json({ error: "Name is required" }, { status: 400 });
  if (name.length > 80) return NextResponse.json({ error: "Keep the name under 80 characters" }, { status: 400 });

  const supabase = supabaseService();
  const { data, error } = await supabase
    .from("saved_views")
    .insert({
      screen,
      name,
      params,
      created_by: session.identity.employee?.id ?? null,
    })
    .select("id")
    .single();
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });

  await writeAuditLog({
    actorType: "employee",
    actorId: actorId(session),
    entityTable: "saved_views",
    entityId: data.id,
    action: "create",
    after: { screen, name, params },
  });

  return NextResponse.json({ ok: true, id: data.id });
}

export async function DELETE(req: NextRequest) {
  const guard = await requireAdminApi(req);
  if ("response" in guard) return guard.response;
  const { session } = guard;

  const id = req.nextUrl.searchParams.get("id") ?? "";
  if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });

  const supabase = supabaseService();
  const { data: existing, error: readError } = await supabase
    .from("saved_views")
    .select("id, screen, name, params")
    .eq("id", id)
    .maybeSingle();
  if (readError) return NextResponse.json({ error: readError.message }, { status: 400 });
  if (!existing) return NextResponse.json({ error: "That view no longer exists" }, { status: 404 });

  const { error } = await supabase.from("saved_views").delete().eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });

  await writeAuditLog({
    actorType: "employee",
    actorId: actorId(session),
    entityTable: "saved_views",
    entityId: existing.id,
    action: "delete",
    before: { screen: existing.screen, name: existing.name, params: existing.params },
  });

  return NextResponse.json({ ok: true });
}
