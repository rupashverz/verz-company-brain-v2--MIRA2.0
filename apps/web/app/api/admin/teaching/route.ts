import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { requireAdminApi, actorId } from "@/lib/admin/guard";
import { captureCorrection, DESTINATIONS, type Destination } from "@/lib/brain/teaching";
import { writeAuditLog } from "@/lib/audit";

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
    /** 16.F.39. Apply an existing queued proposal instead of capturing new text. */
    applyCorrectionId?: string;
    /** 16.F.53. Decline a queued proposal. Handled before the destination check. */
    rejectCorrectionId?: string;
    rejectReason?: string;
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

  // ── 16.F.53 — DECLINING A PROPOSAL, WHICH HAD NO ROUTE AT ALL ───────────
  //
  // 16.F.39 built approve and stopped there, so the only way a reviewer could
  // clear a proposal they disagreed with was to apply it. A queue whose only
  // exit is "yes" is not a review step; it is a delay in front of an
  // automatic write, which is the exact thing the human gate exists to stop.
  //
  // HANDLED BEFORE THE DESTINATION CHECK, deliberately: a rejection is a
  // decision about the correction, not about where it would have gone, and
  // demanding a destination in order to say "no" would make the caller name a
  // place nothing is going to be written to.
  //
  // THE REASON IS MANDATORY. A `rejected` row carrying an empty
  // `result_detail` cannot be told apart, three months later, from one some
  // script marked in passing — the same argument /admin/platform/quality
  // already makes for its triage note, and the same one 0141 makes with
  // `teaching_corrections_written_has_result`.
  if (body.rejectCorrectionId) {
    const reason = (body.rejectReason ?? "").trim();
    if (!reason) {
      return NextResponse.json({ error: "rejectReason is required — say why it was declined" }, { status: 400 });
    }
    const supabase = supabaseService();
    const { data: proposal, error: readErr } = await supabase
      .from("teaching_corrections")
      .select("id, status")
      .eq("id", body.rejectCorrectionId)
      .maybeSingle();
    if (readErr) return NextResponse.json({ error: readErr.message }, { status: 400 });
    if (!proposal) return NextResponse.json({ error: "No such correction" }, { status: 404 });
    if (proposal.status !== "queued") {
      return NextResponse.json(
        { error: `That correction is already ${proposal.status} — it cannot be declined again.` },
        { status: 400 }
      );
    }

    const { data: updated, error: updateErr } = await supabase
      .from("teaching_corrections")
      .update({
        status: "rejected",
        processed_at: new Date().toISOString(),
        result_detail: { reason, rejected_by: actorId(session) },
      })
      .eq("id", proposal.id)
      // Re-asserted in the WHERE clause, not only in the read above: two
      // reviewers with the page open would otherwise both pass the check and
      // both write. `maybeSingle` then returns null for the loser.
      .eq("status", "queued")
      .select("*")
      .maybeSingle();
    if (updateErr) return NextResponse.json({ error: updateErr.message }, { status: 400 });
    if (!updated) {
      return NextResponse.json({ error: "That correction was decided by someone else just now." }, { status: 409 });
    }

    await writeAuditLog({
      actorType: "employee",
      actorId: actorId(session),
      entityTable: "teaching_corrections",
      entityId: proposal.id,
      action: "update",
      before: { status: "queued" },
      after: { status: "rejected", reason },
      metadata: { roadmap: "16.F.53" },
    });

    return NextResponse.json({ ok: true, correction: updated });
  }

  const destination = (body.destination ?? "") as Destination;
  if (!DESTINATIONS.includes(destination)) {
    return NextResponse.json({ error: `destination must be one of ${DESTINATIONS.join(", ")}` }, { status: 400 });
  }

  // ── 16.F.39 — APPROVING A PROPOSAL CAPTURED FROM CHAT ────────────────────
  //
  // A correction typed in Lark after a downvote is captured at `queued` and
  // deliberately NOT applied (`proposeCorrection`). This is the human half:
  // somebody reads it, picks the destination, and only then does it become
  // something MIRA answers from.
  //
  // IT DOES NOT REIMPLEMENT THE DESTINATIONS. The queued row already holds
  // the correction text, the conversation, and who said it; applying it runs
  // the SAME `captureCorrection` path the console's own form uses, so there
  // is one implementation of "what a destination does" rather than two that
  // can disagree — this repo's most expensive recurring lesson.
  //
  // The original queued row is marked `rejected` with a pointer to the row
  // that superseded it, because deleting it would erase the evidence that a
  // human made this decision, and leaving it `queued` would offer the same
  // proposal for approval forever.
  if (body.applyCorrectionId) {
    const supabase = supabaseService();
    const { data: proposal, error: readErr } = await supabase
      .from("teaching_corrections")
      .select("id, status, correction_text, conversation_id, original_question, original_answer")
      .eq("id", body.applyCorrectionId)
      .maybeSingle();
    if (readErr) return NextResponse.json({ error: readErr.message }, { status: 400 });
    if (!proposal) return NextResponse.json({ error: "No such correction" }, { status: 404 });
    // Only a proposal may be applied. Re-applying something already written
    // would write the fact twice, and this is the check that makes the button
    // safe to press again.
    if (proposal.status !== "queued") {
      return NextResponse.json(
        { error: `That correction is already ${proposal.status} — it cannot be applied again.` },
        { status: 400 }
      );
    }

    try {
      const { correction, destinationResult } = await captureCorrection(supabase, process.env, {
        destination,
        correctionText: proposal.correction_text as string,
        conversationId: (proposal.conversation_id as string) ?? null,
        originalQuestion: (proposal.original_question as string) ?? null,
        originalAnswer: (proposal.original_answer as string) ?? null,
        correctedByEmployeeId: session.identity.employee?.id ?? null,
        correctedByHint: session.identity.employee?.id ? null : (session.email ?? null),
        channelKey: "mira-web",
        memoryEntity: body.memoryEntity ?? null,
      });
      await supabase
        .from("teaching_corrections")
        .update({
          status: "rejected",
          processed_at: new Date().toISOString(),
          result_detail: { superseded_by: correction.id, reason: "applied by an administrator" },
        })
        .eq("id", proposal.id);
      return NextResponse.json({ ok: true, correction, destinationResult, appliedFrom: proposal.id });
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
    }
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
