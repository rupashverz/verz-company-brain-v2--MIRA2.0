import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { getAdminSession } from "@/lib/admin/guard";
import { writeAuditLog } from "@/lib/audit";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/assistants — per-assistant administration.
 *
 * Currently the group registry. Kept as one route keyed by `action` rather than
 * a route per noun, matching /api/admin/people and /api/admin/roles: the guard,
 * the audit call and the error shape are the parts worth not rewriting, and
 * they are identical whatever the action is.
 *
 * Every branch writes an audit row. Who let MIRA into which client-facing
 * conversation is exactly the question somebody asks months later, and
 * `decided_by` on the row only answers it for the current state — not for the
 * approval that was granted and then revoked.
 */
export async function POST(req: NextRequest) {
  const session = await getAdminSession();
  if (!session.isAdmin) {
    return NextResponse.json({ error: "Administration capability required" }, { status: 403 });
  }

  const body = (await req.json()) as {
    action?: string;
    assistantKey?: string;
    chatId?: string;
  };

  const { action, assistantKey, chatId } = body;
  if (!assistantKey || !chatId) {
    return NextResponse.json({ error: "assistantKey and chatId are required" }, { status: 400 });
  }

  const supabase = supabaseService();
  const actorId = session.identity.employee?.id ?? session.email ?? "unknown-admin";

  const { data: before } = await supabase
    .from("assistant_chats")
    .select("status, name, note")
    .eq("assistant_key", assistantKey)
    .eq("chat_id", chatId)
    .maybeSingle();

  const audit = (act: "update" | "delete", after?: unknown) =>
    writeAuditLog({
      actorType: "employee",
      actorId,
      entityTable: "assistant_chats",
      entityId: `${assistantKey}:${chatId}`,
      action: act,
      before,
      after,
    });

  switch (action) {
    case "approve_chat":
    case "block_chat": {
      const status = action === "approve_chat" ? "approved" : "blocked";
      const { error } = await supabase
        .from("assistant_chats")
        .update({
          status,
          decided_by: session.identity.employee?.id ?? null,
          decided_at: new Date().toISOString(),
          // Clear the refusal note — it describes a decision that has now been
          // overruled, and leaving it would make the row contradict itself.
          note: status === "approved" ? null : before?.note ?? null,
        })
        .eq("assistant_key", assistantKey)
        .eq("chat_id", chatId);

      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      await audit("update", { status });
      return NextResponse.json({ ok: true });
    }

    case "forget_chat": {
      // Deleting is not the same as blocking, and both are useful: blocked
      // keeps the record of a refused group, forgotten drops a chat that no
      // longer exists. Either way the answering path refuses it, because it
      // requires status = 'approved' rather than the absence of a block.
      const { error } = await supabase
        .from("assistant_chats")
        .delete()
        .eq("assistant_key", assistantKey)
        .eq("chat_id", chatId);

      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      await audit("delete");
      return NextResponse.json({ ok: true });
    }

    default:
      return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
  }
}
