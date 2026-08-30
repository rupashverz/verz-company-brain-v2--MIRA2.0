import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { requireAdminApi } from "@/lib/admin/guard";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/escalation-routes — who MIRA names when she cannot answer.
 *
 * ROADMAP 2.10.4.5. Migration 0054 put Rupash's real routing into a table
 * rather than a prompt constant, and said why: *"people change roles, and a
 * hardcoded name means a deploy to fix a misdirected escalation."* It has
 * needed a deploy ever since, because nothing could write it. **A table only an
 * engineer can edit is a hardcoded name with extra steps.**
 *
 * ── EVERY WRITE GOES THROUGH `admin_audited_write` ─────────────────────────
 *
 * No direct `.update()` anywhere in this file. 0076 made the change and its
 * audit row commit in one transaction for every mutating admin action, and
 * 0180 added `escalation_routes` to the two allowlists that function checks.
 * A column not on them is refused by the database, so this route cannot
 * quietly widen what an admin may write by adding a field to a payload.
 *
 * ── THE ONE RULE THAT IS THIS ROUTE'S OWN ──────────────────────────────────
 *
 * **A topic may not be left with nobody on it.** Deactivating or deleting the
 * last active route for a topic is refused with the reason, because the
 * failure it produces is silent and delayed: MIRA carries on answering, and
 * the first person to hit that topic is told nothing useful at exactly the
 * moment they needed a name. That is the `guard_last_super_admin` shape —
 * refuse the edit that empties the set, rather than discover it later.
 */
export async function POST(req: NextRequest) {
  const guard = await requireAdminApi(req);
  if ("response" in guard) return guard.response;
  const { session } = guard;

  const body = (await req.json()) as {
    action?: string;
    id?: string;
    assistantKey?: string;
    topic?: string;
    employeeId?: string;
    priority?: number;
    note?: string | null;
    active?: boolean;
  };

  const supabase = supabaseService();
  const actor = session.identity.employee;
  const actorIdentifier = actor?.id ?? session.email ?? "unknown-admin";

  const audited = (
    action: "insert" | "update" | "delete",
    where: Record<string, unknown>,
    set: Record<string, unknown>,
    entityId: string,
    before: unknown,
    after: unknown
  ) =>
    supabase.rpc("admin_audited_write", {
      p_action: action,
      p_table: "escalation_routes",
      p_where: where,
      p_set: set,
      p_actor_type: "employee",
      p_actor_id: actorIdentifier,
      p_entity_table: "escalation_routes",
      p_entity_id: entityId,
      p_audit_action: action === "insert" ? "create" : action,
      p_before: before ?? null,
      p_after: after ?? null,
    });

  /**
   * Would this leave `topic` with nobody active on it?
   *
   * Counts the OTHER active routes, so it answers "after this edit" rather
   * than "right now" — asking the second question is how a last-one check
   * passes and then empties the set anyway.
   */
  async function wouldOrphanTopic(routeId: string): Promise<string | null> {
    const { data: route, error } = await supabase
      .from("escalation_routes")
      .select("assistant_key, topic, active")
      .eq("id", routeId)
      .maybeSingle();
    if (error || !route) return null;
    if (!route.active) return null; // already inactive: removing it empties nothing

    const { count, error: countError } = await supabase
      .from("escalation_routes")
      .select("id", { count: "exact", head: true })
      .eq("assistant_key", route.assistant_key)
      .eq("topic", route.topic)
      .eq("active", true)
      .neq("id", routeId);
    // FAILING CLOSED. If the count cannot be read, refuse rather than allow —
    // an unreadable check is not a passed one, which is the polarity the whole
    // access layer uses.
    if (countError) return `Could not verify whether "${route.topic}" would be left with nobody: ${countError.message}`;
    if ((count ?? 0) > 0) return null;
    return `"${route.topic}" would be left with nobody to escalate to. Add someone else to it first — MIRA would still answer, and the first person who needed a name would get none.`;
  }

  switch (body.action) {
    case "create": {
      const { assistantKey, topic, employeeId } = body;
      if (!assistantKey || !topic || !employeeId) {
        return NextResponse.json(
          { error: "assistantKey, topic and employeeId are required" },
          { status: 400 }
        );
      }
      const set = {
        assistant_key: assistantKey,
        topic: topic.trim(),
        employee_id: employeeId,
        priority: Number.isFinite(body.priority) ? Number(body.priority) : 100,
        note: body.note ?? null,
        active: true,
      };
      // `p_entity_id` is the topic rather than a row id: the row does not exist
      // yet, and "somebody was added to renewals" is what an audit reader is
      // looking for. Same call `admin_roles_create` makes for the same reason.
      const { error } = await audited("insert", {}, set, `${assistantKey}:${topic}`, null, set);
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json({ ok: true });
    }

    case "update": {
      const { id } = body;
      if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });

      const { data: before } = await supabase
        .from("escalation_routes")
        .select("assistant_key, topic, employee_id, priority, note, active")
        .eq("id", id)
        .maybeSingle();
      if (!before) return NextResponse.json({ error: "That route no longer exists." }, { status: 404 });

      const patch: Record<string, unknown> = {};
      if (body.employeeId !== undefined) patch.employee_id = body.employeeId;
      if (body.priority !== undefined && Number.isFinite(body.priority)) patch.priority = Number(body.priority);
      if (body.note !== undefined) patch.note = body.note;
      if (body.active !== undefined) patch.active = body.active;
      if (!Object.keys(patch).length) {
        return NextResponse.json({ error: "Nothing to change." }, { status: 400 });
      }

      // Only when this edit is what turns it off. Changing a note on an
      // already-active route cannot empty a topic.
      if (patch.active === false) {
        const orphan = await wouldOrphanTopic(id);
        if (orphan) return NextResponse.json({ error: orphan }, { status: 409 });
      }

      const { error } = await audited("update", { id }, patch, id, before, patch);
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json({ ok: true });
    }

    case "delete": {
      const { id } = body;
      if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });

      const { data: before } = await supabase
        .from("escalation_routes")
        .select("assistant_key, topic, employee_id, priority, note, active")
        .eq("id", id)
        .maybeSingle();
      if (!before) return NextResponse.json({ error: "That route no longer exists." }, { status: 404 });

      const orphan = await wouldOrphanTopic(id);
      if (orphan) return NextResponse.json({ error: orphan }, { status: 409 });

      const { error } = await audited("delete", { id }, {}, id, before, null);
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json({ ok: true });
    }

    default:
      return NextResponse.json({ error: `Unknown action: ${body.action}` }, { status: 400 });
  }
}
