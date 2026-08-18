import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { requireAdminApi } from "@/lib/admin/guard";


export const dynamic = "force-dynamic";

/**
 * POST /api/admin/knowledge — the SOPs MIRA answers from.
 *
 * No re-indexing step, on purpose. `search_vector` is a GENERATED column
 * (0022), so the index follows the content by construction and cannot drift
 * from it. An explicit "re-index" button would be a control that either does
 * nothing or, worse, implies the search is stale whenever nobody has pressed
 * it. Same reasoning as `websites.domain` being generated rather than
 * maintained.
 */
export async function POST(req: NextRequest) {
  // One gate for every admin route, carrying the capability check AND the
  // cross-site check the console never had (§2.10.1.3, §2.10.1.6). Written once
  // so a route added later cannot ship a subtly different version of either.
  const guard = await requireAdminApi(req);
  if ("response" in guard) return guard.response;
  const { session } = guard;

  const body = (await req.json()) as {
    action?: string;
    id?: string;
    title?: string;
    docType?: string;
    content?: string;
    tags?: string;
    sourceUrl?: string;
    query?: string;
  };

  const supabase = supabaseService();
  const actorId = session.identity.employee?.id ?? session.email ?? "unknown-admin";

  const tags = (body.tags ?? "")
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);

  switch (body.action) {
    case "test_search": {
      const query = (body.query ?? "").trim();
      if (!query) return NextResponse.json({ error: "A query is required" }, { status: 400 });

      // The REAL function, not a reimplementation. A test box that ranks
      // differently from the live path is worse than none — it would build
      // confidence in behaviour that is not what happens.
      const { data, error } = await supabase.rpc("search_knowledge", {
        search_query: query,
        match_count: 8,
      });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json({ ok: true, hits: data ?? [] });
    }

    case "create": {
      const title = (body.title ?? "").trim();
      const content = (body.content ?? "").trim();
      if (!title || !content) {
        return NextResponse.json({ error: "A title and a body are required" }, { status: 400 });
      }
      // Write and audit as one transaction (0076) — the created row's id is
      // read back from the same call, so there is no window where the
      // document exists and the audit row naming its id does not.
      const { data: rpc, error } = await supabase.rpc("admin_audited_write", {
        p_action: "insert",
        p_table: "knowledge_documents",
        p_where: {},
        p_set: {
          title, doc_type: body.docType ?? "sop", content,
          tags: tags.length ? tags : null, source: "manual",
          source_url: (body.sourceUrl ?? "").trim() || null,
        },
        p_actor_type: "employee",
        p_actor_id: actorId,
        p_entity_table: "knowledge_documents",
        p_entity_id: "pending",
        p_audit_action: "create",
        p_after: { title, doc_type: body.docType },
      });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json({ ok: true, id: rpc?.row?.id });
    }

    case "update": {
      if (!body.id) return NextResponse.json({ error: "id is required" }, { status: 400 });
      const title = (body.title ?? "").trim();
      const content = (body.content ?? "").trim();
      if (!title || !content) {
        return NextResponse.json({ error: "A title and a body are required" }, { status: 400 });
      }

      const { data: before } = await supabase
        .from("knowledge_documents")
        .select("title, doc_type, content")
        .eq("id", body.id)
        .maybeSingle();

      // The BEFORE content is kept in the audit row, which is the only copy of
      // the previous wording — there is no version table for knowledge yet, and
      // an SOP edited badly is a wrong answer with no way back otherwise. Write
      // and audit as one transaction (0076): losing the audit row here would
      // mean losing the only record of what the document said before.
      const { error } = await supabase.rpc("admin_audited_write", {
        p_action: "update",
        p_table: "knowledge_documents",
        p_where: { id: body.id },
        p_set: {
          title, doc_type: body.docType ?? "sop", content,
          tags: tags.length ? tags : null,
          source_url: (body.sourceUrl ?? "").trim() || null,
          updated_at: new Date().toISOString(),
        },
        p_actor_type: "employee",
        p_actor_id: actorId,
        p_entity_table: "knowledge_documents",
        p_entity_id: body.id,
        p_audit_action: "update",
        p_before: before,
        p_after: { title, doc_type: body.docType, content },
      });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json({ ok: true });
    }

    case "restore": {
      if (!body.id) return NextResponse.json({ error: "id is required" }, { status: 400 });
      const { error } = await supabase.rpc("admin_audited_write", {
        p_action: "update",
        p_table: "knowledge_documents",
        p_where: { id: body.id },
        p_set: { deleted_at: null, deleted_by: null },
        p_actor_type: "employee",
        p_actor_id: actorId,
        p_entity_table: "knowledge_documents",
        p_entity_id: body.id,
        p_audit_action: "update",
        p_after: { restored: true },
      });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json({ ok: true });
    }

    case "delete": {
      if (!body.id) return NextResponse.json({ error: "id is required" }, { status: 400 });
      const { data: before } = await supabase
        .from("knowledge_documents")
        .select("title, doc_type, content, tags")
        .eq("id", body.id)
        .maybeSingle();

      // SOFT (0062). There is no version history for documents, so a hard
      // DELETE took the text with the row on the one table written entirely by
      // hand. The row stays, search_knowledge() excludes it, and Restore is one
      // click rather than a recovery from the audit log by hand.
      //
      // Full content in the audit row, in the SAME transaction as the soft
      // delete (0076). Deleting an SOP removes MIRA's ability to answer from
      // it, and "what did that document say" has to survive the deletion —
      // losing the audit write here would mean losing it twice over.
      const { error } = await supabase.rpc("admin_audited_write", {
        p_action: "update",
        p_table: "knowledge_documents",
        p_where: { id: body.id },
        p_set: { deleted_at: new Date().toISOString(), deleted_by: session.identity.employee?.id ?? null },
        p_actor_type: "employee",
        p_actor_id: actorId,
        p_entity_table: "knowledge_documents",
        p_entity_id: body.id,
        p_audit_action: "delete",
        p_before: before,
      });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json({ ok: true });
    }

    default:
      return NextResponse.json({ error: `Unknown action: ${body.action}` }, { status: 400 });
  }
}
