import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { writeAuditLog } from "@/lib/audit";
import { safeCompare } from "@/lib/auth";
import { classifyTicket } from "@/lib/tickets/classify";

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
 *
 * Client resolution here MUST match apps/web/scripts/sync-freshdesk.mjs's
 * resolveDomain() — same three tiers, same infra-domain exclusion list —
 * or a ticket synced live and the same ticket re-synced by a backfill
 * re-run would resolve to different clients. Confirmed against real data
 * 2026-08-15: there is no `client_laravel_id`-style custom field on this
 * account (an earlier version of this route assumed one) — Companies
 * exists as a Freshdesk feature but company_id is empirically null on
 * every real ticket, and `cf_domain_url` is a real field but rarely
 * filled in. What's actually reliable: the domain is very often embedded
 * in the ticket subject (automated notifications), with the requester's
 * email domain as a fallback — excluding Verz's own infra vendors
 * (monitoring, hosting panel, registrar), which show up as the requester
 * on notification tickets and are never the client.
 */
interface FreshdeskWebhookPayload {
  ticket_id: string;
  subject: string;
  status: string;
  priority: string;
  type?: string;
  requester_email?: string;
  cf_domain_url?: string;
}

// apps/web/scripts/sync-freshdesk.mjs normalizes Freshdesk's numeric status/
// priority codes to these same lowercase words. Accepting either the raw
// code or an already-readable label here (Freshdesk's automation-rule
// placeholders can render either depending on how the JSON body is built)
// means a ticket looks identical regardless of which path wrote it.
const STATUS_MAP: Record<string, string> = { "2": "open", "3": "pending", "4": "resolved", "5": "closed" };
const PRIORITY_MAP: Record<string, string> = { "1": "low", "2": "medium", "3": "high", "4": "urgent" };

function normalizeStatusOrPriority(raw: string | undefined, map: Record<string, string>): string | null {
  if (!raw) return null;
  // Numeric Freshdesk code -> mapped word; anything else (already a label
  // like "Open") passes through lowercased as-is.
  return map[raw.trim()] ?? raw.trim().toLowerCase();
}

function normalizeUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let s = raw.trim().toLowerCase();
  if (!s) return null;
  if (!/^https?:\/\//.test(s)) s = "https://" + s;
  try {
    return new URL(s).hostname.replace(/^www\./, "");
  } catch {
    return s.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/$/, "");
  }
}

const FREE_EMAIL_DOMAINS = new Set(["gmail.com", "yahoo.com", "hotmail.com", "outlook.com", "icloud.com"]);
const INFRA_DOMAINS = new Set(["verzdesign.com", "uptimerobot.com", "gocloudeasy.com", "webvis.net", "vodien.com"]);
const DOMAIN_IN_TEXT = /\b([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+(com|net|org|sg|co|io|edu|gov|biz|info)(\.[a-z]{2})?\b/i;

function isInfraDomain(domain: string | null): boolean {
  return !domain || [...INFRA_DOMAINS].some((d) => domain === d || domain.endsWith(`.${d}`));
}

function resolveDomain(payload: Partial<FreshdeskWebhookPayload>): string | null {
  const cf = normalizeUrl(payload.cf_domain_url);
  if (cf && !isInfraDomain(cf)) return cf;

  const subjectMatch = payload.subject?.match(DOMAIN_IN_TEXT);
  const subjectDomain = subjectMatch ? normalizeUrl(subjectMatch[0]) : null;
  if (subjectDomain && !isInfraDomain(subjectDomain)) return subjectDomain;

  const emailDomain = payload.requester_email?.split("@")[1]?.toLowerCase() ?? null;
  if (emailDomain && !FREE_EMAIL_DOMAINS.has(emailDomain) && !isInfraDomain(emailDomain)) return emailDomain;

  return null;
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
  let websiteId: string | null = null;
  const domain = resolveDomain(payload);
  if (domain) {
    // ILIKE gets a candidate set efficiently, but it's a substring match —
    // "cli.com" would match "anthropicli.com" as a false positive. The
    // sync script avoids this by normalizing every stored URL and doing an
    // exact map lookup; the same exact comparison here, applied to a small
    // candidate set instead of the full table, keeps this route from
    // needing to fetch every website on every ticket while staying
    // precise.
    const { data: candidates } = await supabase
      .from("websites")
      .select("id, client_id, primary_url")
      .ilike("primary_url", `%${domain}%`)
      .limit(10);
    const exact = candidates?.find((w) => normalizeUrl(w.primary_url) === domain);
    if (exact) {
      clientId = exact.client_id;
      websiteId = exact.id;
    }
  }

  const { data: ticket, error } = await supabase
    .from("tickets")
    .upsert(
      {
        freshdesk_ticket_id: String(payload.ticket_id),
        client_id: clientId,
        website_id: websiteId,
        subject: payload.subject,
        // 16.0.7. The same classifier the nightly sync uses. A ticket that
        // arrives by push and the same ticket seen by the sync must land in
        // the same class, or the counts depend on which door it came in.
        ...(() => { const c = classifyTicket(payload.subject, payload.requester_email); return { source_class: c.sourceClass, source_class_rule: c.rule }; })(),
        status: normalizeStatusOrPriority(payload.status, STATUS_MAP) ?? "open",
        priority: normalizeStatusOrPriority(payload.priority, PRIORITY_MAP) ?? "medium",
        category: payload.type ?? null,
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
  //
  // Two things this payload gets right that the first version did not, both
  // found when the receiving workflow was rewritten against it:
  //
  //   clientId — workflow 02 reads $json.body.clientId to pull the client
  //   360 context, and it was never sent. The workflow would have looked up
  //   client "undefined" on every ticket. It is null for a ticket that
  //   resolved to no client, and the workflow branches on that rather than
  //   asking the Brain about a null id.
  //
  //   the secret — n8n webhook URLs are guessable-by-design (a fixed path on
  //   a public host). Unauthenticated, anyone who learned the URL could make
  //   Verz's AI investigate an arbitrary ticket id and write a note onto that
  //   Freshdesk ticket. Harmless while N8N_WEBHOOK_BASE_URL is unset, which
  //   is exactly why it needed fixing BEFORE n8n exists rather than after.
  //   The n8n webhook node is configured with matching header auth.
  if (process.env.N8N_WEBHOOK_BASE_URL) {
    const secret = process.env.N8N_WEBHOOK_SECRET;
    if (!secret) {
      console.warn(
        "[freshdesk/webhook] N8N_WEBHOOK_BASE_URL is set but N8N_WEBHOOK_SECRET is not — refusing to call n8n unauthenticated"
      );
    } else {
      fetch(`${process.env.N8N_WEBHOOK_BASE_URL}/freshdesk-ticket-intake`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-brain-webhook-secret": secret,
        },
        body: JSON.stringify({
          ticketId: ticket.id,
          freshdeskTicketId: ticket.freshdesk_ticket_id,
          clientId: ticket.client_id,
          subject: ticket.subject,
        }),
      }).catch((err) => console.error("[freshdesk/webhook] n8n handoff failed", err));
    }
  }

  return NextResponse.json({ ok: true, ticketId: ticket.id });
}
