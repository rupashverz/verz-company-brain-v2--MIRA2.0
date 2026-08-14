import { NextRequest, NextResponse } from "next/server";

// See app/api/brain/client/[id]/route.ts — every route that calls out to
// Supabase or another API route must opt out of Next's default fetch
// caching, this one included once it stops being a stub.
export const dynamic = "force-dynamic";

/**
 * POST /api/integrations/lark/webhook
 *
 * Receives Lark bot events (e.g. an employee @-mentions the Maintenance AI
 * in a chat). Handles Lark's URL verification handshake, then forwards
 * genuine message events to /api/brain/ask and posts the answer back to
 * Lark via its message API.
 *
 * This is a Phase 4 endpoint (Section 6 of the roadmap) — safe to leave
 * unconfigured until the Lark app is registered; it degrades to a 503.
 */
export async function POST(req: NextRequest) {
  const body = await req.json();

  // Lark's one-time URL verification challenge.
  if (body.type === "url_verification") {
    if (body.token !== process.env.LARK_VERIFICATION_TOKEN) {
      return NextResponse.json({ error: "Invalid verification token" }, { status: 401 });
    }
    return NextResponse.json({ challenge: body.challenge });
  }

  if (!process.env.LARK_APP_ID || !process.env.LARK_APP_SECRET) {
    return NextResponse.json(
      { error: "Lark app is not configured yet (LARK_APP_ID / LARK_APP_SECRET missing)." },
      { status: 503 }
    );
  }

  const event = body.event;
  if (!event || event.message?.message_type !== "text") {
    // Ignore anything that isn't a plain text message for now (reactions,
    // file shares, etc.) — ack with 200 so Lark doesn't retry.
    return NextResponse.json({ ok: true, ignored: true });
  }

  let question = "";
  try {
    question = JSON.parse(event.message.content).text ?? "";
  } catch {
    return NextResponse.json({ ok: true, ignored: true });
  }

  const askUrl = new URL("/api/brain/ask", req.url);
  const askResponse = await fetch(askUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      question,
      channel: "lark",
      employeeEmail: event.sender?.sender_id?.union_id, // map to employee via Lark user id in production
    }),
  });

  const { answer } = await askResponse.json();

  // TODO: post `answer` back to the originating Lark chat via
  // POST https://open.larksuite.com/open-apis/im/v1/messages using a
  // tenant_access_token obtained from LARK_APP_ID/LARK_APP_SECRET.
  // Left as a stub since it needs a real Lark app to test against.
  console.log("[lark/webhook] would reply:", answer);

  return NextResponse.json({ ok: true });
}
