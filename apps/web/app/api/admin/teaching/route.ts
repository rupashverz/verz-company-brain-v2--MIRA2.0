import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { requireAdminApi, actorId } from "@/lib/admin/guard";
import { captureCorrection, DESTINATIONS, type Destination } from "@/lib/brain/teaching";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/teaching — 16.E.9, the correction channel.
 *
 * Gated on the `admin` capability today, matching this repo's existing
 * `/api/admin/*` pattern (see migration 0141's header on why that is
 * narrower than the item's own intent — any of 126 staff correcting an
 * answer, not only administrators — and why widening it is left to the wave
 * that builds the real UI rather than decided here).
 *
 * The destination write happens INSIDE captureCorrection(), synchronously,
 * so this route returns the definitive written/rejected/queued outcome in
 * one round trip rather than accepting a request and reporting back later.
 */
export async function POST(req: NextRequest) {
  const guard = await requireAdminApi(req);
  if ("response" in guard) return guard.response;
  const { session } = guard;

  const body = (await req.json()) as {
    destination?: string;
    correctionText?: string;
    conversationId?: string;
    originalQuestion?: string;
    originalAnswer?: string;
    /** Only read when destination === "memory" — 16.E.18, migration 0151.
     *  Never inferred from correctionText; see lib/brain/teaching.ts's
     *  pickMemoryEntity(). */
    memoryEntity?: {
      entityKind?: "client" | "website" | "employee";
      clientId?: string;
      websiteId?: string;
      subjectEmployeeId?: string;
      storeKind?: "belief" | "memory";
    };
  };

  const destination = (body.destination ?? "") as Destination;
  if (!DESTINATIONS.includes(destination)) {
    return NextResponse.json({ error: `destination must be one of ${DESTINATIONS.join(", ")}` }, { status: 400 });
  }
  const correctionText = (body.correctionText ?? "").trim();
  if (!correctionText) {
    return NextResponse.json({ error: "correctionText is required — say what should have happened" }, { status: 400 });
  }

  const supabase = supabaseService();
  try {
    const { correction, destinationResult } = await captureCorrection(supabase, process.env, {
      destination,
      correctionText,
      conversationId: body.conversationId ?? null,
      originalQuestion: body.originalQuestion ?? null,
      originalAnswer: body.originalAnswer ?? null,
      correctedByEmployeeId: session.identity.employee?.id ?? null,
      correctedByHint: session.identity.employee?.id ? null : (session.email ?? null),
      channelKey: "mira-web",
      memoryEntity: body.memoryEntity ?? null,
    });
    return NextResponse.json({ ok: true, correction, destinationResult });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
  }
}

/**
 * GET /api/admin/teaching — recent corrections, newest first.
 *
 * Optional `?destination=` and `?status=` filters, `?limit=` (default 50, capped
 * at 200 the same way the export route caps its own page size). Verification
 * surface today; a future console screen reads through the same route rather
 * than a second query, per §13.
 */
export async function GET(req: NextRequest) {
  const guard = await requireAdminApi(req);
  if ("response" in guard) return guard.response;
  const { session } = guard;

  const url = new URL(req.url);
  const destination = url.searchParams.get("destination");
  const status = url.searchParams.get("status");
  const limitParam = Number(url.searchParams.get("limit") ?? "50");
  const limit = Number.isFinite(limitParam) ? Math.min(Math.max(limitParam, 1), 200) : 50;

  const supabase = supabaseService();
  let query = supabase
    .from("teaching_corrections")
    .select(
      "id, conversation_id, original_question, correction_text, destination, corrected_by_employee_id, corrected_by_hint, corrected_at, status, result_table, result_id, result_detail"
    )
    .order("corrected_at", { ascending: false })
    .limit(limit);

  if (destination) query = query.eq("destination", destination);
  if (status) query = query.eq("status", status);

  const { data, error } = await query;
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });

  return NextResponse.json({ ok: true, corrections: data ?? [], actor: actorId(session) });
}
