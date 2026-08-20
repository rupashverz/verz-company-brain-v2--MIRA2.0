import { NextRequest, NextResponse } from "next/server";
import { ASSISTANT_NAME } from "@/lib/assistant-name";
import { supabaseService } from "@/lib/supabase";
import { requireAdminApi } from "@/lib/admin/guard";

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
  // One gate for every admin route, carrying the capability check AND the
  // cross-site check the console never had (§2.10.1.3, §2.10.1.6). Written once
  // so a route added later cannot ship a subtly different version of either.
  const guard = await requireAdminApi(req);
  if ("response" in guard) return guard.response;
  const { session } = guard;

  const body = (await req.json()) as {
    action?: string;
    employeeId?: string;
    /** set_role_bulk only — a list instead of a single id. */
    employeeIds?: string[];
    roleKey?: string;
    capabilityKey?: string;
    /** set_active: true to activate, false to deactivate. */
    active?: boolean;
    /** Why, in the admin own words — answers "why is this person off" later. */
    note?: string;
    email?: string;
    fullName?: string;
    larkOpenId?: string;
    reason?: string;
  };

  const { action, employeeId } = body;
  const supabase = supabaseService();
  const actor = session.identity.employee;
  const actorIdentifier = actor?.id ?? session.email ?? "unknown-admin";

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

    const { data: rpcResult, error } = await supabase.rpc("admin_audited_write", {
      p_action: "insert",
      p_table: "employees",
      p_where: {},
      p_set: {
        full_name: fullName,
        email: email || null,
        lark_open_id: larkOpenId,
        role_key: body.roleKey || null,
        active: true,
      },
      p_actor_type: "employee",
      p_actor_id: actorIdentifier,
      p_entity_table: "employees",
      // Not known until the insert returns — the audit row records the
      // real id via the same function's own after-the-fact entity_id below.
      p_entity_id: "pending",
      p_audit_action: "create",
      p_after: { full_name: fullName, email, role_key: body.roleKey ?? null },
    });

    if (error) {
      if (error.code === "23505") {
        return NextResponse.json(
          { error: "Someone with that email or Lark id is already on the list." },
          { status: 409 }
        );
      }
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    const createdId = (rpcResult?.row as { id?: string } | undefined)?.id;
    return NextResponse.json({ ok: true, id: createdId });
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

    // One UPDATE across the batch, one audit row per person, one transaction
    // (0079) — the crash-between-UPDATE-and-audit-loop window this used to
    // carry had the largest blast radius in this file: up to 500 people's
    // role changes losing their audit trail in one failure.
    const before = Object.fromEntries(changeable.map((t) => [t.id, { role_key: t.role_key }]));
    const { error } = await supabase.rpc("admin_people_set_role_bulk", {
      p_ids: changeable.map((t) => t.id),
      p_role_key: roleKey,
      p_before: before,
      p_actor_type: "employee",
      p_actor_id: actorIdentifier,
    });
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });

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
  //
  // `set_role` was on this allowed list and should not have been. Rupash,
  // 2026-08-16: "No one should be allowed to change the super admin." The
  // 0029 trigger only refused to remove the LAST one, so with two super admins
  // either could quietly move the other onto a lesser role. Now refused here
  // AND by a database trigger (0055), because a rule living only in a route
  // handler holds until somebody writes a second way in — the same shape as the
  // service-token exemption that made whitelist mode enforce nothing.
  if (target.is_super_admin && !["add_email", "remove_email"].includes(action)) {
    return NextResponse.json(
      {
        error:
          action === "set_role"
            ? "A super admin's role cannot be changed. Remove the super-admin flag first, deliberately, if that is really what you mean."
            : "A super admin always holds every capability — that is what keeps the console reachable.",
      },
      { status: 400 }
    );
  }

  switch (action) {
    case "set_role": {
      const roleKey = body.roleKey || null;
      const { error } = await supabase.rpc("admin_audited_write", {
        p_action: "update",
        p_table: "employees",
        p_where: { id: employeeId },
        p_set: { role_key: roleKey, updated_at: new Date().toISOString() },
        p_actor_type: "employee",
        p_actor_id: actorIdentifier,
        p_entity_table: "employees",
        p_entity_id: employeeId,
        p_audit_action: "update",
        p_before: { role_key: target.role_key },
        p_after: { role_key: roleKey },
      });
      // The database refuses to strip the last super admin (trigger in 0029),
      // so this surfaces that message rather than inventing its own.
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json({ ok: true });
    }

    // Activate / deactivate by hand — Rupash: "user page should have add/edit
    // active and inactive functions so that admin can take actions."
    //
    // Sets `active_locked` (0055) so the nightly Lark sync leaves this person
    // alone from now on. Without that, an admin deactivating somebody at 10am
    // would find them switched back on at 2am with nothing in the interface
    // admitting it happened — worse than not offering the button.
    case "set_active": {
      const active = Boolean(body.active);
      const { error } = await supabase.rpc("admin_audited_write", {
        p_action: "update",
        p_table: "employees",
        p_where: { id: employeeId },
        p_set: {
          active,
          active_locked: true,
          active_changed_by: actor?.id ?? null,
          active_changed_at: new Date().toISOString(),
          active_note: (body.note ?? "").trim() || null,
          updated_at: new Date().toISOString(),
        },
        p_actor_type: "employee",
        p_actor_id: actorIdentifier,
        p_entity_table: "employees",
        p_entity_id: employeeId,
        p_audit_action: "update",
        p_before: { active: !active },
        p_after: { active, active_locked: true, note: body.note ?? null },
      });
      // The 0029 trigger refuses to deactivate the last super admin; surface
      // its message rather than inventing one.
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json({ ok: true });
    }

    // Hand the person back to the sync. The counterpart to set_active, and the
    // reason the lock is a column rather than a one-way flag: "I switched this
    // person off by mistake" needs an undo that restores the previous
    // behaviour, not just the previous value.
    case "unlock_active": {
      const { error } = await supabase.rpc("admin_audited_write", {
        p_action: "update",
        p_table: "employees",
        p_where: { id: employeeId },
        p_set: { active_locked: false, active_note: null, updated_at: new Date().toISOString() },
        p_actor_type: "employee",
        p_actor_id: actorIdentifier,
        p_entity_table: "employees",
        p_entity_id: employeeId,
        p_audit_action: "update",
        p_before: { active_locked: true },
        p_after: { active_locked: false },
      });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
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
      // 0029) and PostgREST's onConflict can only name plain columns. Both
      // statements are unconditional, unlike a toggle, and now run as one
      // transaction with the audit write (0079) rather than two round trips.
      const { error } = await supabase.rpc("admin_people_set_adjustment", {
        p_employee_id: employeeId,
        p_capability_key: capabilityKey,
        p_effect: action,
        p_reason: body.reason ?? null,
        p_created_by: actor?.id ?? null,
        p_actor_type: "employee",
        p_actor_id: actorIdentifier,
      });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json({ ok: true });
    }

    case "clear_adjustment": {
      const capabilityKey = body.capabilityKey;
      if (!capabilityKey) {
        return NextResponse.json({ error: "capabilityKey is required" }, { status: 400 });
      }
      const { error } = await supabase.rpc("admin_audited_write", {
        p_action: "delete",
        p_table: "employee_adjustments",
        p_where: { employee_id: employeeId, capability_key: capabilityKey },
        p_set: {},
        p_actor_type: "employee",
        p_actor_id: actorIdentifier,
        p_entity_table: "employee_adjustments",
        p_entity_id: employeeId,
        p_audit_action: "delete",
        p_before: { capability_key: capabilityKey },
      });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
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
      const { error } = await supabase.rpc("admin_audited_write", {
        p_action: "insert",
        p_table: "employee_emails",
        p_where: {},
        p_set: { employee_id: employeeId, email, source: "manual" },
        p_actor_type: "employee",
        p_actor_id: actorIdentifier,
        p_entity_table: "employee_emails",
        p_entity_id: employeeId,
        p_audit_action: "create",
        p_after: { email },
      });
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
      return NextResponse.json({ ok: true });
    }

    case "remove_email": {
      const email = (body.email ?? "").trim().toLowerCase();
      const { data: rows } = await supabase
        .from("employee_emails")
        .select("id, email, is_primary")
        .eq("employee_id", employeeId);
      // Removing the last address would leave someone unreachable on
      // MIRA-Web with no way back except SQL.
      if ((rows ?? []).length <= 1) {
        return NextResponse.json(
          { error: `That's their only address — removing it would lock them out of ${ASSISTANT_NAME}-Web.` },
          { status: 400 }
        );
      }
      // Matched case-insensitively, same as the old .ilike() call — a stored
      // address can carry mixed case from a sync, and admin_audited_write's
      // WHERE is an exact match, so the real stored casing is what has to
      // travel into it.
      const match = (rows ?? []).find((r) => (r.email ?? "").toLowerCase() === email);
      if (!match) return NextResponse.json({ error: "That address is not on this person's record" }, { status: 404 });

      const { error } = await supabase.rpc("admin_audited_write", {
        p_action: "delete",
        p_table: "employee_emails",
        p_where: { employee_id: employeeId, email: match.email },
        p_set: {},
        p_actor_type: "employee",
        p_actor_id: actorIdentifier,
        p_entity_table: "employee_emails",
        p_entity_id: employeeId,
        p_audit_action: "delete",
        p_before: { email: match.email },
      });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json({ ok: true });
    }

    default:
      return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
  }
}
