import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { requireAdminApi, actorId } from "@/lib/admin/guard";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/feedback — record that somebody dealt with a bad answer.
 *
 * THE NOTE IS REQUIRED, unlike the rating note that produced the complaint.
 * The person complaining is doing us a favour and should be able to say
 * "wrong" and move on; the person closing it is making a claim about what was
 * done, and a claim with no content is indistinguishable from dismissing the
 * list because it had grown annoying.
 */
export async function POST(req: NextRequest) {
  const guard = await requireAdminApi(req);
  if ("response" in guard) return guard.response;
  const { session } = guard;

  const body = (await req.json()) as { id?: string; note?: string; undo?: boolean };
  const id = (body.id ?? "").trim();
  if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });

  const supabase = supabaseService();
  const { data: existing, error: readError } = await supabase
    .from("ai_conversations")
    .select("id, question, rating, triaged_at, triage_note")
    .eq("id", id)
    .maybeSingle();
  if (readError) return NextResponse.json({ error: readError.message }, { status: 400 });
  if (!existing) return NextResponse.json({ error: "No such question" }, { status: 404 });

  const undo = body.undo === true;
  const note = (body.note ?? "").trim();
  if (!undo && !note) {
    return NextResponse.json(
      {
        error:
          "Say what was done. “Handled” with no note cannot be told apart from dismissing the list because it got long.",
      },
      { status: 400 }
    );
  }

  // Write and audit as one transaction (0076) — a bare UPDATE followed by a
  // separate audit call used to mean a crash between them could mark a
  // thumbs-down handled with no record of who did it or what was done.
  const { error } = await supabase.rpc("admin_audited_write", {
    p_action: "update",
    p_table: "ai_conversations",
    p_where: { id },
    p_set: {
      triaged_at: undo ? null : new Date().toISOString(),
      triaged_by: undo ? null : session.identity.employee?.id ?? null,
      triage_note: undo ? null : note,
    },
    p_actor_type: "employee",
    p_actor_id: actorId(session),
    p_entity_table: "ai_conversations",
    p_entity_id: id,
    p_audit_action: "update",
    p_before: { triaged_at: existing.triaged_at, triage_note: existing.triage_note },
    p_after: undo ? { triaged: false } : { triaged: true, note },
  });
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });

  return NextResponse.json({ ok: true });
}
