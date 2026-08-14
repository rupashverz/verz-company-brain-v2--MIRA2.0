import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { writeAuditLog } from "@/lib/audit";
import { safeCompare } from "@/lib/auth";

// See app/api/brain/client/[id]/route.ts for why this matters — this route's
// clients lookup by laravel_client_id must never serve a stale fetch-cached
// result, or a ticket could get filed against the wrong (or a since-renamed)
// client.
export const dynamic = "force-dynamic";

/**
 * POST /api/integrations/freshdesk/webhook
 *
 * Freshdesk "ticket created / updated" automation rule should call this.
 * Phase 1: just sync the ticket into the Brain. Phase 5 adds the n8n step
 * that follows this — send the ticket to Dify for classification, history
 * lookup and draft-reply generation (see automation/n8n/workflows/02-freshdesk-ticket-intake.json).
 *
 * Verifies the shared secret Freshdesk sends as a custom header
 * (configure this in the Freshdesk automation rule) before trusting payload.
 */
interface FreshdeskWebhookPayload {
  ticket_id: string;
  subject: string;
  status: string;
  priority: string;
  requester_email?: string;
  client_laravel_id?: string; // set via a Freshdesk custom field mapped to the Laravel client id
}

export async function POST(req: NextRequest) {
  const secret = req.headers.get("x-freshdesk-webhook-secret");
  if (
    !process.env.FRESHDESK_WEBHOOK_SECRET ||
    !secret ||
    !(await safeCompare(secret, process.env.FRESHDESK_WEBHOOK_SECRET))
  ) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const payload = (await req.json()) as Partial<FreshdeskWebhookPayload>;
  if (!payload.ticket_id || !payload.subject) {
    return NextResponse.json({ error: "ticket_id and subject are required" }, { status: 400 });
  }

  const supabase = supabaseService();

  let clientId: string | null = null;
  if (payload.client_laravel_id) {
    const { data } = await supabase
      .from("clients")
      .select("id")
      .eq("laravel_client_id", payload.client_laravel_id)
      .maybeSingle();
    clientId = data?.id ?? null;
  }

  const { data: ticket, error } = await supabase
    .from("tickets")
    .upsert(
      {
        freshdesk_ticket_id: String(payload.ticket_id),
        client_id: clientId,
        subject: payload.subject,
        status: payload.status ?? "open",
        priority: payload.priority ?? "medium",
        requester_email: payload.requester_email ?? null,
      },
      { onConflict: "freshdesk_ticket_id" }
    )
    .select()
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  await writeAuditLog({
    actorType: "system",
    actorId: "freshdesk_webhook",
    entityTable: "tickets",
    entityId: ticket.id,
    action: "update",
    after: ticket,
  });

  // Hand off to n8n for AI classification/investigation — fire and forget,
  // this endpoint's job is just to get the ticket into the Brain reliably.
  if (process.env.N8N_WEBHOOK_BASE_URL) {
    fetch(`${process.env.N8N_WEBHOOK_BASE_URL}/freshdesk-ticket-intake`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ticketId: ticket.id, freshdeskTicketId: ticket.freshdesk_ticket_id }),
    }).catch((err) => console.error("[freshdesk/webhook] n8n handoff failed", err));
  }

  return NextResponse.json({ ok: true, ticketId: ticket.id });
}
