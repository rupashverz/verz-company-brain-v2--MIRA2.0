import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { requireAdminApi } from "@/lib/admin/guard";
import { getChatMembers } from "@/lib/integrations/lark";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/chat-members?chatId=oc_… — roadmap 2.4.4.3.
 *
 * Who is in an approved group, resolved against the staff directory.
 *
 * ── APPROVING A GROUP IS NOT APPROVING THE PEOPLE IN IT ───────────────────
 *
 * The whitelist runs per ASKER, on every message. It has never run on the
 * READERS, and it structurally cannot: MIRA's answer goes into the chat, and
 * everyone in the chat sees it. So a group approval is a decision about an
 * audience nobody could enumerate — until this.
 *
 * The finding it exists to surface: a person the access layer would REFUSE can
 * still read every answer MIRA gives in a group they are in. That is not a bug
 * to fix in the answering path — the alternative is MIRA refusing to answer in
 * any group containing one unrecognised person, which would silence her
 * everywhere. It is a fact the person approving the group needs in front of
 * them, which is exactly what 2.4.4.3 asks for.
 *
 * ── FETCHED ON DEMAND, NOT ON PAGE LOAD ───────────────────────────────────
 *
 * Two round trips to Lark per group would sit in the render path of a screen
 * that already runs a dozen queries, and would make the assistant page fail
 * when Lark is slow. It is a button.
 *
 * ── IT DISTINGUISHES THREE KINDS OF STRANGER, BECAUSE THEY ARE DIFFERENT ──
 *
 *   matched      on the staff list and allowed to ask
 *   suspended    in the directory, deliberately outside the whitelist —
 *                the five outside-agency accounts CLAUDE.md's sync rule parks
 *                there. THE INTERESTING CASE: cannot ask, can read
 *   inactive     in the directory and marked not here
 *   unknown      no `employees` row at all — a guest, or somebody the
 *                directory sync has never seen
 *
 * Collapsing those into "not staff" would hide the one that matters. A bot is
 * reported separately again: MIRA is in every one of these chats by
 * definition, and counting her as an unknown reader would put a warning on
 * every group forever.
 */
export async function GET(req: NextRequest) {
  const guard = await requireAdminApi(req);
  if ("response" in guard) return guard.response;

  const chatId = req.nextUrl.searchParams.get("chatId");
  if (!chatId) return NextResponse.json({ error: "chatId is required" }, { status: 400 });

  const result = await getChatMembers(chatId);
  // NULL is "could not read", never an empty group. An unreachable Lark
  // rendering as "nobody is in this chat" would be a reassuring lie on the one
  // screen whose job is to say who is watching.
  if (!result) {
    return NextResponse.json(
      { error: "Could not read the members from Lark. The chat may have been deleted, or the bot removed from it." },
      { status: 502 }
    );
  }

  const supabase = supabaseService();
  const openIds = result.members.map((m) => m.openId).filter(Boolean);

  // Destructured and checked: PostgREST answers a bad column with an error and
  // a null `data`, which here would classify every member as "unknown" and put
  // a red warning on a perfectly ordinary group.
  const { data: staff, error } = openIds.length
    ? await supabase
        .from("employees")
        .select("lark_open_id, full_name, role_key, active")
        .in("lark_open_id", openIds)
    : { data: [], error: null };
  if (error) {
    return NextResponse.json({ error: `Could not read the staff directory: ${error.message}` }, { status: 500 });
  }

  const byOpenId = new Map((staff ?? []).map((s) => [s.lark_open_id, s]));

  const members = result.members.map((m) => {
    // MIRA HERSELF DOES NOT APPEAR HERE, and that was checked rather than
    // designed around. The first version of this comment worried that the bot
    // would classify as `unknown` and put a permanent warning on every group.
    // Measured against both approved chats: Lark reports member_total 7 and 8,
    // returns exactly 7 and 8 rows under `member_id_type=open_id`, and **zero**
    // fall outside the directory — so this endpoint lists users and not the
    // bots in the chat. No special case is needed, and inventing one would
    // have been code defending against something that does not happen.
    const row = byOpenId.get(m.openId);
    const status = !row
      ? "unknown"
      : row.role_key === "suspended"
        ? "suspended"
        : row.active === false
          ? "inactive"
          : "staff";
    return { openId: m.openId, name: row?.full_name ?? m.name ?? null, status };
  });

  const counts = members.reduce<Record<string, number>>((acc, m) => {
    acc[m.status] = (acc[m.status] ?? 0) + 1;
    return acc;
  }, {});

  return NextResponse.json({
    members,
    // Lark's own figure, kept separate from `members.length`: they differ the
    // moment paging is truncated, and the group is as big as Lark says it is.
    total: result.total,
    truncated: result.truncated,
    counts,
  });
}
