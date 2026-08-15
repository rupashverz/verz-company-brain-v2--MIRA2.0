import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { getAdminSession } from "@/lib/admin/guard";
import { recordFeedback } from "@/lib/brain/feedback";

export const dynamic = "force-dynamic";

/**
 * POST /api/brain/feedback — was that answer any good?
 *
 * The web half of the signal; the Lark half lives in the Lark webhook, which
 * reads a bare "wrong" or "thanks" as a rating on the previous answer.
 *
 * The route sits behind the same middleware as the rest of /api/brain, so the
 * caller is already a signed-in Verz address. `getAdminSession()` is used for
 * the identity only — the `isAdmin` flag it also returns is deliberately NOT
 * checked here. Rating an answer is something every user should be able to do;
 * restricting it to administrators would leave the quality signal coming
 * entirely from the one person least likely to be surprised by a bad answer.
 */
export async function POST(req: NextRequest) {
  const body = (await req.json()) as {
    conversationId?: string;
    rating?: number;
    note?: string | null;
  };

  if (!body.conversationId) {
    return NextResponse.json({ error: "conversationId is required" }, { status: 400 });
  }
  if (body.rating !== 1 && body.rating !== -1) {
    return NextResponse.json({ error: "rating must be 1 or -1" }, { status: 400 });
  }

  const session = await getAdminSession();
  if (!session.email) {
    return NextResponse.json({ error: "Sign in to rate an answer" }, { status: 401 });
  }

  const supabase = supabaseService();

  // Only the person who asked may rate it.
  //
  // Not a privacy control — the answer is already on their screen. It stops one
  // rating from being overwritten by somebody who did not ask and cannot know
  // whether it was right, and it keeps "41 answers rated" meaning 41 distinct
  // judgements rather than one enthusiastic tester.
  const { data: conversation } = await supabase
    .from("ai_conversations")
    .select("id, requested_by_employee_id")
    .eq("id", body.conversationId)
    .maybeSingle();

  if (!conversation) {
    return NextResponse.json({ error: "No such conversation" }, { status: 404 });
  }

  const employeeId = session.identity.employee?.id ?? null;
  if (conversation.requested_by_employee_id && conversation.requested_by_employee_id !== employeeId) {
    return NextResponse.json({ error: "Only the person who asked can rate this answer" }, { status: 403 });
  }

  const ok = await recordFeedback(supabase, {
    conversationId: conversation.id,
    employeeId,
    rating: body.rating,
    note: body.note ?? null,
  });

  // recordFeedback never throws — it swallows the error and returns false — so
  // a failure here is reported rather than being mistaken for success.
  return ok
    ? NextResponse.json({ ok: true })
    : NextResponse.json({ error: "Could not record the rating" }, { status: 500 });
}
