import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { requireAdminApi, actorId } from "@/lib/admin/guard";
import { fillTemplate } from "@/lib/templates";
import { sendMessage } from "@/lib/integrations/lark";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/templates — save a template, or send yourself a test.
 *
 * THE TEST SEND GOES TO YOU AND ONLY YOU. It is addressed to the Lark open_id
 * on the signed-in person's own employee record, never to an id in the request
 * body. An endpoint that takes a recipient is an endpoint that can be asked to
 * message all 126 people with text the caller supplies, which is a broadcast
 * tool wearing a preview button's clothes.
 */
export async function POST(req: NextRequest) {
  const guard = await requireAdminApi(req);
  if ("response" in guard) return guard.response;
  const { session } = guard;

  const body = (await req.json()) as {
    action?: string;
    key?: string;
    subject?: string | null;
    body?: string;
    enabled?: boolean;
    sample?: Record<string, string>;
  };
  const key = (body.key ?? "").trim();
  if (!key) return NextResponse.json({ error: "key is required" }, { status: 400 });

  const supabase = supabaseService();
  const { data: existing, error: readError } = await supabase
    .from("message_templates")
    .select("key, name, channel, subject, body, variables, enabled")
    .eq("key", key)
    .maybeSingle();
  if (readError) return NextResponse.json({ error: readError.message }, { status: 400 });
  if (!existing) return NextResponse.json({ error: `No such template: ${key}` }, { status: 404 });

  // ---- Save ---------------------------------------------------------------
  if (body.action === "save") {
    const nextBody = (body.body ?? "").trim();
    if (!nextBody) return NextResponse.json({ error: "The body cannot be empty" }, { status: 400 });

    // A name the template does not declare is almost always a typo, and it
    // would ship as a literal `{{clinet}}` in a message to a person. Refused
    // rather than warned about, because the warning would be on a screen the
    // sender is no longer looking at.
    const used = [...nextBody.matchAll(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi)].map((m) => m[1].toLowerCase());
    const declared = new Set(((existing.variables ?? []) as string[]).map((v) => v.toLowerCase()));
    const unknown = [...new Set(used.filter((u) => !declared.has(u)))];
    if (unknown.length) {
      return NextResponse.json(
        {
          error: `This template does not have ${unknown.map((u) => `{{${u}}}`).join(", ")}. Available: ${[...declared].map((d) => `{{${d}}}`).join(", ")}`,
        },
        { status: 400 }
      );
    }

    // Write and audit as one transaction (0076): the only copy of the
    // previous wording lives in the audit row, so this is the one save path
    // in the console where a lost audit entry would also be a lost version.
    const { error } = await supabase.rpc("admin_audited_write", {
      p_action: "update",
      p_table: "message_templates",
      p_where: { key },
      p_set: {
        body: nextBody,
        subject: body.subject ?? existing.subject,
        enabled: body.enabled ?? existing.enabled,
        updated_by: session.identity.employee?.id ?? null,
      },
      p_actor_type: "employee",
      p_actor_id: actorId(session),
      p_entity_table: "message_templates",
      p_entity_id: key,
      p_audit_action: "update",
      p_before: { body: existing.body, subject: existing.subject, enabled: existing.enabled },
      p_after: { body: nextBody, enabled: body.enabled ?? existing.enabled },
    });
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });

    return NextResponse.json({ ok: true });
  }

  // ---- Test send ----------------------------------------------------------
  if (body.action === "test") {
    // Looked up rather than read off the session: BrainIdentity carries the
    // employee's id, name, email and role, deliberately narrow, and widening
    // it so one route can avoid a query would put a Lark id into every
    // access-control decision in the system.
    const { data: me } = await supabase
      .from("employees")
      .select("lark_open_id")
      .eq("id", session.identity.employee?.id ?? "")
      .maybeSingle();
    const openId = me?.lark_open_id;
    if (!openId) {
      return NextResponse.json(
        {
          error:
            "Your record has no Lark open_id, so there is nowhere to send a test. It arrives by itself the first time you message MIRA.",
        },
        { status: 400 }
      );
    }
    if (existing.channel !== "lark") {
      return NextResponse.json(
        {
          error:
            "This is an email template, and nothing in this system can send an email yet — no provider, no verified sender domain, no key. Preview works; sending does not.",
        },
        { status: 400 }
      );
    }

    const { filled } = fillTemplate(body.body ?? existing.body, body.sample ?? {});
    try {
      await sendMessage(openId, `**[test]** ${filled}`, "open_id");
    } catch (e) {
      return NextResponse.json(
        { error: e instanceof Error ? e.message : String(e) },
        { status: 502 }
      );
    }
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: `Unknown action: ${body.action}` }, { status: 400 });
}
