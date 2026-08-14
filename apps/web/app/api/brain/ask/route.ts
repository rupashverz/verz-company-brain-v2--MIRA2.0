import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";

/**
 * POST /api/brain/ask
 *
 * The single entry point Lark (and the web UI) call to ask the Maintenance
 * Brain a question. This route does NOT reason itself — it hands the
 * question to Dify, which decides what tools/knowledge to pull in (including
 * calling back into this same Company Brain API, e.g. /api/brain/client/:id).
 * This route's job is: log the conversation, call Dify, log the answer.
 *
 * Model routing (cheap/medium/strong) happens inside the Dify app config,
 * not here — see ai/dify/apps/maintenance-brain-agent.yml.
 */
interface AskRequestBody {
  question: string;
  channel: "lark" | "web_ui" | "api";
  employeeEmail?: string;
  clientId?: string; // optional hint if the asker already has a client in context
}

export async function POST(req: NextRequest) {
  const body = (await req.json()) as Partial<AskRequestBody>;

  if (!body.question || typeof body.question !== "string") {
    return NextResponse.json({ error: "question is required" }, { status: 400 });
  }

  const supabase = supabaseService();
  const difyBaseUrl = process.env.DIFY_API_BASE_URL;
  const difyApiKey = process.env.DIFY_APP_API_KEY;

  if (!difyBaseUrl || !difyApiKey) {
    return NextResponse.json(
      {
        error:
          "Dify is not configured yet (DIFY_API_BASE_URL / DIFY_APP_API_KEY missing). " +
          "This endpoint is wired to call Dify's chat-messages API once a Dify app is deployed — see ai/dify/apps/maintenance-brain-agent.yml.",
      },
      { status: 503 }
    );
  }

  const startedAt = Date.now();

  let employee = null;
  if (body.employeeEmail) {
    const { data } = await supabase
      .from("employees")
      .select("id, full_name, email")
      .eq("email", body.employeeEmail)
      .maybeSingle();
    employee = data;
  }

  // Dify's Chat Messages API — https://docs.dify.ai (Chat App API).
  const difyResponse = await fetch(`${difyBaseUrl}/chat-messages`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${difyApiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      inputs: { client_id: body.clientId ?? "" },
      query: body.question,
      response_mode: "blocking",
      user: body.employeeEmail ?? "anonymous",
    }),
  });

  if (!difyResponse.ok) {
    const text = await difyResponse.text();
    return NextResponse.json(
      { error: `Dify request failed: ${difyResponse.status} ${text}` },
      { status: 502 }
    );
  }

  const difyResult = await difyResponse.json();
  const answer: string = difyResult.answer ?? "";
  const latencyMs = Date.now() - startedAt;

  const { data: conversation, error: insertError } = await supabase
    .from("ai_conversations")
    .insert({
      channel: body.channel ?? "api",
      requested_by_employee_id: employee?.id ?? null,
      client_id: body.clientId ?? null,
      question: body.question,
      model_used: difyResult.metadata?.usage?.model ?? "dify_default",
      answer,
      latency_ms: latencyMs,
    })
    .select()
    .single();

  if (insertError) {
    console.error("[brain/ask] failed to log conversation", insertError);
  }

  return NextResponse.json({
    answer,
    conversationId: conversation?.id ?? null,
    latencyMs,
  });
}
