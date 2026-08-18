import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { writeAuditLog } from "@/lib/audit";
import { safeCompare } from "@/lib/auth";

// Supabase reads here must not serve a stale fetch-cached result — see
// app/api/brain/client/[id]/route.ts for the full story on Next's default
// fetch caching.
export const dynamic = "force-dynamic";

/**
 * POST /api/integrations/lark/base-webhook
 *
 * Real-time updates from the renewals Lark BASE, so a domain/hosting/SSL
 * change reaches the Brain in seconds instead of waiting for someone to run
 * sync-lark.mjs by hand.
 *
 * Lark Base's own Automation engine ("Send HTTP request" action) posts here
 * on record created / updated / field changed. This is separate from
 * app/api/integrations/lark/webhook, which handles CHAT events (a person
 * @-mentioning the bot) — different source, different payload, different
 * failure modes, so deliberately a different route.
 *
 * A HARD CONSTRAINT THAT SHAPES THE DESIGN
 *
 * This endpoint CANNOT call Lark back to fetch the record. The deployed app
 * authenticates as the bot, and the bot identity still lacks the `base:*`
 * scopes (confirmed repeatedly — `app_scope_not_applied`); only Rupash's own
 * user identity via lark-cli can read the Base, which is why the bulk sync
 * runs interactively. So this works from the POSTed payload alone, and when
 * the payload is not enough to resolve something safely it records that fact
 * and leaves the row for the next full sync rather than guessing. A wrong
 * client link is far more expensive than a few hours of staleness.
 *
 * Auth: `x-lark-webhook-secret` must equal LARK_BASE_WEBHOOK_SECRET,
 * compared in constant time. Lark's HTTP Request action supports custom
 * headers, so the secret never appears in a URL or a log line.
 *
 * Expected JSON body (configure this shape in the Lark automation):
 *   {
 *     "record_id":      "recXXXX",              // required
 *     "parent_record_id": "recYYYY" | null,
 *     "task_description": "Business 40 Hosting: www.x.com",
 *     "domain_linked":  "www.x.com",
 *     "provider":       "GCE Hosting",
 *     "start_date":     "2025-01-01",
 *     "date_of_expiry": "2026-01-01",
 *     "status":         "Active",
 *     "renew_note":     "Reply No Renew",
 *     "price":          324,
 *     "years_purchased":"3",
 *     "poc_name":       "Jianggan Li",
 *     "email_address":  "someone@example.com",
 *     "contact_no":     "+65 …",
 *     "address":        "…",
 *     "remarks":        "…"
 *   }
 * Only record_id is strictly required; anything absent is left untouched
 * rather than being overwritten with null, so a narrow automation that only
 * sends the changed field cannot blank the rest of the row.
 */

/** [text](url) -> text, matching the bulk sync — Lark exports markdown. */
function stripMarkdownLinks(raw: unknown): string | null {
  if (raw == null) return null;
  return String(raw).replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
}

/** Same rules as scripts/classify in sync-lark.mjs. Conservative on purpose:
 * a misfiled line disappears from renewal sweeps, so anything uncertain
 * stays 'other' rather than being guessed into 'hosting'. */
function classifyLineType(description: string, provider: string | null): string {
  const d = (description || "").toLowerCase();
  const p = (provider || "").toLowerCase();
  if (/^domain\s*:/.test(d) || d.includes("domain name")) return "domain";
  if (/rapidssl|\bssl\b|certificate/.test(d) || /rapidssl/.test(p)) return "ssl";
  if (/cloudflare/.test(d) || /cloudflare/.test(p)) return "cdn";
  if (/annual mt service|maintenance/.test(d)) return "maintenance";
  if (
    /^hosting\s*:/.test(d) ||
    /business\s?\d|isv\s?\d|vps|managed/.test(d) ||
    /vodien|gce hosting|hostso|hostelite|siteground|web guard|managed (aws|pro)/.test(p)
  ) {
    return "hosting";
  }
  return "other";
}

/** Lark sends an instant at SGT midnight; the calendar date is the SGT one.
 * Never take the UTC date — that is the off-by-one that put every Laravel
 * date a day early before it was caught by reconcile-laravel.mjs. */
