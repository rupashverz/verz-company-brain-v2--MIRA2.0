import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { getAdminSession } from "@/lib/admin/guard";
import { writeAuditLog } from "@/lib/audit";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/roles — edit what a role can do.
 *
 * A seeded role is a starting position, not a policy. Staff was given client
 * records, renewals, tickets and SOPs because that looked like a reasonable
 * default for everybody — but the person who should decide that is the one
 * running the company, and they can only decide it if the screen is editable.
 */
export async function POST(req: NextRequest) {
  const session = await getAdminSession();
  if (!session.isAdmin) {
    return NextResponse.json({ error: "Administration capability required" }, { status: 403 });
  }

  const body = (await req.json()) as {
    action?: string;
    roleKey?: string;
    capabilityKey?: string;
    name?: string;
    description?: string;
  };

  const supabase = supabaseService();
  const actor = session.identity.employee;
  const audit = (
    entityId: string,
    action: "create" | "update" | "delete",
    after?: unknown,
    before?: unknown
  ) =>
    writeAuditLog({
      actorType: "employee",
      actorId: actor?.id ?? session.email ?? "unknown-admin",
      entityTable: "role_capabilities",
      entityId,
      action,
      before,
      after,
    });

  switch (body.action) {
    case "toggle_capability": {
      const { roleKey, capabilityKey } = body;
      if (!roleKey || !capabilityKey) {
        return NextResponse.json({ error: "roleKey and capabilityKey are required" }, { status: 400 });
      }

      // super_admin holds everything by definition — employee_capabilities()
      // grants it regardless of this table. Allowing the screen to "remove"
      // one would show a change that never takes effect, which is worse than
      // not offering it.
      if (roleKey === "super_admin") {
        return NextResponse.json(
          { error: "Super Admin always holds every capability — that is what keeps the console reachable." },
          { status: 400 }
        );
      }

      const { data: existing } = await supabase
        .from("role_capabilities")
        .select("role_key")
        .eq("role_key", roleKey)
        .eq("capability_key", capabilityKey)
        .maybeSingle();

      if (existing) {
        const { error } = await supabase
          .from("role_capabilities")
          .delete()
          .eq("role_key", roleKey)
          .eq("capability_key", capabilityKey);
        if (error) return NextResponse.json({ error: error.message }, { status: 400 });
        await audit(roleKey, "delete", undefined, { capability_key: capabilityKey });
      } else {
        const { error } = await supabase
          .from("role_capabilities")
          .insert({ role_key: roleKey, capability_key: capabilityKey });
        if (error) return NextResponse.json({ error: error.message }, { status: 400 });
        await audit(roleKey, "create", { capability_key: capabilityKey });
      }
      return NextResponse.json({ ok: true });
    }

    case "set_default": {
      const { roleKey } = body;
      if (!roleKey) return NextResponse.json({ error: "roleKey is required" }, { status: 400 });
      if (roleKey === "suspended") {
        return NextResponse.json(
          { error: "Suspended holds nothing — making it the default would lock out every new joiner." },
          { status: 400 }
        );
      }
      // Demote first. Only one role may be the default (partial unique index,
      // migration 0029) and doing these the other way round is rejected
      // outright — learned by writing migration 0033 the wrong way first.
      await supabase.from("roles").update({ is_default: false }).eq("is_default", true);
      const { error } = await supabase.from("roles").update({ is_default: true }).eq("key", roleKey);
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      await audit(roleKey, "update", { is_default: true });
      return NextResponse.json({ ok: true });
    }

    case "create_role": {
      const name = (body.name ?? "").trim();
      // Derive the key from the name rather than asking for both. One field
      // is one thing to get wrong, and nobody outside this file ever needs to
      // see the key.
      const key = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
      if (!name || !key) return NextResponse.json({ error: "A name is required" }, { status: 400 });

      const { error } = await supabase
        .from("roles")
        .insert({ key, name, description: body.description ?? null });
      if (error) {
        if (error.code === "23505") {
          return NextResponse.json({ error: `A role called "${name}" already exists.` }, { status: 409 });
        }
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
      // A role that reaches no assistant can hold every capability and still
      // do nothing, which is a confusing way to start.
      await supabase.from("role_assistants").insert({ role_key: key, assistant_key: "mira" });
      await audit(key, "create", { name });
      return NextResponse.json({ ok: true });
    }

    default:
      return NextResponse.json({ error: `Unknown action: ${body.action}` }, { status: 400 });
  }
}
