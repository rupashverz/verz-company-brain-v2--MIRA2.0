import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { requireAdminApi, actorId } from "@/lib/admin/guard";
import { writeAuditLog } from "@/lib/audit";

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

  const { error } = await supabase
    .from("ai_conversations")
    .update({
      triaged_at: undo ? null : new Date().toISOString(),
      triaged_by: undo ? null : session.identity.employee?.id ?? null,
      triage_note: undo ? null : note,
    })
    .eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });

  await writeAuditLog({
    actorType: "employee",
    actorId: actorId(session),
    entityTable: "ai_conversations",
    entityId: id,
    action: "update",
    before: { triaged_at: existing.triaged_at, triage_note: existing.triage_note },
    after: undo ? { triaged: false } : { triaged: true, note },
  });

  return NextResponse.json({ ok: true });
}
