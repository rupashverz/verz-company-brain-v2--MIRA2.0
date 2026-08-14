import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { answerQuestion } from "@/lib/brain/reasoner";

// See the comment in app/api/brain/client/[id]/route.ts — without this, the
// Supabase reads the reasoner's tools make (and the Moonshot call itself)
// are subject to Next's default fetch caching and can serve stale results.
export const dynamic = "force-dynamic";

/**
 * POST /api/brain/ask
 *
 * The single entry point Lark (and the web UI) call to ask the Maintenance
 * Brain a question.
 *
 * BRAIN_REASONER=direct (default, Phase 3): this route reasons itself, via
 * lib/brain/reasoner.ts — a tool-use loop against the provider-neutral
 * LlmProvider (Moonshot today). Model routing (cheap/medium/strong) lives in
 * the provider's tier map, not here.
 *
 * BRAIN_REASONER=dify (Phase 4+): hands the question to Dify instead, which
 * decides what tools/knowledge to pull in (including calling back into this
 * same Company Brain API). Kept behind the same response contract so
 * switching reasoners is a config change, not a rewrite — see
 * ai/dify/apps/maintenance-brain-agent.yml.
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

  const reasoner = process.env.BRAIN_REASONER ?? "direct";
  let answer: string;
  let modelUsed: string;

  if (reasoner === "dify") {
    const difyBaseUrl = process.env.DIFY_API_BASE_URL;
    const difyApiKey = process.env.DIFY_APP_API_KEY;

    if (!difyBaseUrl || !difyApiKey) {
      return NextResponse.json(
        {
          error:
            "BRAIN_REASONER=dify but Dify is not configured (DIFY_API_BASE_URL / DIFY_APP_API_KEY missing). " +
            "See ai/dify/apps/maintenance-brain-agent.yml.",
        },
        { status: 503 }
      );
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
    answer = difyResult.answer ?? "";
    modelUsed = difyResult.metadata?.usage?.model ?? "dify_default";
  } else {
    try {
      const result = await answerQuestion(supabase, body.question, body.clientId);
      answer = result.answer;
      modelUsed = result.model;
    } catch (e) {
      return NextResponse.json(
        { error: `Reasoner failed: ${e instanceof Error ? e.message : String(e)}` },
        { status: 502 }
      );
    }
  }

  const latencyMs = Date.now() - startedAt;

  const { data: conversation, error: insertError } = await supabase
    .from("ai_conversations")
    .insert({
      channel: body.channel ?? "api",
      requested_by_employee_id: employee?.id ?? null,
      client_id: body.clientId ?? null,
      question: body.question,
      model_used: modelUsed,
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
