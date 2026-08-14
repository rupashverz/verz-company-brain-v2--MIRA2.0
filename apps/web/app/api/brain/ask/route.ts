import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { answerQuestion } from "@/lib/brain/reasoner";
import { MIRA_INTRODUCTION, isIdentityQuestion } from "@/lib/brain/introduction";

// See the comment in app/api/brain/client/[id]/route.ts — without this, the
// Supabase reads the reasoner's tools make (and the Moonshot call itself)
// are subject to Next's default fetch caching and can serve stale results.
export const dynamic = "force-dynamic";
// A question with several tool rounds takes 20-40s, and the platform default
// is far shorter than that. It has not bitten yet only because the questions
// asked so far finished quickly; a client-360 lookup that pulls maintenance,
// renewals and tickets would be cut off mid-answer. n8n calls this route
// synchronously (workflow 02) and would surface that as an opaque timeout.
export const maxDuration = 120;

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
  /** Lark open_id of the asker, when the question came from Lark chat. */
  employeeExternalId?: string;
  clientId?: string; // optional hint if the asker already has a client in context
}

export async function POST(req: NextRequest) {
  const body = (await req.json()) as Partial<AskRequestBody>;

  if (!body.question || typeof body.question !== "string") {
    return NextResponse.json({ error: "question is required" }, { status: 400 });
  }

  const supabase = supabaseService();
  const startedAt = Date.now();

  // Attribute the question to a real employee where we can.
  //
  // From Lark we get an open_id, NOT an email. The documented bug in
  // integrations/lark/README.md was passing that id through as an email —
  // it matches nobody and quietly attributes every Lark question to
  // "anonymous". Matching on employees.lark_user_id is the correct join;
  // it is empty until the team is mapped, so an unmatched asker stays
  // anonymous rather than being mislabelled.
  let employee = null;
  if (body.employeeEmail) {
    const { data } = await supabase
      .from("employees")
      .select("id, full_name, email")
      .eq("email", body.employeeEmail)
      .maybeSingle();
    employee = data;
  } else if (body.employeeExternalId) {
    const { data } = await supabase
      .from("employees")
      .select("id, full_name, email")
      .eq("lark_user_id", body.employeeExternalId)
      .maybeSingle();
    employee = data;
  }

  const reasoner = process.env.BRAIN_REASONER ?? "direct";
  let answer: string;
  let modelUsed: string;

  // "Who are you?" is answered from a fixed script, not by the model.
  //
  // It is the first thing everyone asks, and it is the only part of MIRA that
  // is really internal communication — it sets expectations about what to ask
  // and carries the caveats about not relying on it blindly. Rupash wrote that
  // copy deliberately. Letting the model paraphrase it would give a different
  // answer every time and would eventually trim the caveats, which are the
  // part that matters most.
  //
  // Placed here rather than in the Lark route so the web UI gets it too, and
  // still logged to ai_conversations below like any other answer — an
  // introduction is a real interaction and should show up in the usage
  // figures, not vanish because it was cheap to produce.
  if (isIdentityQuestion(body.question)) {
    answer = MIRA_INTRODUCTION;
    modelUsed = "static:introduction";
  } else if (reasoner === "dify") {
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
        // Prefer the resolved employee — a Lark asker has no email in the
        // request, only an open_id, so falling back to employeeEmail alone
        // would label every Lark question "anonymous" even when we know who
        // it was.
        user: employee?.email ?? body.employeeEmail ?? body.employeeExternalId ?? "anonymous",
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
