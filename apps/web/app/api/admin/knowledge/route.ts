import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { requireAdminApi } from "@/lib/admin/guard";
import { writeAuditLog } from "@/lib/audit";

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
      const { data, error } = await supabase
        .from("knowledge_documents")
        .insert({
          title,
          doc_type: body.docType ?? "sop",
          content,
          tags: tags.length ? tags : null,
          source: "manual",
          source_url: (body.sourceUrl ?? "").trim() || null,
        })
        .select("id")
        .single();
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });

      await writeAuditLog({
        actorType: "employee",
        actorId,
        entityTable: "knowledge_documents",
        entityId: data.id,
        action: "create",
        after: { title, doc_type: body.docType },
      });
      return NextResponse.json({ ok: true, id: data.id });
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

      const { error } = await supabase
        .from("knowledge_documents")
        .update({
          title,
          doc_type: body.docType ?? "sop",
          content,
          tags: tags.length ? tags : null,
          source_url: (body.sourceUrl ?? "").trim() || null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", body.id);
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });

      // The BEFORE content is kept in the audit row, which is the only copy of
      // the previous wording — there is no version table for knowledge yet, and
      // an SOP edited badly is a wrong answer with no way back otherwise.
      await writeAuditLog({
        actorType: "employee",
        actorId,
        entityTable: "knowledge_documents",
        entityId: body.id,
        action: "update",
        before,
        after: { title, doc_type: body.docType, content },
      });
      return NextResponse.json({ ok: true });
    }

    case "restore": {
      if (!body.id) return NextResponse.json({ error: "id is required" }, { status: 400 });
      const { error } = await supabase
        .from("knowledge_documents")
        .update({ deleted_at: null, deleted_by: null })
        .eq("id", body.id);
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      await writeAuditLog({
        actorType: "employee",
        actorId,
        entityTable: "knowledge_documents",
        entityId: body.id,
        action: "update",
        after: { restored: true },
      });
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
      const { error } = await supabase
        .from("knowledge_documents")
        .update({ deleted_at: new Date().toISOString(), deleted_by: session.identity.employee?.id ?? null })
        .eq("id", body.id);
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });

      // Full content in the audit row. Deleting an SOP removes MIRA's ability
      // to answer from it, and "what did that document say" has to survive the
      // deletion or the audit log is only telling you something is missing.
      await writeAuditLog({
        actorType: "employee",
        actorId,
        entityTable: "knowledge_documents",
        entityId: body.id,
        action: "delete",
        before,
      });
      return NextResponse.json({ ok: true });
    }

    default:
      return NextResponse.json({ error: `Unknown action: ${body.action}` }, { status: 400 });
  }
}
