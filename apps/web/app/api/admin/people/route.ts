import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { getAdminSession } from "@/lib/admin/guard";
import { writeAuditLog } from "@/lib/audit";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/people — role and capability changes from the console.
 *
 * Every branch re-checks the caller's Administration capability. The layout
 * already hides the screen from anyone without it, but a hidden screen is not
 * an access control: this endpoint is reachable directly, and it is the thing
 * that actually decides who can see client financials.
 *
 * Every change is audited with the person who made it. A permission system
 * whose history is unknowable is one nobody can trust after the first
 * surprise.
 */
export async function POST(req: NextRequest) {
  const session = await getAdminSession();
  if (!session.isAdmin) {
    return NextResponse.json({ error: "Administration capability required" }, { status: 403 });
  }

  const body = (await req.json()) as {
    action?: string;
    employeeId?: string;
    /** set_role_bulk only — a list instead of a single id. */
    employeeIds?: string[];
    roleKey?: string;
    capabilityKey?: string;
    email?: string;
    fullName?: string;
    larkOpenId?: string;
    reason?: string;
  };

  const { action, employeeId } = body;
  const supabase = supabaseService();
  const actor = session.identity.employee;

  // Adding someone is the one action with no employeeId yet.
  //
  // It exists because the Lark directory sync is blocked on an org-level
  // permission that is not ours to grant, and waiting on that would mean
  // waiting to switch on access control at all. Twenty people typed once is
  // a smaller cost than an indefinite hold — and this stays useful afterwards
  // for contractors and anyone who is not in Lark.
  if (action === "add_person") {
    const fullName = (body.fullName ?? "").trim();
    const email = (body.email ?? "").trim().toLowerCase();
    const larkOpenId = (body.larkOpenId ?? "").trim() || null;
    if (!fullName) return NextResponse.json({ error: "A name is required" }, { status: 400 });
    if (email && !email.includes("@")) {
      return NextResponse.json({ error: "That doesn't look like an email address" }, { status: 400 });
    }

    const { data: created, error } = await supabase
      .from("employees")
      .insert({
        full_name: fullName,
        email: email || null,
        lark_open_id: larkOpenId,
        role_key: body.roleKey || null,
        active: true,
      })
      .select()
      .single();

    if (error) {
      if (error.code === "23505") {
        return NextResponse.json(
          { error: "Someone with that email or Lark id is already on the list." },
          { status: 409 }
        );
      }
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    await writeAuditLog({
      actorType: "employee",
      actorId: actor?.id ?? session.email ?? "unknown-admin",
      entityTable: "employees",
      entityId: created.id,
      action: "create",
      after: { full_name: fullName, email, role_key: body.roleKey ?? null },
    });
    return NextResponse.json({ ok: true, id: created.id });
  }

  // ---- Bulk role assignment ------------------------------------------------
  //
  // Sits above the single-person guard because it takes a LIST, not an
  // employeeId. It exists because the directory went from 1 person to 126 in
  // one afternoon and 113 of them landed on the default role — reviewing that
  // one dropdown at a time is how a review does not happen.
  //
  // Deliberately narrow: it sets a role and nothing else. Per-person grants and
  // denies are untouched, because those are individual decisions somebody made
  // for a reason, and a bulk sweep is exactly the moment they would be lost
  // without anyone noticing.
  if (action === "set_role_bulk") {
    const ids = Array.isArray(body.employeeIds) ? body.employeeIds.filter(Boolean) : [];
    const roleKey = body.roleKey || null;
    if (!ids.length) return NextResponse.json({ error: "employeeIds is required" }, { status: 400 });
    if (ids.length > 500) {
      return NextResponse.json({ error: "Too many people in one go — filter first." }, { status: 400 });
    }

    // Super admins are excluded here as well as in the UI. The guard trigger in
    // 0029 would refuse to strip the last one anyway, but that would fail the
    // whole batch on one row; skipping them lets the other 125 succeed.
    const { data: targets } = await supabase
      .from("employees")
      .select("id, full_name, role_key, is_super_admin")
      .in("id", ids);

    const changeable = (targets ?? []).filter((t) => !t.is_super_admin);
    if (!changeable.length) {
      return NextResponse.json({ error: "Nothing to change — all of those are super admins." }, { status: 400 });
    }

    const { error } = await supabase
      .from("employees")
      .update({ role_key: roleKey, updated_at: new Date().toISOString() })
      .in("id", changeable.map((t) => t.id));
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });

    // One audit row per person, not one for the batch. "Who changed Poonam's
    // role and when" has to stay answerable, and a single row saying "125
    // people" does not answer it.
    for (const t of changeable) {
      await writeAuditLog({
        actorType: "employee",
        actorId: actor?.id ?? session.email ?? "unknown-admin",
        entityTable: "employees",
        entityId: t.id,
        action: "update",
        before: { role_key: t.role_key },
        after: { role_key: roleKey, via: "bulk" },
      });
    }

    const skipped = (targets ?? []).length - changeable.length;
    return NextResponse.json({ ok: true, changed: changeable.length, skipped });
  }

  if (!action || !employeeId) {
    return NextResponse.json({ error: "action and employeeId are required" }, { status: 400 });
  }

  const { data: target } = await supabase
    .from("employees")
    .select("id, full_name, role_key, is_super_admin")
    .eq("id", employeeId)
    .maybeSingle();
  if (!target) return NextResponse.json({ error: "No such person" }, { status: 404 });

  // A super admin's capabilities are not adjustable, in either direction.
  // employee_capabilities() ignores denies for them anyway; refusing here as
  // well means the console never shows a control that would silently do
  // nothing, which is worse than not offering it.
  if (target.is_super_admin && !["set_role", "add_email", "remove_email"].includes(action)) {
    return NextResponse.json(
      { error: "A super admin always holds every capability — that is what keeps the console reachable." },
      { status: 400 }
    );
  }

  switch (action) {
    case "set_role": {
      const roleKey = body.roleKey || null;
      const { error } = await supabase
        .from("employees")
        .update({ role_key: roleKey, updated_at: new Date().toISOString() })
        .eq("id", employeeId);
      // The database refuses to strip the last super admin (trigger in 0029),
      // so this surfaces that message rather than inventing its own.
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });

      await writeAuditLog({
        actorType: "employee",
        actorId: actor?.id ?? session.email ?? "unknown-admin",
        entityTable: "employees",
        entityId: employeeId,
        action: "update",
        before: { role_key: target.role_key },
        after: { role_key: roleKey },
      });
      return NextResponse.json({ ok: true });
    }

    case "grant":
    case "deny": {
      const capabilityKey = body.capabilityKey;
      if (!capabilityKey) {
        return NextResponse.json({ error: "capabilityKey is required" }, { status: 400 });
      }
      // Delete-then-insert rather than upsert: the uniqueness rule is an
      // EXPRESSION index (coalesce over a nullable channel_key, migration
      // 0029) and PostgREST's onConflict can only name plain columns. Two
      // statements are honest here; a conflict target that silently does not
      // match would insert duplicates instead of replacing.
      await supabase
        .from("employee_adjustments")
        .delete()
        .eq("employee_id", employeeId)
        .eq("capability_key", capabilityKey)
        .is("channel_key", null);

      const { error } = await supabase.from("employee_adjustments").insert({
        employee_id: employeeId,
        capability_key: capabilityKey,
        effect: action,
        channel_key: null,
        reason: body.reason ?? null,
        created_by: actor?.id ?? null,
      });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });

      await writeAuditLog({
        actorType: "employee",
        actorId: actor?.id ?? session.email ?? "unknown-admin",
        entityTable: "employee_adjustments",
        entityId: employeeId,
        action: "create",
        after: { capability_key: capabilityKey, effect: action },
      });
      return NextResponse.json({ ok: true });
    }

    case "clear_adjustment": {
      const capabilityKey = body.capabilityKey;
      if (!capabilityKey) {
        return NextResponse.json({ error: "capabilityKey is required" }, { status: 400 });
      }
      const { error } = await supabase
        .from("employee_adjustments")
        .delete()
        .eq("employee_id", employeeId)
        .eq("capability_key", capabilityKey);
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });

      await writeAuditLog({
        actorType: "employee",
        actorId: actor?.id ?? session.email ?? "unknown-admin",
        entityTable: "employee_adjustments",
        entityId: employeeId,
        action: "delete",
        before: { capability_key: capabilityKey },
      });
      return NextResponse.json({ ok: true });
    }

    case "add_email": {
      const email = (body.email ?? "").trim().toLowerCase();
      // Deliberately loose validation. A stricter regex rejects addresses
      // that genuinely exist, and the cost of a typo here is one row someone
      // deletes — not a security hole, since an unknown address resolves to
      // nobody anyway.
      if (!email.includes("@")) {
        return NextResponse.json({ error: "That doesn't look like an email address" }, { status: 400 });
      }
      const { error } = await supabase
        .from("employee_emails")
        .insert({ employee_id: employeeId, email, source: "manual" });
      if (error) {
        // 23505 = the address already belongs to someone. Say WHOSE, because
        // "already exists" sends the admin looking in the wrong place.
        if (error.code === "23505") {
          const { data: owner } = await supabase
            .from("employee_emails")
            .select("employees(full_name)")
            .ilike("email", email)
            .maybeSingle();
          const name = (owner as { employees?: { full_name?: string } } | null)?.employees?.full_name;
          return NextResponse.json(
            { error: name ? `${email} is already on ${name}'s record.` : `${email} is already in use.` },
            { status: 409 }
          );
        }
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
      await writeAuditLog({
        actorType: "employee",
        actorId: actor?.id ?? session.email ?? "unknown-admin",
        entityTable: "employee_emails",
        entityId: employeeId,
        action: "create",
        after: { email },
      });
      return NextResponse.json({ ok: true });
    }

    case "remove_email": {
      const email = (body.email ?? "").trim().toLowerCase();
      const { data: rows } = await supabase
        .from("employee_emails")
        .select("id, is_primary")
        .eq("employee_id", employeeId);
      // Removing the last address would leave someone unreachable on
      // MIRA-Web with no way back except SQL.
      if ((rows ?? []).length <= 1) {
        return NextResponse.json(
          { error: "That's their only address — removing it would lock them out of MIRA-Web." },
          { status: 400 }
        );
      }
      const { error } = await supabase
        .from("employee_emails")
        .delete()
        .eq("employee_id", employeeId)
        .ilike("email", email);
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      await writeAuditLog({
        actorType: "employee",
        actorId: actor?.id ?? session.email ?? "unknown-admin",
        entityTable: "employee_emails",
        entityId: employeeId,
        action: "delete",
        before: { email },
      });
      return NextResponse.json({ ok: true });
    }

    default:
      return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
  }
}