function larkDate(raw: unknown): string | null {
  if (!raw) return null;
  const s = String(raw);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s; // already a plain date
  const d = new Date(s);
  if (isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Singapore" }).format(d);
}

function parsePrice(raw: unknown): number | null {
  if (raw == null || raw === "") return null;
  if (typeof raw === "number") return raw;
  const cleaned = String(raw).replace(/[^0-9.]/g, "");
  const n = Number(cleaned);
  return Number.isFinite(n) && cleaned !== "" ? n : null;
}

export async function POST(req: NextRequest) {
  const secret = process.env.LARK_BASE_WEBHOOK_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "LARK_BASE_WEBHOOK_SECRET not configured" }, { status: 503 });
  }
  const provided = req.headers.get("x-lark-webhook-secret") ?? "";
  if (!(await safeCompare(provided, secret))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }

  const recordId = String(body.record_id ?? "").trim();
  if (!recordId) {
    return NextResponse.json({ error: "record_id is required" }, { status: 400 });
  }

  const supabase = supabaseService();
  const has = (k: string) => Object.prototype.hasOwnProperty.call(body, k);

  const description = stripMarkdownLinks(body.task_description) ?? "";
  const domainLinked = stripMarkdownLinks(body.domain_linked);
  const descMatch = description.match(/domain\s*(?:name)?\s*:\s*(\S+)/i);
  const domainFromDescription = descMatch ? descMatch[1] : null;
  const parentRecordId = body.parent_record_id ? String(body.parent_record_id) : null;
  const provider = body.provider == null ? null : String(Array.isArray(body.provider) ? body.provider[0] : body.provider);

  // Canonicalize through the DATABASE's own function rather than a copy of
  // the rule in TypeScript. canonical_domain() (migration 0012) is already
  // mirrored once in scripts/canonical-domain.mjs and keeping those two in
  // step needed a dedicated parity test; a third copy here would be a third
  // thing to drift.
  async function canonical(raw: string | null): Promise<string | null> {
    if (!raw) return null;
    const { data, error } = await supabase.rpc("canonical_domain", { raw });
    if (error) return null;
    return (data as string | null) ?? null;
  }

  const urlKey = (await canonical(domainLinked)) ?? (await canonical(domainFromDescription));

  // ---- Client resolution, in the same order the bulk sync uses ----------
  // 1. A child inherits its family's client — look the parent up in what we
  //    already hold, since we cannot ask Lark.
  // 2. Otherwise match this record's own domain to an existing website.
  // Never fall back to matching on a NAME: that is checkpoint CP1 in
  // scripts/merge-rules.mjs, and the rule that the fictional "Ace" client
  // was created by breaking.
  let clientId: string | null = null;
  let websiteId: string | null = null;
  let resolvedVia: string | null = null;

  if (parentRecordId) {
    const { data: parent } = await supabase
      .from("service_lines")
      .select("client_id")
      .eq("lark_record_id", parentRecordId)
      .maybeSingle();
    if (parent?.client_id) {
      clientId = parent.client_id;
      resolvedVia = "parent record";
    }
  }

  if (urlKey) {
    const { data: site } = await supabase
      .from("websites")
      .select("id, client_id")
      .eq("domain", urlKey)
      .limit(1)
      .maybeSingle();
    if (site) {
      websiteId = site.id;
      if (!clientId && site.client_id) {
        clientId = site.client_id;
        resolvedVia = "domain match";
      }
    }
  }

  // Build the update from ONLY the keys actually sent, so an automation that
  // fires on a single field change cannot null out everything else.
  const patch: Record<string, unknown> = {
    lark_record_id: recordId,
    synced_at: new Date().toISOString(),
    // Lark only fires this automation for a record that exists, so receiving
    // one is proof the line is back — clear any tombstone the full sync left
    // on it (migration 0067). Without this a restored record would stay out
    // of v_service_expiry until the next full sync, and sync-verify's
    // "came back at source" check would fail in the meantime, correctly.
    //
    // NOTE THE ASYMMETRY: this endpoint can revive a line but can never
    // tombstone one. Lark Base automations fire on create and change, not on
    // delete, so a deletion is invisible here and is caught only by the full
    // sync's reconciliation pass. That is the right way round — the failure
    // mode of the missing half is a line staying live a few hours too long,
    // not a live line disappearing.
    source_deleted_at: null,
  };
  if (has("parent_record_id")) patch.lark_parent_record_id = parentRecordId;
  if (has("task_description")) {
    patch.description = description || `(no description — record ${recordId})`;
    patch.line_type = classifyLineType(description, provider);
  }
  if (has("domain_linked")) patch.domain_linked = domainLinked;
  if (has("task_description")) patch.domain_from_description = domainFromDescription;
  if (has("provider")) {
    patch.provider = provider;
    patch.plan_name = provider;
  }
  if (has("start_date")) patch.start_date = larkDate(body.start_date);
  if (has("date_of_expiry")) patch.expires_at = larkDate(body.date_of_expiry);
  if (has("status")) patch.status = body.status == null ? null : String(body.status);
  if (has("renew_note")) {
    patch.renew_note = Array.isArray(body.renew_note) ? body.renew_note[0] ?? null : body.renew_note ?? null;
  }
  if (has("price")) patch.price = parsePrice(body.price);
  if (has("years_purchased")) {
    const n = Number(body.years_purchased);
    patch.years_purchased = Number.isFinite(n) ? n : null;
  }
  if (has("poc_name")) patch.poc_name = body.poc_name == null ? null : String(body.poc_name);
  if (has("address")) patch.address = body.address == null ? null : String(body.address);
  if (has("remarks")) patch.remarks = body.remarks == null ? null : String(body.remarks);
  if (has("email_address")) {
    const emails = (stripMarkdownLinks(body.email_address) ?? "")
      .split(/[;/,\s]+/)
      .map((e) => e.trim().toLowerCase())
      .filter((e) => e.includes("@"));
    patch.poc_emails = emails;
  }
  if (clientId) patch.client_id = clientId;
  if (websiteId) patch.website_id = websiteId;

  const { data: existing } = await supabase
    .from("service_lines")
    .select("id, client_id")
    .eq("lark_record_id", recordId)
    .maybeSingle();

  // An existing row keeps its client if this payload could not resolve one —
  // a real-time nudge must never downgrade a link the full sync established
  // with more context (the whole family) than one record carries.
  if (!clientId && existing?.client_id) {
    patch.client_id = existing.client_id;
    resolvedVia = "kept existing link";
  }

  // UPDATE an existing row, INSERT only a genuinely new one — deliberately
  // not a blanket upsert. `upsert` compiles to INSERT … ON CONFLICT, so
  // Postgres validates the INSERT first and a partial payload (say, only a
  // status change) fails on `description NOT NULL` even though the row
  // already exists and its description is fine. Caught by posting a real
  // status-only update to production, which is exactly the shape the Lark
  // automation will send.
  let error;
  if (existing) {
    ({ error } = await supabase.from("service_lines").update(patch).eq("lark_record_id", recordId));
  } else {
    // A new row must satisfy the NOT NULL columns even if Lark did not send
    // them, so fill only what the schema demands and let the next full sync
    // replace the placeholder with the real description.
    ({ error } = await supabase.from("service_lines").insert({
      ...patch,
      description: patch.description ?? `(no description — record ${recordId})`,
      line_type: patch.line_type ?? "other",
    }));
  }
  if (error) {
    return NextResponse.json({ error: `Write failed: ${error.message}` }, { status: 500 });
  }

  const unresolved = !patch.client_id;

  await writeAuditLog({
    actorType: "system",
    actorId: "lark_base_webhook",
    entityTable: "service_lines",
    entityId: recordId,
    action: existing ? "update" : "create",
    after: patch,
    metadata: { resolvedVia, unresolved, fieldsSent: Object.keys(body) },
  });

  return NextResponse.json({
    ok: true,
    recordId,
    created: !existing,
    clientResolved: Boolean(patch.client_id),
    resolvedVia,
    // Surfaced rather than hidden: an unresolved record is still stored, but
    // it will not appear under any client until the next full sync gives it
    // the family context this single-record payload lacks.
    note: unresolved
      ? "stored, but not linked to a client — the next full sync will resolve it with family context"
      : undefined,
  });
}
