import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { requireAdminApi } from "@/lib/admin/guard";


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
  // One gate for every admin route, carrying the capability check AND the
  // cross-site check the console never had (§2.10.1.3, §2.10.1.6). Written once
  // so a route added later cannot ship a subtly different version of either.
  const guard = await requireAdminApi(req);
  if ("response" in guard) return guard.response;
  const { session } = guard;

  const body = (await req.json()) as {
    action?: string;
    roleKey?: string;
    capabilityKey?: string;
    name?: string;
    description?: string;
  };

  const supabase = supabaseService();
  const actor = session.identity.employee;
  const actorIdentifier = actor?.id ?? session.email ?? "unknown-admin";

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

      // Delete-or-insert and its audit row as one transaction (0076).
      const { error } = await supabase.rpc("admin_audited_toggle", {
        p_table: "role_capabilities",
        p_col_a: "role_key", p_val_a: roleKey,
        p_col_b: "capability_key", p_val_b: capabilityKey,
        p_actor_type: "employee", p_actor_id: actorIdentifier,
        p_entity_table: "role_capabilities", p_entity_id: roleKey,
      });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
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
      // Demote-then-promote and the audit row, atomic (0076,
      // admin_roles_set_default). Only one role may be the default (partial
      // unique index, migration 0029), and the order is load-bearing —
      // learned by writing migration 0033 the wrong way round first.
      const { error } = await supabase.rpc("admin_roles_set_default", {
        p_role_key: roleKey, p_actor_type: "employee", p_actor_id: actorIdentifier,
      });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json({ ok: true });
    }

    case "create_role": {
      const name = (body.name ?? "").trim();
      // Derive the key from the name rather than asking for both. One field
      // is one thing to get wrong, and nobody outside this file ever needs to
      // see the key.
      const key = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
      if (!name || !key) return NextResponse.json({ error: "A name is required" }, { status: 400 });

      // The role and its audit row, atomic (0076, admin_roles_create).
      //
      // 0109: this used to ALSO insert a role_assistants row for mira, and the
      // reasoning was sound while that table gated nothing — a role reaching no
      // assistant could hold every capability and still do nothing, which is a
      // confusing way to start. 0108 made it enforcement, and an auto-grant on a
      // control that gates means every role silently reaches whatever the create
      // function hardcoded. A new role now reaches no agent, and the refusal
      // names its own fix: grant it at /admin/assistants/[key].
      const { error } = await supabase.rpc("admin_roles_create", {
        p_key: key, p_name: name, p_description: body.description ?? null,
        p_actor_type: "employee", p_actor_id: actorIdentifier,
      });
      if (error) {
        if (error.code === "23505") {
          return NextResponse.json({ error: `A role called "${name}" already exists.` }, { status: 409 });
        }
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
      return NextResponse.json({ ok: true });
    }

    case "rename_role": {
      const { roleKey } = body;
      const name = (body.name ?? "").trim();
      if (!roleKey || !name) {
        return NextResponse.json({ error: "roleKey and a name are required" }, { status: 400 });
      }
      // The KEY is deliberately not changed. It is referenced by
      // employees.role_key and role_assistants, and renaming an identifier
      // people can edit is how you get orphaned rows — the display name is the
      // part anyone actually reads.
      const { data: before } = await supabase.from("roles").select("name").eq("key", roleKey).maybeSingle();
      const patch: Record<string, unknown> = { name };
      if (body.description !== undefined) patch.description = body.description;
      const { error } = await supabase.rpc("admin_audited_write", {
        p_action: "update", p_table: "roles", p_where: { key: roleKey }, p_set: patch,
        p_actor_type: "employee", p_actor_id: actorIdentifier,
        p_entity_table: "roles", p_entity_id: roleKey, p_audit_action: "update",
        p_before: before, p_after: { name },
      });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json({ ok: true });
    }

    case "delete_role": {
      const { roleKey } = body;
      if (!roleKey) return NextResponse.json({ error: "roleKey is required" }, { status: 400 });

      const { data: role } = await supabase
        .from("roles")
        .select("key, name, is_system, is_default")
        .eq("key", roleKey)
        .maybeSingle();
      if (!role) return NextResponse.json({ error: "No such role" }, { status: 404 });

      // Three refusals, each because the alternative is a silent lockout.
      if (role.is_system) {
        return NextResponse.json(
          { error: `"${role.name}" is a system role. Suspended and Super Admin are how banning and administering work — removing one would take a mechanism away, not just a label.` },
          { status: 400 }
        );
      }
      if (role.is_default) {
        return NextResponse.json(
          { error: `"${role.name}" is the default role. Make another role the default first, or every new joiner would arrive with no role and no access.` },
          { status: 400 }
        );
      }

      const { count } = await supabase
        .from("employees")
        .select("id", { count: "exact", head: true })
        .eq("role_key", roleKey);
      if (count && count > 0) {
        // Deleting would set role_key to NULL on all of them (ON DELETE SET
        // NULL) — no error, and every one of those people silently loses every
        // capability. Refusing and saying the number is far better than a
        // successful-looking delete that quietly locks out fourteen people.
        return NextResponse.json(
          { error: `${count} ${count === 1 ? "person is" : "people are"} on "${role.name}". Move them to another role first — deleting it would leave them with no capabilities at all.` },
          { status: 409 }
        );
      }

      const { error } = await supabase.rpc("admin_audited_write", {
        p_action: "delete", p_table: "roles", p_where: { key: roleKey }, p_set: {},
        p_actor_type: "employee", p_actor_id: actorIdentifier,
        p_entity_table: "roles", p_entity_id: roleKey, p_audit_action: "delete", p_before: role,
      });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json({ ok: true });
    }

    default:
      return NextResponse.json({ error: `Unknown action: ${body.action}` }, { status: 400 });
  }
}
